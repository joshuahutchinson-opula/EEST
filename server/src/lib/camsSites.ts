import pool from "../db";
import { cams, isCamsConfigured } from "./cams";
import { logCamsLink } from "./camsSync";
import { siteNameCase } from "./siteName";

// INT-24: for a client linked to CAMS (not demo), CAMS's sites are the truth. Operations Center's
// client sites are made to match them exactly:
//   - each CAMS site has an Operations Center site linked by cams_zone_id, with CAMS's name;
//   - an Operations Center site CAMS doesn't have is merged into the CAMS site of the same name
//     (ignoring case and spaces), or else retired (FEAT-022: removed, once what points at it has moved);
//   - everything pointing at a merged or retired site moves to the right CAMS site: install zones
//     (with their devices, doors and equipment), projects' sites, constraints and inventory "With
//     client" locations. What can't be placed safely is left on "No site" and listed, never guessed.
// Run once for every linked client at start-up (the report is kept), then on each client sync.
// CAMS's list is the site names on the client's CAMS assets (CAMS adds them to its zones when
// asked for zone-links), so the run is repeated once under a new key now that it includes them.
// A site still waiting to reach CAMS (in the outbox) is left alone.

type Db = { query: typeof pool.query };
const KEY = "cams_sites_from_assets";

const squash = (s: string) => String(s || "").replace(/\s+/g, "").toLowerCase();

export interface ClientSiteResult {
  client: string;
  matched: string[]; renamed: string[]; created: string[]; merged: string[]; retired: string[];
  devicesMoved: number;
  // Devices, projects, constraints or inventory left with no site, for an admin to place.
  noSite: string[];
}
export interface CamsSitesReport { at: string; clients: ClientSiteResult[]; skipped: string[] }

interface CamsZone { id: number; name: string; eest_site_id: string | null }

// Moves one project's install zone onto a site: if the project already has a zone there, the
// zone's devices, doors and equipment join it (the emptied zone stays, with no site, for history);
// otherwise the zone itself moves. Returns how many devices moved.
async function moveZone(db: Db, zone: { id: string; project_id: string }, site: { id: string; name: string }): Promise<number> {
  const there = (await db.query(`SELECT id FROM install_zones WHERE project_id = $1 AND site_id = $2 AND id <> $3 ORDER BY sort_order LIMIT 1`, [zone.project_id, site.id, zone.id])).rows[0];
  const n = (await db.query(`SELECT COUNT(*)::int AS n FROM install_devices WHERE zone_id = $1`, [zone.id])).rows[0].n as number;
  if (!there) {
    await db.query(`UPDATE install_zones SET site_id = $2, name = $3 WHERE id = $1`, [zone.id, site.id, site.name]);
    return n;
  }
  for (const t of ["install_devices", "install_doors", "project_assets"]) await db.query(`UPDATE ${t} SET zone_id = $2 WHERE zone_id = $1`, [zone.id, there.id]);
  await dropEmptyZone(db, zone.id);
  return n;
}

// An install zone emptied by a move goes (only when nothing points at it any more).
async function dropEmptyZone(db: Db, zoneId: string) {
  await db.query(
    `DELETE FROM install_zones z WHERE z.id = $1 AND NOT EXISTS (SELECT 1 FROM install_devices WHERE zone_id = z.id)
       AND NOT EXISTS (SELECT 1 FROM install_doors WHERE zone_id = z.id) AND NOT EXISTS (SELECT 1 FROM project_assets WHERE zone_id = z.id)`, [zoneId]);
}

// The project's "No site" bucket (its Unassigned zone), made when it has none.
async function noSiteZone(db: Db, projectId: string): Promise<string> {
  const found = (await db.query(`SELECT id FROM install_zones WHERE project_id = $1 AND site_id IS NULL AND name = 'Unassigned' ORDER BY sort_order LIMIT 1`, [projectId])).rows[0];
  if (found) return found.id;
  return (await db.query(
    `INSERT INTO install_zones (name, project_id, sort_order) SELECT 'Unassigned', $1, COALESCE(MAX(sort_order), -1) + 1 FROM install_zones WHERE project_id = $1 RETURNING id`, [projectId]
  )).rows[0].id;
}

// Points everything at site `from` to `to` (null: no site), listing what's left without one.
async function moveSiteRefs(db: Db, from: { id: string; name: string }, to: { id: string; name: string } | null, camsClientId: number, zoneSites: Map<string, { id: string; name: string }>, out: ClientSiteResult) {
  const zones = (await db.query(
    `SELECT z.id, z.name, z.project_id, p.name AS project_name FROM install_zones z JOIN projects p ON p.id = z.project_id WHERE z.site_id = $1`, [from.id]
  )).rows;
  for (const z of zones) {
    // A retired site's zone goes where its Send to CAMS mapping put it, when that's a CAMS site.
    let target = to;
    if (!target) {
      const mapped = (await db.query(`SELECT cams_zone FROM cams_zone_choices WHERE cams_client_id = $1 AND eest_zone_name = ANY($2::text[]) LIMIT 1`, [camsClientId, [z.name, from.name]])).rows[0]?.cams_zone;
      if (mapped) target = zoneSites.get(squash(mapped)) || null;
    }
    if (target) { out.devicesMoved += await moveZone(db, z, target); continue; }
    // No safe place: its devices go to the project's "No site" bucket, remembering where they were.
    const bucket = await noSiteZone(db, z.project_id);
    const devs = (await db.query(`UPDATE install_devices SET zone_id = $2, former_site = $3 WHERE zone_id = $1 RETURNING name`, [z.id, bucket, from.name])).rows;
    for (const t of ["install_doors", "project_assets"]) await db.query(`UPDATE ${t} SET zone_id = $2 WHERE zone_id = $1`, [z.id, bucket]);
    await dropEmptyZone(db, z.id);
    for (const d of devs) out.noSite.push(`${z.project_name} · ${d.name} (was ${from.name})`);
  }
  const projects = (await db.query(`UPDATE projects SET site_id = $2 WHERE site_id = $1 RETURNING name`, [from.id, to?.id ?? null])).rows;
  if (!to) for (const p of projects) out.noSite.push(`Project ${p.name} (was ${from.name})`);
  const kept = (await db.query(`UPDATE project_constraints SET site_id = $2 WHERE site_id = $1 RETURNING title`, [from.id, to?.id ?? null])).rows;
  if (!to) for (const k of kept) out.noSite.push(`Request "${k.title}" (was ${from.name})`);
  const inv = (await db.query(`UPDATE inventory_items SET location_site_id = $2 WHERE location_site_id = $1 RETURNING id`, [from.id, to?.id ?? null])).rows;
  if (!to && inv.length) out.noSite.push(`${inv.length} inventory item${inv.length === 1 ? "" : "s"} with the client (was ${from.name})`);
}

// Makes one linked client's sites match CAMS's. Returns what changed (null: not linked, demo, or
// CAMS unreachable — nothing is changed then).
export async function reconcileClientSites(clientId: string): Promise<ClientSiteResult | null> {
  if (!isCamsConfigured()) return null;
  const c = (await pool.query(`SELECT id, name, code, cams_client_id, is_demo FROM clients WHERE id::text = $1`, [clientId])).rows[0];
  if (!c || !c.cams_client_id || c.is_demo) return null;
  const zones = await cams<CamsZone[]>("GET", `/zone-links?client_id=${c.cams_client_id}`);
  if (!Array.isArray(zones)) return null;
  const out: ClientSiteResult = { client: c.code ? `${c.code} · ${c.name}` : c.name, matched: [], renamed: [], created: [], merged: [], retired: [], devicesMoved: 0, noSite: [] };
  const linkInCams: { zoneId: number; siteId: string }[] = [];
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const sites = (await db.query(`SELECT id, name, cams_zone_id, archived FROM client_sites WHERE client_id = $1 ORDER BY created_at`, [c.id])).rows;
    // Sites still on their way to CAMS aren't judged yet.
    const pending = new Set((await db.query(`SELECT ref FROM cams_outbox WHERE kind = 'site' AND status = 'pending'`)).rows.map((r) => r.ref));
    const used = new Set<string>();
    const zoneSites = new Map<string, { id: string; name: string }>();
    for (const z of zones) {
      const name = siteNameCase(z.name);
      let s = sites.find((x) => x.cams_zone_id === z.id) || sites.find((x) => x.id === z.eest_site_id && !x.cams_zone_id && !used.has(x.id))
        || sites.find((x) => !x.cams_zone_id && !used.has(x.id) && squash(x.name) === squash(z.name));
      if (!s) {
        s = (await db.query(`INSERT INTO client_sites (client_id, name, cams_zone_id) VALUES ($1, $2, $3) RETURNING id, name, cams_zone_id, archived`, [c.id, name, z.id])).rows[0];
        out.created.push(name);
      } else {
        // Another site already has CAMS's name (in another case): it's merged into this one first.
        const clash = sites.find((x) => x.id !== s!.id && !used.has(x.id) && !pending.has(x.id) && x.name.trim().toLowerCase() === name.toLowerCase());
        if (clash) {
          await moveSiteRefs(db, clash, { id: s.id, name }, c.cams_client_id, zoneSites, out);
          await db.query(`DELETE FROM client_sites WHERE id = $1`, [clash.id]);
          used.add(clash.id);
          out.merged.push(`${clash.name} → ${name}`);
        }
        if (s.name !== name) {
          await db.query(`UPDATE install_zones SET name = $2 WHERE site_id = $1`, [s.id, name]);
          out.renamed.push(`${s.name} → ${name}`);
        } else out.matched.push(name);
        await db.query(`UPDATE client_sites SET name = $2, cams_zone_id = $3, archived = FALSE, updated_at = NOW() WHERE id = $1`, [s.id, name, z.id]);
      }
      used.add(s.id);
      zoneSites.set(squash(z.name), { id: s.id, name });
      if (z.eest_site_id !== s.id) linkInCams.push({ zoneId: z.id, siteId: s.id });
    }
    // Sites CAMS doesn't have: merged by name, or retired.
    for (const s of sites) {
      if (used.has(s.id) || pending.has(s.id)) continue;
      if (s.cams_zone_id) await db.query(`UPDATE client_sites SET cams_zone_id = NULL WHERE id = $1`, [s.id]);
      const into = zoneSites.get(squash(s.name)) || null;
      await moveSiteRefs(db, s, into, c.cams_client_id, zoneSites, out);
      await db.query(`DELETE FROM client_sites WHERE id = $1`, [s.id]);
      if (into) out.merged.push(`${s.name} → ${into.name}`); else out.retired.push(s.name);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
  // CAMS learns which Operations Center site each of its sites is (after the commit).
  for (const l of linkInCams) await cams("PUT", `/zones/${l.zoneId}`, { eest_site_id: l.siteId }, "Operations Center (INT-24)").catch((err) => console.error("[int24] Linking a CAMS site failed:", err));
  return out;
}

// FEAT-022: retiring a site removes it. Everything pointing at it (install zones and their devices,
// projects, constraints, inventory "With client" locations) first moves to the client's active
// site of the same name, otherwise to "No site" (listed in out.noSite); then the site is deleted.
export async function removeSite(db: Db, siteId: string, out: ClientSiteResult): Promise<{ name: string; into: string | null } | null> {
  const s = (await db.query(`SELECT s.id, s.name, s.client_id, c.cams_client_id FROM client_sites s JOIN clients c ON c.id = s.client_id WHERE s.id::text = $1 FOR UPDATE OF s`, [siteId])).rows[0];
  if (!s) return null;
  const into = (await db.query(
    `SELECT id, name FROM client_sites WHERE client_id = $1 AND id <> $2 AND NOT archived AND lower(trim(name)) = lower(trim($3)) ORDER BY created_at LIMIT 1`, [s.client_id, s.id, s.name])).rows[0] || null;
  await moveSiteRefs(db, s, into, s.cams_client_id ?? 0, new Map(), out);
  await db.query(`DELETE FROM client_sites WHERE id = $1`, [s.id]);
  return { name: s.name, into: into?.name ?? null };
}

// FEAT-022, once at start-up: every archived site is removed (after the same move). The report,
// sites removed and anything moved per client, is kept in app_settings and on the audit log.
const REMOVE_ARCHIVED_KEY = "feat022_remove_archived_sites";
export async function removeArchivedSitesOnce(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [REMOVE_ARCHIVED_KEY])).rows.length) return;
  const db = await pool.connect();
  const report: { client: string; removed: string[]; mergedInto: string[]; devicesMoved: number; noSite: string[] }[] = [];
  try {
    await db.query("BEGIN");
    const sites = (await db.query(
      `SELECT s.id, COALESCE(NULLIF(c.code, '') || ' · ', '') || c.name AS client FROM client_sites s JOIN clients c ON c.id = s.client_id WHERE s.archived ORDER BY lower(c.name), lower(s.name)`)).rows;
    for (const s of sites) {
      let r = report.find((x) => x.client === s.client);
      if (!r) { r = { client: s.client, removed: [], mergedInto: [], devicesMoved: 0, noSite: [] }; report.push(r); }
      const out: ClientSiteResult = { client: s.client, matched: [], renamed: [], created: [], merged: [], retired: [], devicesMoved: 0, noSite: [] };
      const done = await removeSite(db, s.id, out);
      if (!done) continue;
      r.removed.push(done.name);
      if (done.into) r.mergedInto.push(`${done.name} → ${done.into}`);
      r.devicesMoved += out.devicesMoved;
      r.noSite.push(...out.noSite);
    }
    await db.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'FEAT-022', NOW())`, [REMOVE_ARCHIVED_KEY, JSON.stringify({ at: new Date().toISOString(), clients: report })]);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
  for (const r of report) {
    const line = `${r.client}: ${r.removed.length} archived site${r.removed.length === 1 ? "" : "s"} removed (${r.removed.join(", ")})${r.mergedInto.length ? `; moved to ${r.mergedInto.join(", ")}` : ""}${r.devicesMoved ? `; ${r.devicesMoved} device${r.devicesMoved === 1 ? "" : "s"} moved` : ""}${r.noSite.length ? `; left with no site: ${r.noSite.join("; ")}` : "; nothing pointed at them"}.`;
    await logCamsLink("FEAT-022 sites", line);
    console.log(`[feat022] ${line}`);
  }
}

export function describeSiteResult(r: ClientSiteResult): string {
  const part = (label: string, list: string[]) => (list.length ? `${label}: ${list.join("; ")}.` : "");
  return [
    `${r.client}: ${r.matched.length} matched, ${r.renamed.length} renamed, ${r.created.length} created, ${r.merged.length} merged, ${r.retired.length} retired; ${r.devicesMoved} device${r.devicesMoved === 1 ? "" : "s"} moved, ${r.noSite.length} item${r.noSite.length === 1 ? "" : "s"} left with no site.`,
    part("Renamed", r.renamed), part("Created", r.created), part("Merged", r.merged), part("Retired", r.retired), part("No site", r.noSite),
  ].filter(Boolean).join(" ");
}
const changed = (r: ClientSiteResult) => !!(r.renamed.length || r.created.length || r.merged.length || r.retired.length || r.noSite.length);

// One-time, at start-up: every linked client. The report is kept in app_settings and on the audit
// log ("INT-24 sites"). A client CAMS can't be asked about is retried at the next start-up.
export async function useCamsSitesForLinkedClients(): Promise<void> {
  if (!isCamsConfigured()) return;
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  const clients = (await pool.query(`SELECT id, name FROM clients WHERE cams_client_id IS NOT NULL AND NOT is_demo ORDER BY (upper(coalesce(code, '')) = 'KFTL') DESC, lower(name)`)).rows;
  const report: CamsSitesReport = { at: new Date().toISOString(), clients: [], skipped: [] };
  for (const cl of clients) {
    try {
      const r = await reconcileClientSites(cl.id);
      if (r) report.clients.push(r);
    } catch (err) {
      report.skipped.push(`${cl.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (report.skipped.length && !report.clients.length) { console.error(`[int24] CAMS sites not applied yet: ${report.skipped.join("; ")}`); return; }
  await pool.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'INT-24', NOW()) ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(report)]);
  for (const r of report.clients) {
    const line = describeSiteResult(r);
    await logCamsLink("INT-24 sites", line);
    console.log(`[int24] ${line}`);
  }
  if (report.skipped.length) await logCamsLink("INT-24 sites", `Not checked (CAMS didn't answer): ${report.skipped.join("; ")}.`);
}

// On each client sync, when a client's page is opened and every 15 minutes (INT-27): CAMS's list
// wins if they differ. Only changes are logged. Returns whether anything changed.
export async function keepClientSitesInStep(clientId: string): Promise<boolean> {
  try {
    const r = await reconcileClientSites(clientId);
    if (r && changed(r)) { await logCamsLink("INT-24 sites", describeSiteResult(r)); return true; }
  } catch (err) {
    console.error("[int24] Keeping client sites in step with CAMS failed:", err);
  }
  return false;
}

// INT-27: every 15 minutes, every linked client's sites are brought in step with CAMS (one client
// at a time; a run still going is not started again).
let siteSyncRunning = false;
export function startCamsSiteSync(): void {
  const run = async () => {
    if (siteSyncRunning || !isCamsConfigured()) return;
    siteSyncRunning = true;
    try {
      const clients = (await pool.query(`SELECT id FROM clients WHERE cams_client_id IS NOT NULL AND NOT is_demo ORDER BY lower(name)`)).rows;
      for (const c of clients) await keepClientSitesInStep(c.id);
    } catch (err) { console.error("[int27] Site sync with CAMS failed:", err); }
    finally { siteSyncRunning = false; }
  };
  setInterval(() => { void run(); }, 15 * 60 * 1000);
}

export async function camsSitesReport(): Promise<CamsSitesReport | null> {
  return (await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [KEY])).rows[0]?.value ?? null;
}

export async function noSiteDevices() {
  const devices = (await pool.query(
    `SELECT d.id, d.name, d.former_site, p.id AS project_id, p.name AS project_name, p.client_id
     FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
     WHERE z.site_id IS NULL AND NOT COALESCE(z.is_quick_support, FALSE) AND p.deleted_at IS NULL AND NOT COALESCE(p.is_demo, FALSE)
     ORDER BY lower(p.name), d.name`)).rows;
  const clientIds = [...new Set(devices.map((d) => d.client_id).filter(Boolean))];
  const sites = clientIds.length ? (await pool.query(`SELECT id, name, client_id FROM client_sites WHERE client_id = ANY($1::uuid[]) AND NOT archived ORDER BY lower(name)`, [clientIds])).rows : [];
  return {
    devices: devices.map((d) => ({ id: d.id, name: d.name, projectId: d.project_id, projectName: d.project_name, clientId: d.client_id || null, formerSite: d.former_site || null })),
    sites: Object.fromEntries(clientIds.map((id) => [id, sites.filter((s) => s.client_id === id).map((s) => ({ id: s.id, name: s.name }))])),
  };
}
