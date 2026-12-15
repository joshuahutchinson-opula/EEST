import pool from "../db";
import { logCamsLink } from "./camsSync";
import { notifyAdmins } from "./notify";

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

// The lead's notes: every item on it, soonest first, marking those the client asked a quote for.
async function leadNotes(projectId: string): Promise<{ notes: string; count: number; first: string | null }> {
  const rows = (await pool.query(
    `SELECT name, item_type, label, site, to_char(expiry_date, 'YYYY-MM-DD') AS expiry, quote_requested_at FROM cams_renewal_items WHERE project_id = $1 ORDER BY expiry_date, name`, [projectId])).rows;
  const lines = rows.map((r) => `• ${r.site ? `${r.site} / ` : ""}${r.name}${r.item_type ? ` (${r.item_type})` : ""}: ${r.label || "Warranty"} ${dateText(r.expiry)}${r.quote_requested_at ? " (client requested a quote via CAMS)" : ""}`);
  const asked = rows.some((r) => r.quote_requested_at) ? "Client requested a quote via CAMS.\n\n" : "";
  return { notes: `${asked}Expiring in CAMS:\n${lines.join("\n")}`.slice(0, 8000), count: rows.length, first: rows[0]?.expiry ?? null };
}

async function refreshLeadNotes(projectId: string): Promise<void> {
  const { notes, count, first } = await leadNotes(projectId);
  await pool.query(
    `UPDATE projects SET notes = $2, summary = $3, updated_at = NOW() WHERE id = $1`,
    [projectId, notes, `${count} warrant${count === 1 ? "y or MSA" : "ies and MSAs"} expiring${first ? `, the first on ${dateText(first)}` : ""} (from CAMS).`]);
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
    await refreshLeadNotes(projectId);
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Renewal lead', $2, 'CAMS (via CAMS)')`,
      [projectId, `${created ? "Created from" : "Added to from"} CAMS: ${added} expiring item${added === 1 ? "" : "s"}.`]);
    if (created) await logCamsLink("Renewal lead", `Renewal lead for ${client.name} (${quarter}) created from CAMS expiry dates.`, "CAMS (via CAMS)");
  }
  return out;
}

// A client asked for a renewal quote from CAMS "Needs your attention" (FEAT-006). The items go on
// the client's renewal lead as the daily list would put them, are marked as quote requested, and
// the lead's notes and audit trail say "Client requested a quote via CAMS". Only live leads (not
// won, lost or deleted) are marked. Returns how many leads it touched.
export async function requestRenewalQuote(camsClientId: number, items: RenewalItem[], user: { name: string; email: string }): Promise<{ leads: number; clientFound: boolean }> {
  const client = (await pool.query(`SELECT id, name, is_demo, archived FROM clients WHERE cams_client_id = $1`, [camsClientId])).rows[0];
  if (!client || client.is_demo || client.archived) return { leads: 0, clientFound: false };
  await ingestRenewals([{ cams_client_id: camsClientId, items }]);
  const keys = items.map((i) => ({ key: clip(i?.key, 120), expiry: ymd(i?.expiry_date) })).filter((i) => i.key && i.expiry).map((i) => `${i.key}|${i.expiry}`);
  if (!keys.length) return { leads: 0, clientFound: true };
  const rows = (await pool.query(
    `UPDATE cams_renewal_items ri SET quote_requested_at = NOW(), quote_requested_by = $3
     FROM projects p WHERE p.id = ri.project_id AND p.deleted_at IS NULL AND p.stage NOT IN ('win', 'lose')
       AND ri.client_id = $1 AND (ri.item_key || '|' || to_char(ri.expiry_date, 'YYYY-MM-DD')) = ANY($2::text[])
     RETURNING ri.project_id`, [client.id, keys, user.name])).rows;
  const leads = [...new Set(rows.map((r) => r.project_id as string))];
  for (const projectId of leads) {
    const n = rows.filter((r) => r.project_id === projectId).length;
    const what = `${n} expiring item${n === 1 ? "" : "s"}`;
    await refreshLeadNotes(projectId);
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Quote requested', $2, $3, $4)`,
      [projectId, `Client requested a quote via CAMS for ${what}.`, `${user.name} (via CAMS)`, user.email]);
    await notifyAdmins({ type: "renewal-quote", title: "Client requested a renewal quote", details: `${user.name} (${client.name}) requested a quote via CAMS for ${what}.`, projectId });
  }
  return { leads: leads.length, clientFound: true };
}
