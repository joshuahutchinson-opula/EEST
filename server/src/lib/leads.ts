import pool from "../db";
import { isCamsConfigured } from "./cams";

// Only businesses linked to CAMS are clients. Any other business is a lead: its deals carry the
// business name (projects.client) and its contacts (projects.contacts), with no client record.

const KEY = "unlinked_clients_to_leads";

// The deal's contacts followed by any of the client's it doesn't have (same email, or same name
// when there's no email, counts as the same person).
export const MERGED_CONTACTS_SQL = (dealContacts: string, clientContacts: string) => `(
  SELECT COALESCE(jsonb_agg(e ORDER BY src, ord), '[]'::jsonb) FROM (
    SELECT DISTINCT ON (k) e, src, ord FROM (
      SELECT e, 0 AS src, ord, lower(trim(COALESCE(NULLIF(e->>'email', ''), e->>'name', ''))) AS k
        FROM jsonb_array_elements(COALESCE(${dealContacts}, '[]'::jsonb)) WITH ORDINALITY AS a(e, ord)
      UNION ALL
      SELECT e, 1, ord, lower(trim(COALESCE(NULLIF(e->>'email', ''), e->>'name', '')))
        FROM jsonb_array_elements(COALESCE(${clientContacts}, '[]'::jsonb)) WITH ORDINALITY AS b(e, ord)
    ) all_contacts WHERE k <> '' ORDER BY k, src, ord
  ) kept)`;

// One-time: every client not linked to CAMS is removed. Its deals stay, as leads: each keeps the
// business name and gains the client's contacts, and its client site is cleared. In one
// transaction; the report is kept in app_settings and each deal gets an audit entry.
export async function unlinkedClientsToLeadsOnce(): Promise<void> {
  if (!isCamsConfigured()) return;
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const clients = (await db.query(`SELECT id, name, contacts FROM clients WHERE cams_client_id IS NULL ORDER BY lower(name) FOR UPDATE`)).rows;
    const removed: { name: string; deals: string[] }[] = [];
    for (const c of clients) {
      const deals = (await db.query(
        `UPDATE projects p SET client = COALESCE(NULLIF(trim(p.client), ''), $2), client_id = NULL,
           contacts = ${MERGED_CONTACTS_SQL("p.contacts", "$3::jsonb")},
           site_id = CASE WHEN p.site_id IN (SELECT id FROM client_sites WHERE client_id = $1) THEN NULL ELSE p.site_id END,
           updated_at = NOW()
         WHERE p.client_id = $1 RETURNING p.id, p.name, p.deleted_at`, [c.id, c.name, JSON.stringify(c.contacts || [])])).rows;
      for (const d of deals) {
        await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Client changed', $2, 'Operations Center')`,
          [d.id, `${c.name} isn't a CAMS client, so this deal is now a lead for ${c.name} (contacts kept on the deal).`]);
      }
      await db.query(`DELETE FROM clients WHERE id = $1`, [c.id]);
      removed.push({ name: c.name, deals: deals.filter((d) => !d.deleted_at).map((d) => d.name) });
    }
    const report = { at: new Date().toISOString(), removed };
    await db.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'Leads', NOW())`, [KEY, JSON.stringify(report)]);
    await db.query("COMMIT");
    console.log(`[leads] ${removed.length} client${removed.length === 1 ? "" : "s"} not linked to CAMS removed; their ${removed.reduce((n, r) => n + r.deals.length, 0)} deals are leads now.`);
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}
