import pool from "../db";
import { emailForTeamMember, teamDirectory } from "./team";
import { getRoleForEmail } from "./microsoftAuth";

// In-app notifications (the bell): one row per recipient, addressed by email. Recipients are team
// members, resolved from team names through the team directory. Separate from the audit trail and
// from email alerts (lib/alerts.ts). Best effort: failures are logged, never thrown at callers.

export interface NotificationInput {
  type: string;
  title: string;
  details?: string | null;
  projectId?: string | null;
  link?: string | null;
}

export const adminEmails = () => teamDirectory().filter((m) => getRoleForEmail(m.email) === "admin").map((m) => m.email);

// Without a more exact link (EEST-008), a notification opens its project.
const projectLink = (projectId?: string | null) => (projectId ? `/projects/${projectId}` : null);

export async function notifyEmails(emails: (string | null | undefined)[], n: NotificationInput, opts: { exceptEmail?: string | null } = {}): Promise<void> {
  try {
    const except = opts.exceptEmail?.toLowerCase();
    let to = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.toLowerCase()))].filter((e) => e !== except);
    if (!to.length) return;
    // Tech never sees the Sales pipeline, so they aren't told about Sales deals. Nothing is ever
    // sent for a demo project (EEST-016).
    if (n.projectId) {
      const p = (await pool.query(`SELECT pipeline_type, is_demo FROM projects WHERE id::text = $1`, [n.projectId])).rows[0];
      if (p?.is_demo) return;
      if (p && p.pipeline_type !== "project") to = to.filter((e) => getRoleForEmail(e) === "admin");
    }
    for (const email of to) {
      await pool.query(
        `INSERT INTO notifications (recipient_email, type, title, details, project_id, link) VALUES ($1, $2, $3, $4, $5, $6)`,
        [email, n.type, n.title, n.details ?? null, n.projectId ?? null, n.link ?? projectLink(n.projectId)]
      );
    }
  } catch (err) {
    console.error(`[notify] Failed to create "${n.title}" notifications:`, err);
  }
}

// Team names (task assignees, device assignees, collaborators) -> their emails. Names not on the
// team are skipped.
export async function notifyTeamMembers(names: (string | null | undefined)[], n: NotificationInput, opts: { exceptEmail?: string | null } = {}): Promise<void> {
  await notifyEmails(names.map((name) => emailForTeamMember(name)), n, opts);
}

export async function notifyAdmins(n: NotificationInput): Promise<void> {
  await notifyEmails(adminEmails(), n);
}
