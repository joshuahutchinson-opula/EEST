import pool from "../db";
import { graph, isGraphConfigured } from "./graph";
import { emailForTeamMember } from "./team";
import { adminEmails, notifyTeamMembers } from "./notify";
import { absoluteLink, changeOrderLink, taskLink } from "./links";

// Email alerts sent through Microsoft Graph sendMail from MAIL_SENDER (a mailbox in the tenant),
// using the app registration's Mail.Send application permission. Off unless MAIL_SENDER is set
// and EMAIL_ALERTS_ENABLED is "true"; every email the app sends goes through this check.
// Best effort: failures are logged, never thrown at callers.

export function isMailConfigured(): boolean {
  return process.env.EMAIL_ALERTS_ENABLED === "true" && isGraphConfigured() && Boolean(process.env.MAIL_SENDER);
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
// The email's button opens the exact item (EEST-008), saying what it opens.
const appLink = (open: { label: string; path: string }) => {
  const url = absoluteLink(open.path);
  return url ? `<p style="margin:16px 0"><a href="${esc(url)}" style="background:#1D4D89;color:#fff;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:bold">${esc(open.label)}</a></p>` : "";
};

function layout(heading: string, rows: [string, string][], footer: string, open: { label: string; path: string }) {
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:14px;color:#1f2937">
  <h2 style="color:#1D4D89;margin:0 0 12px">${esc(heading)}</h2>
  <table style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0;color:#6b7280">${esc(k)}</td><td style="padding:3px 0"><b>${esc(v)}</b></td></tr>`).join("")}</table>
  ${appLink(open)}
  <p style="color:#9ca3af;font-size:12px;margin-top:18px">${esc(footer)}</p>
</div>`;
}

// A one-off alert in the standard layout (e.g. a client's answer from CAMS). Never for a demo project.
export async function emailAlert(to: string[], subject: string, heading: string, rows: [string, string][], footer: string, open: { label: string; path: string }, projectId?: string): Promise<void> {
  if (await isDemoProjectId(projectId)) return;
  await sendMail(to, subject, layout(heading, rows, footer, open));
}

export async function sendMail(to: string[], subject: string, html: string): Promise<void> {
  if (!isMailConfigured()) return;
  await deliverMail(to, subject, html);
}

// Mail to clients and contractors (portal sign-in codes and invites, F25): sent whenever Graph and
// MAIL_SENDER are set, whatever EMAIL_ALERTS_ENABLED says. Returns whether it was sent.
export function isExternalMailConfigured(): boolean {
  return isGraphConfigured() && Boolean(process.env.MAIL_SENDER);
}
// from: another tenant mailbox to send as (e.g. support@); if that fails it goes from MAIL_SENDER.
export async function sendExternalMail(to: string, subject: string, html: string, from?: string): Promise<boolean> {
  if (!isExternalMailConfigured()) return false;
  if (from && from.toLowerCase() !== process.env.MAIL_SENDER!.toLowerCase() && await deliverMail([to], subject, html, from)) return true;
  return deliverMail([to], subject, html);
}

async function deliverMail(to: string[], subject: string, html: string, sender = process.env.MAIL_SENDER!): Promise<boolean> {
  const recipients = [...new Set(to.filter(Boolean).map((e) => e.toLowerCase()))];
  if (recipients.length === 0) return false;
  try {
    await graph("POST", `/users/${encodeURIComponent(sender)}/sendMail`, {
      message: { subject, body: { contentType: "HTML", content: html }, toRecipients: recipients.map((address) => ({ emailAddress: { address } })) },
      saveToSentItems: false,
    });
    return true;
  } catch (err) {
    console.error(`[alerts] Failed to send "${subject}" to ${recipients.join(", ")}:`, err);
    return false;
  }
}

const dateText = (d: unknown) => (d ? new Date(String(d)).toLocaleDateString("en-JM", { day: "numeric", month: "short", year: "numeric" }) : "No due date");

async function taskWithProject(taskId: string) {
  return (await pool.query(`SELECT t.*, p.name AS project_name, p.is_demo AS project_is_demo FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1`, [taskId])).rows[0];
}
// Nothing is ever emailed about a demo project (EEST-016).
async function isDemoProjectId(projectId: string | null | undefined): Promise<boolean> {
  if (!projectId) return false;
  return (await pool.query(`SELECT is_demo FROM projects WHERE id::text = $1`, [projectId])).rows[0]?.is_demo === true;
}

// A task was created with, or reassigned to, someone: tell them.
export async function notifyTaskAssigned(taskId: string, assignedBy: string): Promise<void> {
  if (!isMailConfigured()) return;
  try {
    const t = await taskWithProject(taskId);
    const to = t && !t.project_is_demo && emailForTeamMember(t.assignee);
    if (!to) return;
    await sendMail([to], `Task assigned: ${t.title}`, layout("You've been assigned a task", [
      ["Task", t.title], ["Project", t.project_name], ["Priority", t.priority], ["Due", dateText(t.due_date)], ["Assigned by", assignedBy],
    ], "You're receiving this because a task was assigned to you in EEST.", { label: "Open the task", path: taskLink(t.project_id, t.id) }));
  } catch (err) {
    console.error(`[alerts] Task assignment alert failed for ${taskId}:`, err);
  }
}

// A client approved a quote or change order from the share link: tell the admins.
export async function notifyClientApproval(details: { projectName: string; what: string; signerName: string; projectId: string; changeOrderId: string }): Promise<void> {
  if (!isMailConfigured() || await isDemoProjectId(details.projectId)) return;
  await sendMail(adminEmails(), `Client approval: ${details.what} — ${details.projectName}`, layout("A client approved online", [
    ["Project", details.projectName], ["Approved", details.what], ["Signed by", details.signerName], ["When", new Date().toLocaleString("en-JM")],
  ], "Sent to E-Tech admins when a client approves through a project share link.", { label: "View the change order", path: changeOrderLink(details.projectId, details.changeOrderId) }));
}

// Tells each assignee once about each of their tasks that has become overdue: always in-app, and by
// email when email alerts are on.
export async function sendOverdueAlerts(): Promise<number> {
  let sent = 0;
  try {
    const overdue = await pool.query(
      `SELECT t.id, t.title, t.assignee, t.due_date, t.priority, t.project_id, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE p.deleted_at IS NULL AND NOT p.is_demo AND t.status <> 'complete' AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE AND t.overdue_notified_at IS NULL`
    );
    for (const t of overdue.rows) {
      await notifyTeamMembers([t.assignee], { type: "task-overdue", title: "Task overdue", details: `"${t.title}" on ${t.project_name} was due ${dateText(t.due_date)}.`, projectId: t.project_id, link: taskLink(t.project_id, t.id) });
      const to = isMailConfigured() ? emailForTeamMember(t.assignee) : null;
      if (to) {
        await sendMail([to], `Overdue task: ${t.title}`, layout("A task assigned to you is overdue", [
          ["Task", t.title], ["Project", t.project_name], ["Priority", t.priority], ["Was due", dateText(t.due_date)],
        ], "Sent once per overdue task by EEST's daily check.", { label: "Open the task", path: taskLink(t.project_id, t.id) }));
        sent++;
      }
      await pool.query(`UPDATE tasks SET overdue_notified_at = NOW() WHERE id = $1`, [t.id]);
    }
  } catch (err) {
    console.error("[alerts] Overdue task check failed:", err);
  }
  return sent;
}

// Daily overdue check: once shortly after start, then every 24 hours. Runs whether or not email
// alerts are on, since it also raises the in-app notifications.
export function startOverdueChecks(): void {
  setTimeout(() => { void sendOverdueAlerts(); }, 60_000);
  setInterval(() => { void sendOverdueAlerts(); }, 24 * 60 * 60 * 1000);
}
