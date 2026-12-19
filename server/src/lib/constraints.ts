import fs from "fs";
import path from "path";
import crypto from "crypto";
import pool from "../db";
import { storeUpload } from "./storage";
import { DOCUMENTS_DIR } from "./uploads";
import { cams } from "./cams";
import { queueCams, registerCamsSender } from "./camsSync";

// Constraints, "Needs from client" (INT-13): something a project is waiting on, raised by staff on
// the project page or on Installation: a manlift at a site by a date, a room unlocked, power run. Each
// is needed from the client, E-Tech or a contractor, may name a site and the devices (or the whole
// site) it blocks, and is shown to the client in CAMS or kept internal. Open, Arranged (the client
// says it's arranged) or Resolved (staff). Only admins can show one to the client; a tech's stays
// internal until an admin shows it. Every change is on the project's audit log.

export const NEEDED_FROM = ["client", "etech", "contractor"] as const;
export type NeededFrom = (typeof NEEDED_FROM)[number];
export const NEEDED_FROM_LABEL: Record<NeededFrom, string> = { client: "Client", etech: "E-Tech", contractor: "Contractor" };
export const CONSTRAINT_STATUSES = ["open", "arranged", "resolved"] as const;
export type ConstraintStatus = (typeof CONSTRAINT_STATUSES)[number];
export const CONSTRAINT_STATUS_LABEL: Record<ConstraintStatus, string> = { open: "Open", arranged: "Arranged", resolved: "Resolved" };

const TZ = "America/Jamaica";
export const day = (v: unknown): string | null => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

// Each constraint with its site and the install devices it blocks: the ones named, and every device
// of the project at its site when it blocks the whole site. Resolved ones block nothing.
export const CONSTRAINT_SELECT = `
  SELECT c.*, s.name AS site_name, s.cams_zone_id,
    CASE WHEN c.status = 'resolved' THEN ARRAY[]::uuid[] ELSE ARRAY(
      SELECT d.id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
      WHERE z.project_id = c.project_id AND (d.id = ANY(c.blocked_device_ids) OR (c.blocks_site AND c.site_id IS NOT NULL AND z.site_id = c.site_id))
    ) END AS blocked_ids
  FROM project_constraints c LEFT JOIN client_sites s ON s.id = c.site_id`;

// For staff (Operations Center).
export const mapConstraint = (c: any) => ({
  id: c.id as string, projectId: c.project_id as string, title: c.title as string, details: (c.details || "") as string,
  neededFrom: c.needed_from as NeededFrom, siteId: (c.site_id || null) as string | null, siteName: (c.site_name || null) as string | null,
  neededBy: day(c.needed_by), blocksSite: c.blocks_site === true, deviceIds: (c.blocked_device_ids || []) as string[], blockedDeviceIds: (c.blocked_ids || []) as string[],
  showToClient: c.show_to_client === true, status: c.status as ConstraintStatus,
  arrangedNote: c.arranged_note || null, arrangedDate: day(c.arranged_date), arrangedBy: c.arranged_by || null, arrangedAt: c.arranged_at || null,
  resolvedBy: c.resolved_by || null, resolvedAt: c.resolved_at || null, clientNotifiedAt: c.client_notified_at || null,
  createdBy: c.created_by || null, createdAt: c.created_at, updatedAt: c.updated_at,
});

// For the client (CAMS portal), built field by field: never who raised it, internal state or contractor names.
export const clientConstraint = (c: any) => ({
  id: c.id as string, projectId: c.project_id as string, title: c.title as string, details: (c.details || "") as string,
  needsFromYou: c.needed_from === "client", site: (c.site_name || null) as string | null, camsZoneId: c.cams_zone_id ?? null,
  neededBy: day(c.needed_by), status: c.status as "open" | "arranged", blocksWork: ((c.blocked_ids || []) as string[]).length > 0 || c.blocks_site === true,
  ...(c.status === "arranged" ? { arrangedAt: c.arranged_at || null, arrangedDate: day(c.arranged_date), arrangedNote: c.arranged_note || null } : {}),
});

// What the client sees: shown to them and not resolved.
export async function clientConstraintsFor(projectIds: string[]) {
  if (!projectIds.length) return [];
  return (await pool.query(`${CONSTRAINT_SELECT} WHERE c.project_id = ANY($1::uuid[]) AND c.show_to_client AND c.status <> 'resolved' ORDER BY c.needed_by NULLS LAST, c.created_at`, [projectIds])).rows.map(clientConstraint);
}

// "Blocked: Manlift required" on Installation, by device id (the soonest-needed first).
export async function blockingByDevice(projectIds: string[] | null): Promise<Map<string, { id: string; title: string }[]>> {
  const rows = (await pool.query(
    `${CONSTRAINT_SELECT} JOIN projects p ON p.id = c.project_id WHERE c.status <> 'resolved' AND p.deleted_at IS NULL ${projectIds ? "AND c.project_id = ANY($1::uuid[])" : ""} ORDER BY c.needed_by NULLS LAST, c.created_at`,
    projectIds ? [projectIds] : []
  )).rows;
  const m = new Map<string, { id: string; title: string }[]>();
  for (const c of rows) for (const d of c.blocked_ids as string[]) m.set(d, [...(m.get(d) || []), { id: c.id, title: c.title }]);
  return m;
}

// The client's email for a constraint goes through CAMS, where the client's email settings are
// (FEAT-010): when it's raised (or first shown to them) and 3 days before it's needed. Never for demo
// projects, internal constraints or ones not needed from the client.
export function queueConstraintNotice(constraintId: string, kind: "raised" | "reminder", actor?: string | null) {
  queueCams("constraint-notice", `${constraintId}:${kind}`, actor);
}

registerCamsSender("constraint-notice", async (ref, actor) => {
  const [id, kind] = ref.split(":");
  const c = (await pool.query(
    `SELECT c.*, s.name AS site_name, p.name AS project_name, p.is_demo, p.deleted_at, cl.cams_client_id, cl.is_demo AS client_demo
     FROM project_constraints c JOIN projects p ON p.id = c.project_id LEFT JOIN clients cl ON cl.id = p.client_id LEFT JOIN client_sites s ON s.id = c.site_id
     WHERE c.id::text = $1`, [id])).rows[0];
  if (!c || c.is_demo || c.client_demo || c.deleted_at || !c.show_to_client || c.needed_from !== "client" || !c.cams_client_id) return;
  if (c.status !== "open" && !(kind === "raised" && c.status === "arranged")) return;
  const r = await cams<{ sentTo?: string[] }>("POST", "/client-notices", {
    // constraint_id: CAMS shows a reminded request again to anyone who hid it (FEAT-020).
    client_id: c.cams_client_id, kind: kind === "reminder" ? "constraint-reminder" : "constraint-raised", constraint_id: c.id,
    project_name: c.project_name, title: c.title, details: c.details || "", site: c.site_name || null, needed_by: day(c.needed_by),
  }, actor);
  const to = Array.isArray(r?.sentTo) ? r.sentTo : [];
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Client notice', $2, 'Operations Center')`, [
    c.project_id, to.length ? `${kind === "reminder" ? "Reminder about" : "Notice of"} "${c.title}" emailed to the client (${to.join(", ")}) via CAMS.` : `${kind === "reminder" ? "Reminder about" : "Notice of"} "${c.title}" not emailed: no one at the client receives these emails.`,
  ]);
});

// Hourly: a reminder 3 days before an open client constraint is needed (once; not the day after the
// first notice).
export async function queueConstraintReminders(): Promise<number> {
  try {
    const due = (await pool.query(
      `UPDATE project_constraints c SET reminder_sent_at = NOW()
       FROM projects p WHERE p.id = c.project_id AND p.deleted_at IS NULL AND NOT COALESCE(p.is_demo, FALSE)
         AND c.status = 'open' AND c.show_to_client AND c.needed_from = 'client' AND c.reminder_sent_at IS NULL AND c.needed_by IS NOT NULL
         AND c.needed_by <= (NOW() AT TIME ZONE '${TZ}')::date + 3 AND c.needed_by >= (NOW() AT TIME ZONE '${TZ}')::date
         AND (c.client_notified_at IS NULL OR c.client_notified_at < NOW() - INTERVAL '1 day')
       RETURNING c.id`)).rows;
    for (const r of due) queueConstraintNotice(r.id, "reminder");
    return due.length;
  } catch (err) {
    console.error("[constraints] Reminder check failed:", err);
    return 0;
  }
}

export function startConstraintReminders(): void {
  setTimeout(() => { void queueConstraintReminders(); }, 120_000);
  setInterval(() => { void queueConstraintReminders(); }, 60 * 60 * 1000);
}

// A client constraint just became visible (raised shown, or shown later): its notice, once.
export async function noticeIfNewlyShown(constraintId: string, actor?: string | null) {
  const r = await pool.query(
    `UPDATE project_constraints SET client_notified_at = NOW() WHERE id = $1 AND client_notified_at IS NULL AND show_to_client AND needed_from = 'client' AND status = 'open' RETURNING id`, [constraintId]);
  if (r.rowCount) queueConstraintNotice(constraintId, "raised", actor);
}

// A file the client sent when marking a constraint arranged: kept with the project's documents
// (internal, never shared back), tied to the constraint, in the project folder under "Constraints".
export async function saveConstraintFile(projectId: string, constraint: { id: string; title: string }, file: { filename: string; buf: Buffer; mimetype: string }, user: { name: string }) {
  const stored = `${Date.now()}-${crypto.randomInt(1e9)}${path.extname(file.filename).toLowerCase()}`;
  fs.writeFileSync(path.join(DOCUMENTS_DIR, stored), file.buf);
  const fileUrl = `/uploads/documents/${stored}`;
  await storeUpload(fileUrl, { projectId, subPath: ["Constraints", constraint.title || "Constraint"] }, file.filename);
  await pool.query(
    `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, constraint_id, shared_with_client, has_prices) VALUES ($1, $2, $3, $4, $5, $6, 'constraint', $7, FALSE, FALSE)`,
    [projectId, file.filename, fileUrl, file.mimetype, file.buf.length, `${user.name} (via CAMS)`, constraint.id]
  );
}
