import pool from "../db";
import { sendExternalMail } from "./alerts";
import { notifyTeamMembers } from "./notify";
import { brandedEmail, camsPortalUrl } from "./portal";
import { changeOrderLink } from "./links";

// Waiting on the client (EEST-007). A change order sent to the client and not yet approved or
// declined gets a reminder email to the client's approval contacts (EEST-010: the contacts on the
// client record ticked "receives approval requests", else every contact with an email), linking to
// CAMS, after 3 days, and again after 7;
// at 7 days the project's owner also gets an in-app notification. Each is sent once and recorded on
// the change order. Never for demo projects; client emails stop when an admin turns the project's
// client reminders off (the owner's 7-day notice still comes). Emails never carry prices.

const dateText = (d: unknown) => new Date(String(d)).toLocaleDateString("en-JM", { day: "numeric", month: "short", year: "numeric" });

// Who gets a client's approval requests: contacts ticked "receives approval requests" that have an
// email; if none is ticked, every contact with an email. Archived clients get none.
export async function approvalContacts(clientId: string): Promise<{ email: string; name: string }[]> {
  const row = (await pool.query(`SELECT contacts FROM clients WHERE id = $1 AND NOT archived`, [clientId])).rows[0];
  const all = ((row?.contacts || []) as { name?: string; email?: string; approver?: boolean }[])
    .map((c) => ({ email: String(c.email || "").trim(), name: String(c.name || "").trim(), approver: c.approver === true }))
    .filter((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email));
  const ticked = all.filter((c) => c.approver);
  const seen = new Set<string>();
  return (ticked.length ? ticked : all).filter((c) => !seen.has(c.email.toLowerCase()) && !!seen.add(c.email.toLowerCase())).map(({ email, name }) => ({ email, name }));
}

export async function sendClientReminders(): Promise<number> {
  let emailed = 0;
  try {
    const due = (await pool.query(
      `SELECT co.id, co.title, co.submitted_at, co.reminder_3_sent_at, co.reminder_7_sent_at,
              FLOOR(EXTRACT(EPOCH FROM (NOW() - co.submitted_at)) / 86400)::int AS days,
              p.id AS project_id, p.name AS project_name, p.client_id, p.assignee_name, p.client_reminders_off
       FROM change_orders co JOIN projects p ON p.id = co.project_id
       WHERE co.status = 'submitted' AND co.submitted_at IS NOT NULL AND p.deleted_at IS NULL AND NOT p.is_demo
         AND ((co.submitted_at <= NOW() - INTERVAL '7 days' AND co.reminder_7_sent_at IS NULL)
           OR (co.submitted_at <= NOW() - INTERVAL '3 days' AND co.reminder_3_sent_at IS NULL))`
    )).rows;
    for (const co of due) {
      const seventh = co.days >= 7 && !co.reminder_7_sent_at;
      const contacts = co.client_id && !co.client_reminders_off ? await approvalContacts(co.client_id) : [];
      const sentTo: string[] = [];
      for (const u of contacts) {
        const html = brandedEmail(`Your approval is needed: ${co.title}`, [
          `Hello${u.name ? ` ${u.name}` : ""},`,
          `E-Tech Systems sent you a change order for ${co.project_name} on ${dateText(co.submitted_at)}: "${co.title}". It has been waiting for your decision for ${co.days} days.`,
          "Open CAMS to review it and approve or decline it.",
        ], "", { label: "Review the change order in CAMS", href: camsPortalUrl() });
        if (await sendExternalMail(u.email, `Your approval is needed: ${co.title}`, html)) { sentTo.push(u.email); emailed++; }
      }
      if (seventh) {
        await notifyTeamMembers([co.assignee_name], {
          type: "client-waiting", title: "Client hasn't approved after a week",
          details: `Change order "${co.title}" on ${co.project_name} was sent on ${dateText(co.submitted_at)} and is still waiting for the client.`,
          projectId: co.project_id, link: changeOrderLink(co.project_id, co.id),
        });
      }
      await pool.query(
        `UPDATE change_orders SET reminder_3_sent_at = COALESCE(reminder_3_sent_at, NOW()), reminder_7_sent_at = CASE WHEN $2 THEN NOW() ELSE reminder_7_sent_at END WHERE id = $1`,
        [co.id, seventh]
      );
      const which = seventh ? "7-day" : "3-day";
      const details = sentTo.length
        ? `${which} reminder about change order "${co.title}" emailed to ${sentTo.join(", ")}.`
        : `${which} reminder about change order "${co.title}" not emailed (${co.client_reminders_off ? "client reminders are off for this project" : "no client contact with an email could be emailed"}).`;
      await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Client reminder', $2, 'Operations Center')`, [co.project_id, details]);
    }
  } catch (err) {
    console.error("[client-reminders] Check failed:", err);
  }
  return emailed;
}

// A change order has just been sent to the client (EEST-010): email its approval contacts once,
// with a link to CAMS. Never for demo projects. No prices in the email.
export async function sendApprovalRequest(changeOrderId: string): Promise<string[]> {
  const sentTo: string[] = [];
  try {
    const co = (await pool.query(
      `SELECT co.id, co.title, p.id AS project_id, p.name AS project_name, p.client_id FROM change_orders co JOIN projects p ON p.id = co.project_id
       WHERE co.id = $1 AND co.status = 'submitted' AND p.deleted_at IS NULL AND NOT p.is_demo`, [changeOrderId]
    )).rows[0];
    if (!co?.client_id) return sentTo;
    const contacts = await approvalContacts(co.client_id);
    for (const u of contacts) {
      const html = brandedEmail(`Your approval is needed: ${co.title}`, [
        `Hello${u.name ? ` ${u.name}` : ""},`,
        `E-Tech Systems has sent you a change order for ${co.project_name}: "${co.title}".`,
        "Open CAMS to review it and approve or decline it.",
      ], "", { label: "Review the change order in CAMS", href: camsPortalUrl() });
      if (await sendExternalMail(u.email, `Your approval is needed: ${co.title}`, html)) sentTo.push(u.email);
    }
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Client approval request', $2, 'Operations Center')`, [
      co.project_id, sentTo.length ? `Approval request for change order "${co.title}" emailed to ${sentTo.join(", ")}.` : `Approval request for change order "${co.title}" not emailed (${contacts.length ? "the email couldn't be sent" : "the client has no contact with an email"}).`,
    ]);
  } catch (err) {
    console.error(`[client-reminders] Approval request failed for ${changeOrderId}:`, err);
  }
  return sentTo;
}

// Daily: once shortly after start, then every 24 hours.
export function startClientReminderChecks(): void {
  setTimeout(() => { void sendClientReminders(); }, 90_000);
  setInterval(() => { void sendClientReminders(); }, 24 * 60 * 60 * 1000);
}
