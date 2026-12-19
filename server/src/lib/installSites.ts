import pool from "../db";
import { logCamsLink, queueCams } from "./camsSync";
import { siteNameCase } from "./siteName";

// INT-12: Installation uses the client's Sites. A project's devices are grouped by, and assigned
// to, the client's sites (client_sites, the same records linked to CAMS by cams_zone_id). Each
// install zone is now the project's place at one site (install_zones.site_id) and shows the site's
// name; devices, doors and assets keep pointing at it, so nothing moves. Zones without a site (the
// project's "Unassigned" bucket, and projects with no client) show as "No site". Adding a site on
// Installation adds it to the client, and so to CAMS.

type Db = { query: typeof pool.query };

// What people see for an install zone (alias: the install_zones alias in the query): its site's name
// (kept in install_zones.name), and "No site" for the project's bucket of assets with no site.
export const siteLabel = (alias: string) => `CASE WHEN ${alias}.site_id IS NULL AND ${alias}.name = 'Unassigned' THEN 'No site' ELSE ${alias}.name END`;

const norm = (s: string) => s.trim().toLowerCase();

// The client's site with this name (archived ones count, and are restored), or a new one. A new
// site of a CAMS-linked, non-demo client goes to CAMS as a zone.
// queue: false when inside a transaction (queue it after the commit, or CAMS may look too early).
export async function findOrCreateClientSite(db: Db, clientId: string, name: string, actor?: string | null, queue = true): Promise<{ id: string; name: string; created: boolean; restored: boolean }> {
  const clean = siteNameCase(name.slice(0, 200));
  const found = (await db.query(`SELECT id, name, archived FROM client_sites WHERE client_id = $1 AND lower(trim(name)) = $2`, [clientId, norm(clean)])).rows[0];
  if (found) {
    if (found.archived) await db.query(`UPDATE client_sites SET archived = FALSE, updated_at = NOW() WHERE id = $1`, [found.id]);
    return { id: found.id, name: found.name, created: false, restored: !!found.archived };
  }
  const created = (await db.query(
    `INSERT INTO client_sites (client_id, name, is_demo) SELECT id, $2, is_demo FROM clients WHERE id = $1 RETURNING id, name`,
    [clientId, clean]
  )).rows[0];
  if (!created) throw new Error("Client not found");
  if (queue) await queueSiteIfLinked(db, created.id, actor);
  return { id: created.id, name: created.name, created: true, restored: false };
}

export async function queueSiteIfLinked(db: Db, siteId: string, actor?: string | null): Promise<void> {
  const linked = (await db.query(`SELECT 1 FROM client_sites s JOIN clients c ON c.id = s.client_id WHERE s.id = $1 AND c.cams_client_id IS NOT NULL AND NOT c.is_demo AND NOT s.is_demo`, [siteId])).rows.length;
  if (linked) queueCams("site", siteId, actor);
}

// The project's install zone for a site: the existing one, or a new one (last in order).
export async function zoneForSite(db: Db, projectId: string, siteId: string): Promise<{ id: string; created: boolean }> {
  const found = (await db.query(`SELECT id FROM install_zones WHERE project_id = $1 AND site_id = $2 ORDER BY sort_order LIMIT 1`, [projectId, siteId])).rows[0];
  if (found) return { id: found.id, created: false };
  const made = (await db.query(
    `INSERT INTO install_zones (name, project_id, site_id, sort_order)
     SELECT s.name, $1, s.id, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM install_zones WHERE project_id = $1) FROM client_sites s WHERE s.id = $2 RETURNING id`,
    [projectId, siteId]
  )).rows[0];
  return { id: made.id, created: true };
}

// One-time (INT-12): each existing install zone is matched to a site of its project's client: its
// saved Send to CAMS mapping first (the CAMS zone it was sent to, by name), then an exact name match;
// any left over become new client sites with the same name. Devices keep their grouping (they stay
// in their zone). Nothing is deleted. The report is kept in app_settings and on the audit log.
const KEY = "int12_install_sites";

export interface SiteMatchingReport {
  at: string;
  byMapping: string[]; byName: string[]; created: string[]; restored: string[];
  noSite: number; noClient: string[];
}

export async function matchInstallZonesToSites(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  const zones = (await pool.query(
    `SELECT z.id, z.name, p.id AS project_id, p.name AS project_name, p.client_id,
            COALESCE(cpc.cams_client_id, c.cams_client_id) AS cams_client_id
     FROM install_zones z JOIN projects p ON p.id = z.project_id
     LEFT JOIN clients c ON c.id = p.client_id
     LEFT JOIN cams_project_clients cpc ON cpc.project_id = p.id
     WHERE z.site_id IS NULL AND NOT COALESCE(z.is_quick_support, FALSE)
     ORDER BY lower(p.name), z.sort_order`
  )).rows;
  const report: SiteMatchingReport = { at: new Date().toISOString(), byMapping: [], byName: [], created: [], restored: [], noSite: 0, noClient: [] };
  const newSites: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const z of zones) {
      const label = `${z.project_name} · ${z.name}`;
      // The bucket for assets with no zone stays "No site".
      if (z.name === "Unassigned") { report.noSite++; continue; }
      if (!z.client_id) { report.noClient.push(label); continue; }
      let siteId: string | null = null, siteName = "";
      // 1. The CAMS zone it was mapped to on Send to CAMS, if the client has a site by that name.
      if (z.cams_client_id) {
        const mapped = (await client.query(`SELECT cams_zone FROM cams_zone_choices WHERE cams_client_id = $1 AND eest_zone_name = $2`, [z.cams_client_id, z.name])).rows[0]?.cams_zone;
        if (mapped) {
          const s = (await client.query(`SELECT id, name, archived FROM client_sites WHERE client_id = $1 AND lower(trim(name)) = $2`, [z.client_id, norm(mapped)])).rows[0];
          if (s) {
            siteId = s.id; siteName = s.name;
            if (s.archived) { await client.query(`UPDATE client_sites SET archived = FALSE, updated_at = NOW() WHERE id = $1`, [s.id]); report.restored.push(s.name); }
            report.byMapping.push(`${label} → ${s.name}`);
          }
        }
      }
      // 2. Exact name, 3. a new client site with the same name.
      if (!siteId) {
        const s = await findOrCreateClientSite(client, z.client_id, z.name, null, false);
        siteId = s.id; siteName = s.name;
        if (s.created) newSites.push(s.id);
        if (s.restored) report.restored.push(s.name);
        (s.created ? report.created : report.byName).push(`${label} → ${s.name}`);
      }
      await client.query(`UPDATE install_zones SET site_id = $2, name = $3 WHERE id = $1`, [z.id, siteId, siteName]);
    }
    await client.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'INT-12', NOW()) ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(report)]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  for (const id of newSites) await queueSiteIfLinked(pool, id, "Operations Center (INT-12)");
  const lines = [
    `Install zones matched to client sites: ${report.byMapping.length} by their Send to CAMS mapping, ${report.byName.length} by name, ${report.created.length} new site${report.created.length === 1 ? "" : "s"} created.`,
    report.created.length ? `Created: ${report.created.join("; ")}.` : "",
    report.restored.length ? `Archived sites back in use: ${report.restored.join("; ")}.` : "",
    report.noClient.length ? `Left as they were (the project has no client): ${report.noClient.join("; ")}.` : "",
  ].filter(Boolean).join(" ");
  await logCamsLink("INT-12 sites", lines);
  console.log(`[int12] ${lines}`);
}

export async function siteMatchingReport(): Promise<SiteMatchingReport | null> {
  return (await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [KEY])).rows[0]?.value ?? null;
}
