import pool from "../db";
import { logCamsLink } from "./camsSync";

// Expiring warranties and MSAs become sales leads (INT-4). Each day CAMS sends every asset warranty
// (door controller, reader and lock each count) and software MSA expiring in the next 90 days,
// grouped by client. EEST keeps one renewal lead per client per quarter (Sales pipeline, stage
// lead, lead source "CAMS renewal") listing the items and their dates; items expiring later in the
// quarter are added to it. Once that lead is won, lost or deleted it isn't recreated or added to
// that quarter. An item already on any renewal lead isn't added again. Value and chance of sale
// are left for sales to fill in.

export interface RenewalItem { key: string; name: string; type?: string; label?: string; site?: string; expiry_date: string }
export interface RenewalClient { cams_client_id: number; name?: string; items: RenewalItem[] }

const LEAD_SOURCE = "CAMS renewal";
const quarterOf = (d = new Date()) => {
  const j = new Date(d.toLocaleString("en-US", { timeZone: "America/Jamaica" }));
  return `${j.getFullYear()}-Q${Math.floor(j.getMonth() / 3) + 1}`;
};
const ymd = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const dateText = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// The lead's notes: every item on it, soonest first.
async function leadNotes(projectId: string): Promise<{ notes: string; count: number; first: string | null }> {
  const rows = (await pool.query(
    `SELECT name, item_type, label, site, to_char(expiry_date, 'YYYY-MM-DD') AS expiry FROM cams_renewal_items WHERE project_id = $1 ORDER BY expiry_date, name`, [projectId])).rows;
  const lines = rows.map((r) => `• ${r.site ? `${r.site} / ` : ""}${r.name}${r.item_type ? ` (${r.item_type})` : ""}: ${r.label || "Warranty"} ${dateText(r.expiry)}`);
  return { notes: `Expiring in CAMS:\n${lines.join("\n")}`.slice(0, 8000), count: rows.length, first: rows[0]?.expiry ?? null };
}

export async function ingestRenewals(clients: RenewalClient[]): Promise<{ leadsCreated: number; leadsUpdated: number; itemsAdded: number; skipped: number }> {
  const out = { leadsCreated: 0, leadsUpdated: 0, itemsAdded: 0, skipped: 0 };
  const quarter = quarterOf();
  for (const rc of clients) {
    const client = (await pool.query(`SELECT id, name, is_demo, archived FROM clients WHERE cams_client_id = $1`, [rc.cams_client_id])).rows[0];
    if (!client || client.is_demo || client.archived) { out.skipped++; continue; }
    const items = (rc.items || [])
      .map((i) => ({ key: clip(i?.key, 120), name: clip(i?.name, 200), type: clip(i?.type, 60), label: clip(i?.label, 60), site: clip(i?.site, 200), expiry: ymd(i?.expiry_date) }))
      .filter((i) => i.key && i.name && i.expiry);
    if (!items.length) continue;
    // Items already on a renewal lead (this quarter's or an earlier one) aren't added again.
    const known = new Set((await pool.query(
      `SELECT item_key || '|' || to_char(expiry_date, 'YYYY-MM-DD') AS k FROM cams_renewal_items WHERE client_id = $1`, [client.id])).rows.map((r) => r.k));
    const fresh = items.filter((i) => !known.has(`${i.key}|${i.expiry}`));
    if (!fresh.length) continue;

    const link = (await pool.query(
      `SELECT l.project_id, p.stage, p.deleted_at FROM cams_renewal_leads l LEFT JOIN projects p ON p.id = l.project_id WHERE l.client_id = $1 AND l.quarter = $2`,
      [client.id, quarter])).rows[0];
    // This quarter's lead was won, lost or deleted: nothing more for this quarter.
    if (link && (!link.project_id || link.deleted_at || link.stage === "win" || link.stage === "lose")) continue;

    let projectId: string = link?.project_id;
    const created = !projectId;
    if (created) {
      projectId = (await pool.query(
        `INSERT INTO projects (name, client, client_id, stage, risk, pipeline_type, lead_source, summary, notes, stage_history)
         VALUES ($1, $2, $3, 'lead', 'low', 'sales', $4, $5, '', $6) RETURNING id`,
        [`${client.name}: warranty and MSA renewals (${quarter})`, client.name, client.id, LEAD_SOURCE,
         `Warranties and MSAs expiring in the next 90 days, from CAMS.`, JSON.stringify([{ stage: "lead", date: new Date().toISOString() }])]
      )).rows[0].id;
      const claim = await pool.query(`INSERT INTO cams_renewal_leads (client_id, quarter, project_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [client.id, quarter, projectId]);
      if (!claim.rowCount) { await pool.query(`DELETE FROM projects WHERE id = $1`, [projectId]); continue; } // another run made it
      out.leadsCreated++;
    }
    let added = 0;
    for (const i of fresh) {
      const r = await pool.query(
        `INSERT INTO cams_renewal_items (client_id, project_id, item_key, expiry_date, name, item_type, label, site) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (client_id, item_key, expiry_date) DO NOTHING`,
        [client.id, projectId, i.key, i.expiry, i.name, i.type || null, i.label || null, i.site || null]);
      added += r.rowCount ?? 0;
    }
    if (!added && !created) continue;
    out.itemsAdded += added;
    if (!created) out.leadsUpdated++;
    const { notes, count, first } = await leadNotes(projectId);
    await pool.query(
      `UPDATE projects SET notes = $2, summary = $3, updated_at = NOW() WHERE id = $1`,
      [projectId, notes, `${count} warrant${count === 1 ? "y or MSA" : "ies and MSAs"} expiring${first ? `, the first on ${dateText(first)}` : ""} (from CAMS).`]);
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Renewal lead', $2, 'CAMS (via CAMS)')`,
      [projectId, `${created ? "Created from" : "Added to from"} CAMS: ${added} expiring item${added === 1 ? "" : "s"}.`]);
    if (created) await logCamsLink("Renewal lead", `Renewal lead for ${client.name} (${quarter}) created from CAMS expiry dates.`, "CAMS (via CAMS)");
  }
  return out;
}
