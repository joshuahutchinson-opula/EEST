import { Router, Request, Response } from "express";
import pool from "../db";
import { requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { assignCamsClient, closeInCams, importOpenCamsRequests } from "../lib/camsRequests";
import { CAMS_IMPORT_TYPES, CamsError, CamsImportType, cams, camsTypeFor, isCamsConfigured } from "../lib/cams";
import { NO_DOOR_REASON, NO_SITE_REASON, devicePayload, upsertInCams } from "../lib/camsDevices";
import { doorsByDevice } from "../lib/installDoors";
import { isDemoProject } from "../lib/demo";
import { camsSyncStatus, codeFromCamsName, logCamsLink, queueCams, retryCamsOutbox, sendClientNow } from "../lib/camsSync";
import { queueNameResync } from "../lib/int16Names";
import { camsSitesReport, noSiteDevices } from "../lib/camsSites";
import { siteMatchingReport } from "../lib/installSites";

// "Send to CAMS" on the Installation page: pushes a project's completed install devices into
// CAMS. Open to admins and techs (no pricing is involved); the per-project routes follow the
// usual Projects-pipeline rule for techs.
const router = Router();
router.param("projectId", requireProjectAccess());


function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof CamsError) return res.status(err.status).json({ error: err.message });
  console.error(`${what} error:`, err);
  res.status(500).json({ error: `Failed to ${what}` });
}

async function projectDevices(projectId: string) {
  const result = await pool.query(
    `SELECT d.id, d.name, d.type, d.status, d.notes, d.serial_number, d.mac_address, d.ip_address, d.firmware,
            d.warranty_expiry, d.completed_at, d.cams_sent_at, z.id AS zone_id, COALESCE(zs.name, z.name) AS zone_name,
            (zs.id IS NOT NULL OR z.name <> 'Unassigned' OR ps.id IS NOT NULL) AS has_site,
            pa.category AS asset_category, dv.category AS catalog_category, dv.manufacturer, dv.model, dv.resolution
     FROM install_devices d
     JOIN install_zones z ON z.id = d.zone_id
     JOIN projects p ON p.id = z.project_id
     LEFT JOIN client_sites zs ON zs.id = z.site_id
     LEFT JOIN client_sites ps ON ps.id = p.site_id
     LEFT JOIN project_assets pa ON pa.id = d.project_asset_id
     LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref
     WHERE z.project_id = $1
     ORDER BY z.sort_order, z.name, d.name`,
    [projectId]
  );
  // A door part with no door yet can't go (it fills in its door's record in CAMS).
  const doors = await doorsByDevice(result.rows.map((d) => d.id));
  return result.rows.map((d) => {
    const cams = camsTypeFor({ type: d.type, assetCategory: d.asset_category, catalogCategory: d.catalog_category, name: d.name, model: [d.manufacturer, d.model].filter(Boolean).join(" ") });
    // INT-12: a device goes to its site; one with no site (and no project site) can't go yet.
    if ("type" in cams && cams.type !== "software" && !d.has_site) return { ...d, cams: { skip: NO_SITE_REASON } };
    return { ...d, cams: "type" in cams && cams.type === "doors" && !doors.get(d.id)?.length ? { skip: NO_DOOR_REASON } : cams };
  });
}

// What Send to CAMS sends: completed devices CAMS tracks and that haven't been sent before.
const sendable = (devices: Awaited<ReturnType<typeof projectDevices>>, resendAll = false) =>
  devices.filter((d) => d.status === "complete" && (resendAll || !d.cams_sent_at) && "type" in d.cams);
export const readyForCams = async (projectId: string) => sendable(await projectDevices(projectId));

// A project's CAMS client: a per-project override, else its client's CAMS link (INT-1).
export async function projectCamsClient(projectId: string): Promise<number | null> {
  return (await pool.query(
    `SELECT COALESCE((SELECT cams_client_id FROM cams_project_clients WHERE project_id = p.id), c.cams_client_id) AS cams_client_id
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id::text = $1`, [projectId])).rows[0]?.cams_client_id ?? null;
}

// Zone names CAMS already knows for a client: its zones table plus names in use on its assets.
async function camsZoneNames(clientId: number): Promise<string[]> {
  const [zones, discovered] = await Promise.all([
    cams<{ id: number; name: string }[]>("GET", `/zones?client_id=${clientId}`),
    cams<string[]>("GET", `/zones/discover?client_id=${clientId}`),
  ]);
  return [...new Set([...zones.map((z) => z.name), ...discovered])].sort((a, b) => a.localeCompare(b));
}

const clientIdParam = (v: unknown): number | null => (/^\d+$/.test(String(v ?? "")) && Number(v) > 0 ? Number(v) : null);

// GET /api/cams/status — whether the server has CAMS credentials (the button is hidden otherwise).
router.get("/status", (_req: Request, res: Response) => {
  res.json({ configured: isCamsConfigured() });
});

// GET /api/cams/clients
router.get("/clients", async (_req: Request, res: Response) => {
  try {
    // INT-9: a CAMS client's name is its code; fullName is the client's full name (shown "CODE · Full name").
    const clients = await cams<{ id: number; name: string; full_name?: string | null }[]>("GET", "/clients");
    res.json(clients.map((c) => ({ id: c.id, name: c.name, fullName: c.full_name && c.full_name !== c.name ? c.full_name : null })).sort((a, b) => a.name.localeCompare(b.name)));
  } catch (err) { sendError(res, err, "load CAMS clients"); }
});

// GET /api/cams/zones?clientId=
router.get("/zones", async (req: Request, res: Response) => {
  const clientId = clientIdParam(req.query.clientId);
  if (!clientId) return res.status(400).json({ error: "clientId is required" });
  try { res.json(await camsZoneNames(clientId)); } catch (err) { sendError(res, err, "load CAMS sites"); }
});

// GET /api/cams/projects/:projectId/plan?clientId= — the project's install devices by site, with the
// CAMS table each would go to (or why it's skipped), and the CAMS client. INT-12: no site mapping;
// each device goes to its site.
router.get("/projects/:projectId/plan", async (req: Request, res: Response) => {
  try {
    const clientId = clientIdParam(req.query.clientId) ?? (await projectCamsClient(req.params.projectId));
    const devices = await projectDevices(req.params.projectId);
    const zones = new Map<string, { id: string; name: string; devices: unknown[] }>();
    for (const d of devices) {
      if (!zones.has(d.zone_id)) zones.set(d.zone_id, { id: d.zone_id, name: d.zone_name, devices: [] });
      zones.get(d.zone_id)!.devices.push({
        id: d.id, name: d.name, status: d.status, sentAt: d.cams_sent_at,
        camsType: "type" in d.cams ? d.cams.type : null, skipReason: "skip" in d.cams ? d.cams.skip : null,
      });
    }
    res.json({ camsClientId: clientId, zones: [...zones.values()] });
  } catch (err) { sendError(res, err, "load the CAMS send plan"); }
});

// POST /api/cams/projects/:projectId/send { clientId, resendAll } — INT-12: each device goes to its site.
router.post("/projects/:projectId/send", async (req: Request, res: Response) => {
  const { projectId } = req.params;
  const clientId = clientIdParam(req.body?.clientId);
  if (!clientId) return res.status(400).json({ error: "Pick a CAMS client" });
  const resendAll = req.body?.resendAll === true;

  try {
    if (await isDemoProject(projectId)) return res.status(400).json({ error: "This is a demo project. Demo data is never sent to CAMS." });
    const devices = await projectDevices(projectId);
    // Only completed devices, and by default only those not sent before. CAMS matches each on its
    // EEST id (INT-2), so sending again updates the asset there instead of adding it twice.
    const toSend = sendable(devices, resendAll);
    if (toSend.length === 0) return res.status(400).json({ error: "Nothing to send: no completed devices that CAMS tracks and that haven't been sent" });

    const clients = await cams<{ id: number; name: string }[]>("GET", "/clients");
    const client = clients.find((c) => Number(c.id) === clientId);
    if (!client) return res.status(400).json({ error: "That CAMS client no longer exists" });

    const actor = sessionUserName(req);
    const payloads: any[] = [];
    for (const d of toSend) {
      const built = await devicePayload(d.id, actor, { clientId });
      if ("payload" in built) payloads.push(built.payload);
    }
    const results = payloads.length ? await upsertInCams(payloads, actor) : [];
    const imported: Partial<Record<CamsImportType, number>> = {};
    const errors: { type: CamsImportType; error: string }[] = [];
    let created = 0, updated = 0;
    for (const r of results) {
      const type = (r.type || payloads.find((p) => p.eest_device_id === r.eest_device_id)?.type) as CamsImportType;
      if (r.error) { errors.push({ type, error: r.error }); continue; }
      imported[type] = (imported[type] || 0) + 1;
      if (r.created) created++; else updated++;
    }
    const newZones: string[] = [];

    // The project's CAMS client comes from its client's link (INT-1); a different pick is kept as
    // this project's override.
    const linkedCams = (await pool.query(`SELECT c.cams_client_id FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.id = $1`, [projectId])).rows[0]?.cams_client_id ?? null;
    if (linkedCams === clientId) await pool.query(`DELETE FROM cams_project_clients WHERE project_id = $1`, [projectId]);
    else await pool.query(
      `INSERT INTO cams_project_clients (project_id, cams_client_id, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (project_id) DO UPDATE SET cams_client_id = EXCLUDED.cams_client_id, updated_at = NOW()`,
      [projectId, clientId]
    );
    const total = Object.values(imported).reduce((s, n) => s + (n || 0), 0);
    const parts = CAMS_IMPORT_TYPES.filter((t) => imported[t] !== undefined).map((t) => `${imported[t]} ${t}`);
    await pool.query(
      `INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Sent to CAMS', $2, $3, $4)`,
      [projectId, `Sent ${total} device${total === 1 ? "" : "s"} to CAMS client ${client.name}${resendAll ? " (resend all)" : ""}: ${parts.join(", ")} (${created} new, ${updated} updated)${errors.length ? `. Errors: ${errors.map((e) => `${e.type}: ${e.error}`).join("; ")}` : ""}`, sessionUserName(req), (req as any).user?.email || null]
    );
    res.json({ imported, total, created, updated, errors, createdZones: newZones });
  } catch (err) { sendError(res, err, "send to CAMS"); }
});

// --- One client list (INT-0, INT-1), admin only -------------------------------------------------

const normName = (s: string) => s.trim().toLowerCase();

// GET /api/cams/client-links — every CAMS client with the EEST client it's linked to, or a
// suggested match (same name, or the client of projects already sent to that CAMS client) for an
// admin to confirm. Nothing links without that confirmation. Also EEST clients with no CAMS link.
router.get("/client-links", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const camsClients = await cams<{ id: number; name: string; full_name?: string | null; eest_client_id: string | null }[]>("GET", "/clients");
    const eest = (await pool.query(`SELECT id, name, code, cams_client_id, archived FROM clients WHERE NOT is_demo ORDER BY lower(name)`)).rows;
    const picks = (await pool.query(
      `SELECT cpc.cams_client_id, p.client_id, COUNT(*)::int AS n FROM cams_project_clients cpc JOIN projects p ON p.id = cpc.project_id
       WHERE p.client_id IS NOT NULL GROUP BY cpc.cams_client_id, p.client_id`
    )).rows;
    const unlinked = eest.filter((c) => c.cams_client_id == null);
    const rows = camsClients.map((cc) => {
      const linked = eest.find((c) => c.cams_client_id === cc.id) || null;
      let suggestion: { id: string; name: string; code: string | null; reason: string } | null = null;
      if (!linked) {
        // INT-9: CAMS names clients by their code.
        const byName = unlinked.find((c) => normName(c.name) === normName(cc.name) || (c.code && normName(c.code) === normName(cc.name)));
        const byProjects = picks.filter((p) => p.cams_client_id === cc.id);
        const fromProjects = byProjects.length === 1 ? unlinked.find((c) => c.id === byProjects[0].client_id) : undefined;
        if (byName) suggestion = { id: byName.id, name: byName.name, code: byName.code || null, reason: byName.code && normName(byName.code) === normName(cc.name) ? "Same code" : "Same name" };
        else if (fromProjects) suggestion = { id: fromProjects.id, name: fromProjects.name, code: fromProjects.code || null, reason: `${byProjects[0].n} project${byProjects[0].n === 1 ? "" : "s"} already sent to it` };
      }
      return {
        camsId: cc.id, camsName: cc.name, camsFullName: cc.full_name && cc.full_name !== cc.name ? cc.full_name : null,
        linked: linked ? { id: linked.id, name: linked.name, code: linked.code || null } : null,
        // CAMS points at a different EEST client than EEST does (or at one EEST doesn't link back).
        mismatch: (cc.eest_client_id || null) !== (linked?.id ?? null),
        suggestion,
      };
    });
    // INT-9: linked clients with no code keep their CAMS name until an admin adds one.
    const needsCode = eest.filter((c) => c.cams_client_id != null && !String(c.code ?? "").trim()).map((c) => ({ id: c.id, name: c.name, camsName: camsClients.find((cc) => cc.id === c.cams_client_id)?.name ?? null }));
    // INT-16: clients whose name is still their code (made from a CAMS client) need their full name.
    const needsFullName = eest.filter((c) => !c.archived && String(c.code ?? "").trim() && normName(c.name) === normName(c.code)).map((c) => ({ id: c.id, name: c.name, code: c.code }));
    res.json({ camsClients: rows, unlinkedClients: unlinked.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, code: c.code || null })), needsCode, needsFullName });
  } catch (err) { sendError(res, err, "load the CAMS client links"); }
});

// POST /api/cams/client-links { camsClientId, clientId } — an admin's match: links the two (both
// apps store the other's id), links the client's sites to CAMS zones of the same name, and files
// any waiting CAMS requests. clientId null unlinks; "new" creates the EEST client from CAMS's.
router.post("/client-links", requireAdmin, async (req: Request, res: Response) => {
  const camsClientId = clientIdParam(req.body?.camsClientId);
  const raw = req.body?.clientId;
  if (!camsClientId || !(raw === null || typeof raw === "string")) return res.status(400).json({ error: "camsClientId and clientId are required" });
  const who = sessionUserName(req);
  try {
    const camsClient = (await cams<{ id: number; name: string; eest_client_id: string | null }[]>("GET", "/clients")).find((c) => c.id === camsClientId);
    if (!camsClient) return res.status(404).json({ error: "That CAMS client no longer exists" });
    const before = (await pool.query(`SELECT id, name FROM clients WHERE cams_client_id = $1`, [camsClientId])).rows[0];
    if (raw === null) {
      await pool.query(`UPDATE client_sites SET cams_zone_id = NULL WHERE client_id = (SELECT id FROM clients WHERE cams_client_id = $1)`, [camsClientId]);
      await pool.query(`UPDATE clients SET cams_client_id = NULL WHERE cams_client_id = $1`, [camsClientId]);
      await cams("PUT", `/clients/${camsClientId}`, { eest_client_id: null }, who);
      await logCamsLink("CAMS link", `${before ? before.name : "No client"} unlinked from CAMS client ${camsClient.name}.`, who);
      return res.json({ linked: null, sitesLinked: 0, filed: 0 });
    }
    let client = raw === "new"
      ? null
      : (await pool.query(`SELECT id, name, code, cams_client_id FROM clients WHERE id::text = $1 AND NOT is_demo`, [raw])).rows[0];
    if (raw !== "new" && !client) return res.status(404).json({ error: "Client not found" });
    // INT-9: CAMS shows a linked client by its code, so it needs one first.
    if (client && !String(client.code ?? "").trim()) return res.status(400).json({ error: `Add a code to ${client.name} first: CAMS shows clients by their code`, needsCode: true });
    if (raw === "new") {
      if ((await pool.query(`SELECT 1 FROM clients WHERE lower(trim(name)) = lower(trim($1)) OR lower(trim(code)) = lower(trim($1))`, [camsClient.name])).rows.length) return res.status(409).json({ error: `A client called ${camsClient.name} already exists. Pick it instead.` });
      // Its CAMS name becomes its code and its name until an admin adds the full name.
      const code = codeFromCamsName(camsClient.name);
      if (!code) return res.status(400).json({ error: `${camsClient.name} can't be used as a code (up to 10 letters or digits). Add the client in Operations Center with its code, then match it here.` });
      client = (await pool.query(`INSERT INTO clients (name, code, full_name_needed) VALUES ($1, $2, TRUE) RETURNING id, name, code, cams_client_id`, [camsClient.name, code])).rows[0];
    }
    // The client's previous CAMS client (if any) is unlinked on CAMS's side.
    if (client.cams_client_id && client.cams_client_id !== camsClientId) await cams("PUT", `/clients/${client.cams_client_id}`, { eest_client_id: null }, who).catch(() => {});
    await cams("PUT", `/clients/${camsClientId}`, { eest_client_id: client.id }, who);
    const filed = await assignCamsClient(camsClientId, client.id);
    // Sites and zones with the same name are linked; the rest stay as they are.
    const zones = await cams<{ id: number; name: string; eest_site_id: string | null }[]>("GET", `/zone-links?client_id=${camsClientId}`);
    const sites = (await pool.query(`SELECT id, name, cams_zone_id FROM client_sites WHERE client_id = $1 AND NOT archived`, [client.id])).rows;
    let sitesLinked = 0;
    for (const site of sites) {
      if (site.cams_zone_id) continue;
      const zone = zones.find((z) => normName(z.name) === normName(site.name) && !z.eest_site_id);
      if (!zone) continue;
      await pool.query(`UPDATE client_sites SET cams_zone_id = NULL WHERE cams_zone_id = $1`, [zone.id]);
      await pool.query(`UPDATE client_sites SET cams_zone_id = $1 WHERE id = $2`, [zone.id, site.id]);
      await cams("PUT", `/zones/${zone.id}`, { eest_site_id: site.id }, who);
      zone.eest_site_id = site.id;
      sitesLinked++;
    }
    // EEST-045: devices waiting for the link go with Send to CAMS, not on their own.
    // INT-9: CAMS then shows it by its code, with its full name for staff.
    queueCams("client", client.id, who);
    await logCamsLink("CAMS link", `${client.name}${raw === "new" ? " (created from CAMS)" : ""} linked to CAMS client ${camsClient.name}${sitesLinked ? `; ${sitesLinked} site${sitesLinked === 1 ? "" : "s"} linked to CAMS sites` : ""}.`, who);
    res.json({ linked: { id: client.id, name: client.name }, sitesLinked, filed });
  } catch (err) { sendError(res, err, "link the CAMS client"); }
});

// POST /api/cams/client-links/create { clientId } — creates an unlinked EEST client in CAMS, linked.
router.post("/client-links/create", requireAdmin, async (req: Request, res: Response) => {
  const clientId = typeof req.body?.clientId === "string" ? req.body.clientId : "";
  if (!clientId) return res.status(400).json({ error: "clientId is required" });
  try {
    await sendClientNow(clientId, sessionUserName(req));
    const row = (await pool.query(`SELECT cams_client_id FROM clients WHERE id::text = $1`, [clientId])).rows[0];
    res.json({ camsClientId: row?.cams_client_id ?? null });
  } catch (err) { sendError(res, err, "create the client in CAMS"); }
});

// GET /api/cams/sync-status — the CAMS link's last successful sync, what's waiting and what
// failed (with the error). POST /api/cams/sync-retry sends everything waiting or failed now.
// POST /api/cams/resync-names — INT-16: sends every linked client's code and full name to CAMS again.
router.post("/resync-names", requireAdmin, async (req: Request, res: Response) => {
  try {
    const queued = await queueNameResync(sessionUserName(req));
    await logCamsLink("CAMS link", `Names resynced to CAMS for ${queued} linked client${queued === 1 ? "" : "s"}.`, sessionUserName(req));
    res.json({ queued });
  } catch (err) { sendError(res, err, "resync the names to CAMS"); }
});

// GET /api/cams/site-matching — INT-24, admins (Clients › CAMS › Site matching): what INT-12 and
// INT-24 did to sites, per client, the devices still needing a site, and the "INT-12 sites" /
// "INT-24 sites" audit entries (not tied to a project, so no project audit view shows them).
router.get("/site-matching", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const [int12, int24, noSite, audit] = await Promise.all([
      siteMatchingReport(), camsSitesReport(), noSiteDevices(),
      pool.query(`SELECT event, details, user_name, created_at FROM audit_logs WHERE project_id IS NULL AND event IN ('INT-12 sites', 'INT-24 sites') ORDER BY created_at DESC LIMIT 50`),
    ]);
    res.json({ int12, int24, noSite: noSite.devices, audit: audit.rows.map((r) => ({ event: r.event, details: r.details, by: r.user_name, at: r.created_at })) });
  } catch (err) { sendError(res, err, "load the site matching"); }
});

router.get("/sync-status", requireAdmin, async (_req: Request, res: Response) => {
  try { res.json(await camsSyncStatus()); } catch (err) { sendError(res, err, "load the CAMS sync status"); }
});
router.post("/sync-retry", requireAdmin, async (req: Request, res: Response) => {
  try {
    const retried = await retryCamsOutbox();
    await logCamsLink("CAMS link", `Retried ${retried} waiting CAMS sync item${retried === 1 ? "" : "s"}.`, sessionUserName(req));
    res.json({ retried });
  } catch (err) { sendError(res, err, "retry the CAMS sync"); }
});

// --- Service requests (F26), admin only --------------------------------------------------------

// GET /api/cams/service-requests/unmatched — requests whose CAMS client isn't linked to a client.
router.get("/service-requests/unmatched", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = (await pool.query(`SELECT cams_request_id, cams_client_id, cams_client_name, payload, received_at FROM cams_unmatched_requests ORDER BY received_at DESC`)).rows;
    res.json(rows.map((r) => ({
      requestId: r.cams_request_id, camsClientId: r.cams_client_id, camsClientName: r.cams_client_name || "",
      srCode: r.payload?.sr_id || null, subject: r.payload?.subject || "", status: r.payload?.status || null, receivedAt: r.received_at,
    })));
  } catch (err) { sendError(res, err, "load unmatched CAMS requests"); }
});

// POST /api/cams/service-requests/assign { camsClientId, clientId } — links the CAMS client to an
// EEST client (its future requests go there too) and files its waiting requests.
router.post("/service-requests/assign", requireAdmin, async (req: Request, res: Response) => {
  const camsClientId = clientIdParam(req.body?.camsClientId);
  const clientId = typeof req.body?.clientId === "string" ? req.body.clientId : "";
  if (!camsClientId || !clientId) return res.status(400).json({ error: "camsClientId and clientId are required" });
  try {
    const client = (await pool.query(`SELECT id, name FROM clients WHERE id::text = $1 AND NOT is_demo`, [clientId])).rows[0];
    if (!client) return res.status(404).json({ error: "Client not found" });
    const filed = await assignCamsClient(camsClientId, client.id);
    res.json({ filed });
  } catch (err) { sendError(res, err, "assign the CAMS client"); }
});

// POST /api/cams/service-requests/import — "Import open CAMS requests": pulls every open request once.
router.post("/service-requests/import", requireAdmin, async (_req: Request, res: Response) => {
  try { res.json(await importOpenCamsRequests()); } catch (err) { sendError(res, err, "import CAMS requests"); }
});

// POST /api/cams/service-requests/retry/:taskId — try closing a task's CAMS request again now.
router.post("/service-requests/retry/:taskId", requireAdmin, async (req: Request, res: Response) => {
  try {
    await closeInCams(req.params.taskId);
    const row = (await pool.query(`SELECT cams_sync_status, cams_sync_error FROM tasks WHERE id::text = $1`, [req.params.taskId])).rows[0];
    if (!row) return res.status(404).json({ error: "Task not found" });
    res.json({ syncStatus: row.cams_sync_status, syncError: row.cams_sync_error });
  } catch (err) { sendError(res, err, "retry the CAMS close"); }
});

export default router;
