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

// Task emails (EEST-019): each person chooses one email per event (the default) or one daily digest
// (app_settings "task_digest:<email>"). In-app notifications are unchanged either way.
const digestKey = (email: string) => `task_digest:${email.toLowerCase()}`;
export async function taskDigestOn(email: string): Promise<boolean> {
  return (await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [digestKey(email)])).rows[0]?.value === true;
}
export async function setTaskDigest(email: string, on: boolean, by: string): Promise<void> {
  await pool.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [digestKey(email), JSON.stringify(on), by]);
}
// EEST-051: some events no longer send their own email (instant: false); they still go into the
// daily digest for people who chose it, so the digest is unchanged.
async function taskMail(to: string, subject: string, heading: string, rows: [string, string][], footer: string, open: { label: string; path: string }, instant = true): Promise<void> {
  if (await taskDigestOn(to)) {
    await pool.query(`INSERT INTO task_email_digest (recipient_email, line, link) VALUES ($1, $2, $3)`, [to.toLowerCase(), subject, open.path]);
    return;
  }
  if (!instant) return;
  await sendMail([to], subject, layout(heading, rows, footer, open));
}

// A task was created with, or (re)assigned to, people: no email of its own (EEST-051; the bell
// notification still appears), only a digest line for people on the daily digest. Tell them (names: who to tell; by default the
// task's assignees).
export async function notifyTaskAssigned(taskId: string, assignedBy: string, names?: string[]): Promise<void> {
  if (!isMailConfigured()) return;
  try {
    const t = await taskWithProject(taskId);
    if (!t || t.project_is_demo) return;
    const who: string[] = names ?? (t.assignees?.length ? t.assignees : [t.assignee]);
    for (const to of new Set(who.map((n) => emailForTeamMember(n)).filter((e): e is string => !!e))) {
      await taskMail(to, `Task assigned: ${t.title}`, "You've been assigned a task", [
        ["Task", t.title], ["Project", t.project_name], ["Priority", t.priority], ["Due", dateText(t.due_date)], ["Assigned by", assignedBy],
      ], "You're receiving this because a task was assigned to you in Operations Center.", { label: "Open the task", path: taskLink(t.project_id, t.id) }, false);
    }
  } catch (err) {
    console.error(`[alerts] Task assignment alert failed for ${taskId}:`, err);
  }
}

// Someone @mentioned people in a task comment, or commented on their task (EEST-019). No email of
// its own (EEST-051), only a digest line for people on the daily digest.
export async function emailTaskComment(taskId: string, emails: string[], heading: string, author: string, body: string): Promise<void> {
  if (!isMailConfigured()) return;
  try {
    const t = await taskWithProject(taskId);
    if (!t || t.project_is_demo) return;
    for (const to of new Set(emails.map((e) => e.toLowerCase()))) {
      await taskMail(to, `${heading}: ${t.title}`, heading, [["Task", t.title], ["Project", t.project_name], ["From", author], ["Comment", body.slice(0, 500)]],
        "You're receiving this because of a comment on a task in Operations Center.", { label: "Open the task", path: taskLink(t.project_id, t.id) }, false);
    }
  } catch (err) {
    console.error(`[alerts] Task comment email failed for ${taskId}:`, err);
  }
}

// One email a day for people who chose the digest: everything since their last one. Sent at 7am
// Jamaica time (or later that day if the server was down then).
export async function sendTaskDigests(force = false): Promise<number> {
  if (!isMailConfigured()) return 0;
  const hour = Number(new Date().toLocaleString("en-US", { timeZone: "America/Jamaica", hour: "numeric", hour12: false }));
  if (!force && hour < 7) return 0;
  let sent = 0;
  try {
    const rows = (await pool.query(
      `SELECT d.* FROM task_email_digest d WHERE d.sent_at IS NULL AND (
         $1::boolean OR NOT EXISTS (SELECT 1 FROM task_email_digest x WHERE x.recipient_email = d.recipient_email AND x.sent_at > (NOW() AT TIME ZONE 'America/Jamaica')::date AT TIME ZONE 'America/Jamaica'))
       ORDER BY d.recipient_email, d.created_at`, [force]
    )).rows;
    const by = new Map<string, any[]>();
    for (const r of rows) by.set(r.recipient_email, [...(by.get(r.recipient_email) ?? []), r]);
    for (const [to, items] of by) {
      const list = items.map((i) => {
        const url = i.link ? absoluteLink(i.link) : null;
        return `<li style="margin:4px 0">${url ? `<a href="${esc(url)}">${esc(i.line)}</a>` : esc(i.line)}</li>`;
      }).join("");
      await sendMail([to], `Your Operations Center tasks: ${items.length} update${items.length === 1 ? "" : "s"}`, `<div style="font-family:Calibri,Arial,sans-serif;font-size:14px;color:#1f2937">
  <h2 style="color:#1D4D89;margin:0 0 12px">Your task updates</h2><ul style="padding-left:18px">${list}</ul>
  <p style="color:#9ca3af;font-size:12px;margin-top:18px">You chose one daily email for task updates. Change this under the bell in Operations Center.</p></div>`);
      await pool.query(`UPDATE task_email_digest SET sent_at = NOW() WHERE id = ANY($1)`, [items.map((i) => i.id)]);
      sent++;
    }
  } catch (err) {
    console.error("[alerts] Task digest failed:", err);
  }
  return sent;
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
      `SELECT t.id, t.title, t.assignee, t.assignees, t.due_date, t.priority, t.project_id, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE p.deleted_at IS NULL AND NOT p.is_demo AND t.status <> 'complete' AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE AND t.overdue_notified_at IS NULL`
    );
    for (const t of overdue.rows) {
      // Every assignee (EEST-019), not only the first.
      const names: string[] = t.assignees?.length ? t.assignees : [t.assignee];
      await notifyTeamMembers(names, { type: "task-overdue", title: "Task overdue", details: `"${t.title}" on ${t.project_name} was due ${dateText(t.due_date)}.`, projectId: t.project_id, link: taskLink(t.project_id, t.id) });
      for (const to of isMailConfigured() ? new Set(names.map((n) => emailForTeamMember(n)).filter((e): e is string => !!e)) : []) {
        await sendMail([to], `Overdue task: ${t.title}`, layout("A task assigned to you is overdue", [
          ["Task", t.title], ["Project", t.project_name], ["Priority", t.priority], ["Was due", dateText(t.due_date)],
        ], "Sent once per overdue task by Operations Center's daily check.", { label: "Open the task", path: taskLink(t.project_id, t.id) }));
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
  // Task digests (EEST-019): checked hourly, sent once a day from 7am Jamaica time.
  setInterval(() => { void sendTaskDigests(); }, 60 * 60 * 1000);
}
