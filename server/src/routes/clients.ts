import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin, sessionUserName } from "../lib/roles";
import { loadProjectWorkbook } from "../lib/workbookData";
import { TECH_HIDDEN_AUDIT_EVENTS, TECH_HIDDEN_AUDIT_FIELDS } from "./audit";
import { demoClause } from "../lib/demo";
import { queueCams } from "../lib/camsSync";
import { siteNameCase } from "../lib/siteName";
import { cams, isCamsConfigured } from "../lib/cams";
import { camsPublicUrl } from "../lib/camsPublicUrl";
import { mapSla, parseSla, SlaError, slaRunning, type SlaInput } from "../lib/sla";
import { keepSlaItemsInStep } from "../lib/slaItems";
import { linkLeads, listLeads } from "../lib/leads";
import { keepClientSitesInStep, removeSite, type ClientSiteResult } from "../lib/camsSites";
import { clientLogoOriginals, hasLogos, LOGO_ORIGINAL_FLAGS, LogoError, mapLogos, saveClientLogos } from "../lib/clientLogos";

// Client records: name and short code, contacts, sites, with the client's projects, summary numbers
// and recent activity. Tech sees only clients they have a project with (Projects pipeline), never
// contacts, dollar values or Sales-pipeline projects.
const router = Router();

interface Contact { name: string; title?: string; email?: string; phone?: string; approver?: boolean }

function cleanContacts(v: unknown): Contact[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return [];
  return v
    .filter((c) => c && typeof c.name === "string" && c.name.trim())
    .map((c) => ({ name: String(c.name).trim().slice(0, 120), title: String(c.title || "").slice(0, 120), email: String(c.email || "").slice(0, 200), phone: String(c.phone || "").slice(0, 60), ...(c.approver === true ? { approver: true } : {}) }));
}
// A client code: letters and digits, upper-cased, up to 10. "" or null clears it.
function cleanCode(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  const code = String(v ?? "").trim().toUpperCase();
  if (!code) return null;
  if (!/^[A-Z0-9]{1,10}$/.test(code)) throw new BadRequest("The code must be up to 10 letters or digits");
  return code;
}
const text = (v: unknown, max: number) => (v === undefined ? undefined : String(v ?? "").trim().slice(0, max));

class BadRequest extends Error {}
const conflict = (err: any) => {
  if (err?.code !== "23505") return null;
  const c = String(err.constraint || "");
  return c.includes("code") ? "Another client already has that code" : c.includes("client_sites") ? "This client already has a site with that name" : "A client with that name already exists";
};

// "Open" sales deals: in the Sales pipeline, neither won nor lost.
const OPEN_DEAL = `p.pipeline_type = 'sales' AND COALESCE(p.stage, '') NOT IN ('win', 'lose')`;
// Active projects: Projects pipeline, not Complete, not a Support or Client SLA item (same rule as
// the dashboard, contractor work and portal admin).
const ACTIVE_PROJECT = `p.pipeline_type = 'project' AND COALESCE(p.project_stage, 'planning') NOT IN ('complete', 'support') AND NOT COALESCE(p.is_sla_item, FALSE)`;
const LIVE = `p.deleted_at IS NULL`;
const techScope = (tech: boolean) => (tech ? "AND p.pipeline_type = 'project'" : "");

const mapSite = (s: any, tech: boolean) => ({
  id: s.id, clientId: s.client_id, name: s.name, address: s.address || "", notes: s.notes || "",
  contacts: tech ? [] : s.contacts || [], archived: s.archived === true,
  ...(tech ? {} : { camsZoneId: s.cams_zone_id ?? null }),
});

const mapClient = (row: any, tech: boolean, sites: any[] = []) => {
  const contacts: Contact[] = tech ? [] : row.contacts || [];
  return {
    id: row.id,
    name: row.name,
    code: row.code || undefined,
    archived: row.archived === true,
    isDemo: row.is_demo === true || undefined,
    // On a maintenance SLA that is running: CAMS Service Due books visits instead of making a lead
    // (INT-3); an SLA past its end date counts as none (EEST-015). The SLA's details for admins.
    maintenanceSla: slaRunning(row),
    ...(tech ? {} : { sla: mapSla(row) }),
    camsLinked: row.cams_client_id != null,
    // INT-9: created in CAMS with only its code as the name; an admin adds the full name.
    ...(tech ? {} : { fullNameNeeded: row.full_name_needed === true || undefined }),
    contacts,
    mainContact: contacts[0],
    sites: sites.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name, address: s.address || "" })),
    projectCount: row.project_count !== undefined ? Number(row.project_count) : 0,
    activeProjects: row.active_projects !== undefined ? Number(row.active_projects) : 0,
    openDeals: tech || row.open_deals === undefined ? 0 : Number(row.open_deals),
    openDealValue: tech || row.open_value === undefined ? undefined : Number(row.open_value),
    lastActivity: row.last_activity || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

// The per-client numbers the list shows. Tech counts only Projects-pipeline work.
function summarySql(tech: boolean) {
  const scope = techScope(tech);
  return `
    (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id AND ${LIVE} ${scope}) AS project_count,
    (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id AND ${LIVE} AND ${ACTIVE_PROJECT}) AS active_projects,
    (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id AND ${LIVE} AND ${OPEN_DEAL}) AS open_deals,
    (SELECT COALESCE(SUM(p.value), 0) FROM projects p WHERE p.client_id = c.id AND ${LIVE} AND ${OPEN_DEAL}) AS open_value,
    GREATEST(
      (SELECT MAX(p.updated_at) FROM projects p WHERE p.client_id = c.id AND ${LIVE} ${scope}),
      (SELECT MAX(t.updated_at) FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.client_id = c.id AND ${LIVE} ${scope}),
      (SELECT MAX(a.created_at) FROM audit_logs a JOIN projects p ON p.id = a.project_id WHERE p.client_id = c.id AND ${LIVE} ${scope})
    ) AS last_activity`;
}

async function sitesByClient(clientIds: string[]): Promise<Map<string, any[]>> {
  const map = new Map<string, any[]>();
  if (clientIds.length === 0) return map;
  const rows = (await pool.query(`SELECT * FROM client_sites WHERE client_id = ANY($1::uuid[]) ORDER BY lower(name)`, [clientIds])).rows;
  for (const s of rows) map.set(s.client_id, [...(map.get(s.client_id) || []), s]);
  return map;
}

// GET /api/clients?archived=1 — archived clients are left out unless archived=1.
router.get("/", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const withArchived = req.query.archived === "1" && !tech;
    const result = await pool.query(
      `SELECT c.*, ${summarySql(tech)} FROM clients c WHERE ${withArchived ? "TRUE" : "NOT c.archived"}${demoClause(req, "c.is_demo")} ORDER BY lower(c.name)`
    );
    // Tech only sees clients they have a project with.
    const rows = result.rows.filter((r) => !tech || Number(r.project_count) > 0);
    const sites = await sitesByClient(rows.map((r) => r.id));
    res.json(rows.map((r) => mapClient(r, tech, sites.get(r.id))));
  } catch (err) {
    console.error("GET /clients error:", err);
    res.status(500).json({ error: "Failed to fetch clients" });
  }
});

// A won deal's contract value: its newest quote's total plus approved change orders, or the deal's
// own value when it has neither (same rule as the Pipeline and Project Detail).
async function contractValueOf(p: { id: string; value: unknown; approved_co_total: unknown }): Promise<number> {
  const wb = await loadProjectWorkbook(p.id);
  const quote = wb?.quote && wb.categories.length > 0 && wb.totals.subtotal > 0 ? wb.totals.total : null;
  const co = Number(p.approved_co_total) || 0;
  if (quote == null && co === 0) return Number(p.value) || 0;
  return (quote ?? 0) + co;
}

// GET /api/clients/logos — INT-7: every client's logos, { [clientId]: logos }, for the Clients tab,
// pipeline cards and headers. Clients with none are left out.
router.get("/logos", async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `SELECT id, logo_full, logo_full_dark, logo_icon, logo_icon_dark, logo_display, logos_updated_at, ${LOGO_ORIGINAL_FLAGS} FROM clients c
       WHERE (logo_full IS NOT NULL OR logo_full_dark IS NOT NULL OR logo_icon IS NOT NULL OR logo_icon_dark IS NOT NULL)${demoClause(req, "c.is_demo")}`
    )).rows;
    res.json(Object.fromEntries(rows.map((r) => [r.id, mapLogos(r)]).filter(([, l]) => hasLogos(l as any))));
  } catch (err) {
    console.error("GET /clients/logos error:", err);
    res.status(500).json({ error: "Failed to fetch logos" });
  }
});

// GET /api/clients/:id/logos/originals — INT-15, admins only: the files as uploaded, kept beside
// logos whose background was removed, { full?, fullDark?, icon?, iconDark? }.
router.get("/:id/logos/originals", requireAdmin, async (req: Request, res: Response) => {
  try {
    const o = await clientLogoOriginals(req.params.id);
    if (!o) return res.status(404).json({ error: "Client not found" });
    res.json(o);
  } catch (err) {
    console.error("GET /clients/:id/logos/originals error:", err);
    res.status(500).json({ error: "Failed to fetch the original logos" });
  }
});

// PUT /api/clients/:id/logos { full?, fullDark?, icon?, iconDark?, display? } — INT-7, admins only.
// Files are PNG data URLs (null removes one). INT-15: originals { [file]: PNG } keeps the upload
// beside a file whose background was removed; any file sent without one drops its kept original.
// Goes to the linked CAMS client (without the originals).
router.put("/:id/logos", requireAdmin, async (req: Request, res: Response) => {
  try {
    const saved = await saveClientLogos(req.params.id, req.body);
    if (!saved) return res.status(404).json({ error: "Client not found" });
    queueCams("client", req.params.id, sessionUserName(req));
    res.json(saved);
  } catch (err) {
    if (err instanceof LogoError) return res.status(400).json({ error: err.message });
    console.error("PUT /clients/:id/logos error:", err);
    res.status(500).json({ error: "Failed to save the logos" });
  }
});

// A client's page (Clients tab): admins only (EEST-030). Techs see a project's client name and
// site on the project itself.
// GET /api/clients/leads — businesses on deals with no client record, with their deals and contacts.
router.get("/leads", requireAdmin, async (_req: Request, res: Response) => {
  try { res.json(await listLeads()); } catch (err) {
    console.error("GET /clients/leads error:", err);
    res.status(500).json({ error: "Failed to fetch leads" });
  }
});

// POST /api/clients/:id/link-leads { names } — those leads' deals and contacts attach to the client.
router.post("/:id/link-leads", requireAdmin, async (req: Request, res: Response) => {
  const names = Array.isArray(req.body?.names) ? req.body.names.filter((n: unknown) => typeof n === "string").slice(0, 200) : null;
  if (!names) return res.status(400).json({ error: "names must be a list" });
  try {
    const result = await linkLeads(req.params.id, names, { name: sessionUserName(req), email: (req as any).user?.email || null });
    if (!result) return res.status(404).json({ error: "Client not found" });
    res.json(result);
  } catch (err) {
    console.error("POST /clients/:id/link-leads error:", err);
    res.status(500).json({ error: "Failed to link leads" });
  }
});

// INT-26: GET /api/clients/:id/cams-devices — the devices CAMS has at each of the client's sites
// (linked by cams_zone_id), all types, read from CAMS on each load. Sites not linked to CAMS are
// left out. INT-27: total is every device CAMS has for the client; unsited are those at no site
// here, so the sites' counts plus unsited equal total. 502 when CAMS can't be reached, so no wrong
// number is shown.
type CamsSiteAsset = { type: string; id: number; name: string; model: string | null; serial: string | null; status?: string | null; zone_id: number | null };
const isOffline = (a: { status?: string | null }) => String(a.status || "").trim().toLowerCase() === "offline";
const camsDeviceOut = (a: CamsSiteAsset) => ({ id: `${a.type}:${a.id}`, name: a.name, type: CAMS_TYPE_LABEL[a.type] || a.type, model: a.model || undefined, serialNumber: a.serial || undefined });
const CAMS_TYPE_LABEL: Record<string, string> = { cameras: "Camera", doors: "Door", servers: "Server", switches: "Switch", storage: "Storage", intrusion: "Intrusion", stations: "Station", monitors: "Monitor", other_equipment: "Other equipment", software: "Software" };
router.get("/:id/cams-devices", requireAdmin, async (req: Request, res: Response) => {
  try {
    const client = (await pool.query(`SELECT id, cams_client_id FROM clients WHERE id::text = $1`, [req.params.id])).rows[0];
    if (!client) return res.status(404).json({ error: "Client not found" });
    if (!client.cams_client_id || !isCamsConfigured()) return res.json({ linked: false, camsUrl: camsPublicUrl(), sites: {}, unsited: [], total: null });
    const sites = (await pool.query(`SELECT id, cams_zone_id FROM client_sites WHERE client_id = $1 AND cams_zone_id IS NOT NULL`, [client.id])).rows;
    let assets: CamsSiteAsset[];
    try { assets = await cams("GET", `/site-assets?client_id=${encodeURIComponent(client.cams_client_id)}`); }
    catch { return res.status(502).json({ error: "Couldn't load from CAMS" }); }
    if (!Array.isArray(assets)) return res.status(502).json({ error: "Couldn't load from CAMS" });
    const zoneIds = new Set(sites.map((s) => s.cams_zone_id));
    res.json({
      linked: true,
      camsUrl: camsPublicUrl(),
      total: assets.length,
      // Devices CAMS shows as Offline (all types, all sites).
      offline: assets.filter(isOffline).length,
      sites: Object.fromEntries(sites.map((s) => [s.id, assets.filter((a) => a.zone_id === s.cams_zone_id).map(camsDeviceOut)])),
      unsited: assets.filter((a) => a.zone_id == null || !zoneIds.has(a.zone_id)).map(camsDeviceOut),
    });
  } catch (err) {
    console.error("GET /clients/:id/cams-devices error:", err);
    res.status(500).json({ error: "Couldn't load from CAMS" });
  }
});

// INT-27: POST /api/clients/:id/sync-sites — run when a client's page opens (the page doesn't wait
// for it): the client's sites are brought in step with CAMS. changed: reload the page's sites.
router.post("/:id/sync-sites", requireAdmin, async (req: Request, res: Response) => {
  try {
    const client = (await pool.query(`SELECT id FROM clients WHERE id::text = $1 AND cams_client_id IS NOT NULL`, [req.params.id])).rows[0];
    res.json({ changed: client ? await keepClientSitesInStep(client.id) : false });
  } catch (err) {
    console.error("POST /clients/:id/sync-sites error:", err);
    res.status(500).json({ error: "Couldn't sync sites with CAMS" });
  }
});

router.get("/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const scope = techScope(tech);
    const client = (await pool.query(`SELECT c.*, ${summarySql(tech)} FROM clients c WHERE c.id::text = $1`, [req.params.id])).rows[0];
    if (!client) return res.status(404).json({ error: "Client not found" });
    const projects = await pool.query(
      `SELECT p.id, p.name, p.value, p.stage, p.project_stage, p.pipeline_type, p.location, p.site_id, p.due_date, p.assignee_name, p.created_at, p.is_demo,
              (SELECT COALESCE(SUM(co.cost_impact), 0) FROM change_orders co WHERE co.project_id = p.id AND co.status = 'approved') AS approved_co_total
       FROM projects p WHERE p.client_id = $1 AND ${LIVE} ${scope} AND NOT COALESCE(p.is_sla_item, FALSE)
       ORDER BY p.created_at DESC`,
      [client.id]
    );
    if (tech && projects.rows.length === 0) return res.status(403).json({ error: "Forbidden for this role" });

    const [siteRows, installed, supportTasks, activity] = await Promise.all([
      pool.query(`SELECT * FROM client_sites WHERE client_id = $1 ORDER BY archived, lower(name)`, [client.id]),
      pool.query(
        `SELECT d.id, d.name, d.type, d.serial_number, p.id AS project_id, p.name AS project_name, p.site_id
         FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
         WHERE p.client_id = $1 AND ${LIVE} ${scope} AND d.status = 'complete'
         ORDER BY p.name, d.name`,
        [client.id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE p.client_id = $1 AND ${LIVE} AND p.pipeline_type = 'project' AND p.project_stage = 'support' AND t.status <> 'complete'`,
        [client.id]
      ),
      // The last 25 audit entries and task completions across the client's projects.
      pool.query(
        `SELECT * FROM (
           SELECT a.id::text, 'audit' AS kind, a.event AS title, a.details, a.user_name AS "user", a.created_at AS at, p.id AS project_id, p.name AS project_name
           FROM audit_logs a JOIN projects p ON p.id = a.project_id
           WHERE p.client_id = $1 AND ${LIVE} ${scope} ${tech ? "AND COALESCE(a.field_path, '') <> ALL($2::text[]) AND COALESCE(a.event, '') <> ALL($3::text[])" : ""}
           UNION ALL
           SELECT t.id::text, 'task', 'Task completed', t.title, t.assignee, t.completed_at, p.id, p.name
           FROM tasks t JOIN projects p ON p.id = t.project_id
           WHERE p.client_id = $1 AND ${LIVE} ${scope} AND t.status = 'complete' AND t.completed_at IS NOT NULL
         ) x ORDER BY at DESC LIMIT 25`,
        tech ? [client.id, [...TECH_HIDDEN_AUDIT_FIELDS], [...TECH_HIDDEN_AUDIT_EVENTS]] : [client.id]
      ),
    ]);

    const won = tech ? [] : projects.rows.filter((p) => p.stage === "win");
    const wonValue = tech ? undefined : (await Promise.all(won.map(contractValueOf))).reduce((s, v) => s + v, 0);
    const sites = siteRows.rows.map((s) => ({
      ...mapSite(s, tech),
      projectIds: projects.rows.filter((p) => p.site_id === s.id).map((p) => p.id),
      installed: installed.rows.filter((d) => d.site_id === s.id).map((d) => ({ id: d.id, name: d.name, type: d.type, serialNumber: d.serial_number || undefined, projectId: d.project_id, projectName: d.project_name })),
    }));

    res.json({
      ...mapClient(client, tech, siteRows.rows),
      siteRecords: sites,
      summary: {
        wonValue,
        openPipeline: tech ? undefined : Number(client.open_value),
        activeProjects: Number(client.active_projects),
        installedDevices: installed.rows.length,
        openSupportTasks: supportTasks.rows[0].n,
      },
      projects: projects.rows.map((p) => ({
        id: p.id, name: p.name, value: tech || p.value == null ? null : Number(p.value), stage: p.stage, projectStage: p.project_stage, pipelineType: p.pipeline_type,
        location: p.location || "", siteId: p.site_id || undefined, dueDate: p.due_date ? new Date(p.due_date).toISOString().slice(0, 10) : "", assigneeName: p.assignee_name || "", createdAt: p.created_at, isDemo: p.is_demo === true || undefined,
      })),
      activity: activity.rows.map((a) => ({ id: a.id, kind: a.kind, title: a.title, details: a.details || "", user: a.user || "", at: a.at, projectId: a.project_id, projectName: a.project_name })),
    });
  } catch (err) {
    console.error("GET /clients/:id error:", err);
    res.status(500).json({ error: "Failed to fetch client" });
  }
});

// An SLA's audit line.
const slaText = (s: SlaInput) => (s.has ? `maintenance SLA yes, from ${s.start}${s.end ? ` until ${s.end}` : ""}, ${s.visitsPerYear} visit${s.visitsPerYear === 1 ? "" : "s"} a year` : "maintenance SLA no");

// POST /api/clients { name, code?, contacts?, sla?: { has, start?, end?, visitsPerYear? }, site?: { name, address } }
// — the Add client form, which always answers the SLA question (EEST-015).
router.post("/", requireAdmin, async (req: Request, res: Response) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  if (!name) return res.status(400).json({ error: "name is required" });
  const db = await pool.connect();
  try {
    const code = cleanCode(req.body.code) ?? null;
    // INT-9: a new client is created in CAMS, where it's shown by its code.
    if (!code && isCamsConfigured()) throw new BadRequest("Enter the client's code: CAMS shows the client by its code");
    const sla = parseSla(req.body.sla);
    // EEST-041: a new client can be added with several sites ({ sites: [{ name, address }] }); the
    // older single { site } is still accepted. Blank rows are ignored and a repeated name is added once.
    const siteRows: unknown[] = Array.isArray(req.body.sites) ? req.body.sites.slice(0, 100) : req.body.site ? [req.body.site] : [];
    const seen = new Set<string>();
    const siteInputs: { name: string; address: string | null }[] = [];
    for (const row of siteRows) {
      const r = (row && typeof row === "object" ? row : {}) as { name?: unknown; address?: unknown };
      const siteName = siteNameCase(text(r.name, 200) || "");
      if (!siteName || seen.has(siteName.toLowerCase())) continue;
      seen.add(siteName.toLowerCase());
      siteInputs.push({ name: siteName, address: text(r.address, 500) || null });
    }
    await db.query("BEGIN");
    const result = await db.query(
      `INSERT INTO clients (name, code, contacts, maintenance_sla, sla_start, sla_end, sla_visits_per_year, sla_answered) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [name.slice(0, 200), code, JSON.stringify(cleanContacts(req.body.contacts) || []), sla?.has ?? false, sla?.start ?? null, sla?.end ?? null, sla?.visitsPerYear ?? 4, sla !== undefined]
    );
    if (sla) await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, 'Client updated', $1, $2)`, [`${result.rows[0].name}: ${slaText(sla)}`, sessionUserName(req)]);
    const sites: any[] = [];
    for (const site of siteInputs) {
      sites.push((await db.query(`INSERT INTO client_sites (client_id, name, address) VALUES ($1, $2, $3) RETURNING *`, [result.rows[0].id, site.name, site.address])).rows[0]);
    }
    await db.query("COMMIT");
    // A running SLA gets its Client SLA item.
    if (sla?.has) void keepSlaItemsInStep(result.rows[0].id).catch((e) => console.error("[sla] SLA item failed:", e));
    // A new client is created in CAMS too, linked (INT-1); each of its sites follows once the link exists.
    queueCams("client", result.rows[0].id, sessionUserName(req));
    for (const site of sites) queueCams("site", site.id, sessionUserName(req));
    res.status(201).json(mapClient(result.rows[0], false, sites));
  } catch (err: any) {
    await db.query("ROLLBACK").catch(() => {});
    if (err instanceof BadRequest || err instanceof SlaError) return res.status(400).json({ error: err.message });
    const msg = conflict(err);
    if (msg) return res.status(409).json({ error: msg });
    console.error("POST /clients error:", err);
    res.status(500).json({ error: "Failed to create client" });
  } finally {
    db.release();
  }
});

// PATCH /api/clients/:id { name?, code?, contacts?, archived?, sla? } — renaming also updates the client
// name shown on its projects. Archiving hides the client from the list and picker; its projects are
// unaffected.
router.patch("/:id", requireAdmin, async (req: Request, res: Response) => {
  const name = req.body.name === undefined ? undefined : String(req.body.name).trim();
  if (name !== undefined && !name) return res.status(400).json({ error: "name can't be empty" });
  const contacts = cleanContacts(req.body.contacts);
  const archived = typeof req.body.archived === "boolean" ? req.body.archived : null;
  const maintenanceSla = typeof req.body.maintenanceSla === "boolean" ? req.body.maintenanceSla : null;
  const db = await pool.connect();
  try {
    const code = cleanCode(req.body.code);
    const sla = parseSla(req.body.sla);
    // INT-9: a client linked to CAMS is shown there by its code, so it can't be cleared.
    if (code === null && (await db.query(`SELECT 1 FROM clients WHERE id::text = $1 AND cams_client_id IS NOT NULL`, [req.params.id])).rows.length) throw new BadRequest("This client is linked to CAMS, which shows it by its code: the code can't be empty");
    await db.query("BEGIN");
    const before = (await db.query(`SELECT name, code FROM clients WHERE id::text = $1`, [req.params.id])).rows[0];
    const result = await db.query(
      `UPDATE clients SET name = COALESCE($2, name), contacts = COALESCE($3, contacts), archived = COALESCE($4, archived),
              code = CASE WHEN $5 THEN $6 ELSE code END, maintenance_sla = COALESCE($7, maintenance_sla),
              full_name_needed = CASE WHEN $2::text IS NOT NULL AND $2::text IS DISTINCT FROM name THEN FALSE ELSE full_name_needed END, updated_at = NOW()
       WHERE id::text = $1 RETURNING *`,
      [req.params.id, name ?? null, contacts ? JSON.stringify(contacts) : null, archived, code !== undefined, code ?? null, maintenanceSla]
    );
    if (result.rows.length === 0) { await db.query("ROLLBACK"); return res.status(404).json({ error: "Client not found" }); }
    if (sla) {
      // Answering the SLA question (EEST-015). A new end date can be reminded about / turned into a
      // lead again.
      result.rows[0] = (await db.query(
        `UPDATE clients SET maintenance_sla = $2, sla_start = $3, sla_end = $4, sla_visits_per_year = $5, sla_answered = TRUE,
                sla_end_reminded_for = CASE WHEN sla_end IS DISTINCT FROM $4::date THEN NULL ELSE sla_end_reminded_for END,
                sla_end_lead_for = CASE WHEN sla_end IS DISTINCT FROM $4::date THEN NULL ELSE sla_end_lead_for END, updated_at = NOW()
         WHERE id = $1 RETURNING *`, [result.rows[0].id, sla.has, sla.start, sla.end, sla.visitsPerYear])).rows[0];
      await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, 'Client updated', $1, $2)`, [`${result.rows[0].name}: ${slaText(sla)}`, sessionUserName(req)]);
    }
    if (maintenanceSla !== null) await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, 'Client updated', $1, $2)`,
      [`${result.rows[0].name}: maintenance SLA ${maintenanceSla ? "on" : "off"}`, sessionUserName(req)]);
    if (name) await db.query(`UPDATE projects SET client = $2, updated_at = NOW() WHERE client_id = $1`, [result.rows[0].id, name]);
    await db.query("COMMIT");
    // An SLA that starts gets its Client SLA item; one that ends moves to Complete once its visits are done.
    if (sla || maintenanceSla !== null || archived !== null) void keepSlaItemsInStep(result.rows[0].id).catch((e) => console.error("[sla] SLA item failed:", e));
    // EEST owns the name: a linked client is renamed in CAMS too (INT-1). An unlinked one isn't sent
    // (it would make a second client there); it's matched on Clients › CAMS first.
    // Its SLA goes to CAMS too (EEST-015).
    // INT-9: a new code renames it in CAMS; a new full name updates CAMS's full name (staff only).
    const codeChanged = code !== undefined && (before?.code ?? null) !== (result.rows[0].code ?? null);
    if ((name || sla || codeChanged) && result.rows[0].cams_client_id) queueCams("client", result.rows[0].id, sessionUserName(req));
    res.json(mapClient(result.rows[0], false));
  } catch (err: any) {
    await db.query("ROLLBACK").catch(() => {});
    if (err instanceof BadRequest || err instanceof SlaError) return res.status(400).json({ error: err.message });
    const msg = conflict(err);
    if (msg) return res.status(409).json({ error: msg });
    console.error("PATCH /clients/:id error:", err);
    res.status(500).json({ error: "Failed to update client" });
  } finally {
    db.release();
  }
});

// POST /api/clients/:id/sites { name, address?, notes?, contacts? }
router.post("/:id/sites", requireAdmin, async (req: Request, res: Response) => {
  const name = siteNameCase(text(req.body.name, 200) || "");
  if (!name) return res.status(400).json({ error: "The site needs a name" });
  try {
    const result = await pool.query(
      `INSERT INTO client_sites (client_id, name, address, notes, contacts)
       SELECT id, $2, $3, $4, $5 FROM clients WHERE id::text = $1 RETURNING *`,
      [req.params.id, name, text(req.body.address, 500) || null, text(req.body.notes, 2000) || null, JSON.stringify(cleanContacts(req.body.contacts) || [])]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Client not found" });
    // Projects of this client whose location matches the new site's name join it.
    await pool.query(
      `UPDATE projects SET site_id = $1 WHERE site_id IS NULL AND client_id = $2 AND lower(trim(location)) = lower(trim($3))`,
      [result.rows[0].id, result.rows[0].client_id, name]
    );
    // A site of a CAMS-linked client becomes a zone in CAMS (INT-1).
    if ((await pool.query(`SELECT 1 FROM clients WHERE id = $1 AND cams_client_id IS NOT NULL`, [result.rows[0].client_id])).rows.length) queueCams("site", result.rows[0].id, sessionUserName(req));
    res.status(201).json(mapSite(result.rows[0], false));
  } catch (err: any) {
    const msg = conflict(err);
    if (msg) return res.status(409).json({ error: msg });
    console.error("POST /clients/:id/sites error:", err);
    res.status(500).json({ error: "Failed to add site" });
  }
});

// PATCH /api/clients/sites/:siteId { name?, address?, notes?, contacts? } — a renamed
// site renames the location on its projects.
router.patch("/sites/:siteId", requireAdmin, async (req: Request, res: Response) => {
  const raw = text(req.body.name, 200);
  const name = raw === undefined ? undefined : siteNameCase(raw);
  if (name !== undefined && !name) return res.status(400).json({ error: "The site needs a name" });
  const contacts = cleanContacts(req.body.contacts);
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await db.query(
      `UPDATE client_sites SET name = COALESCE($2, name),
              address = CASE WHEN $3 THEN $4 ELSE address END, notes = CASE WHEN $5 THEN $6 ELSE notes END,
              contacts = COALESCE($7, contacts), updated_at = NOW()
       WHERE id::text = $1 RETURNING *`,
      [req.params.siteId, name ?? null, req.body.address !== undefined, text(req.body.address, 500) || null, req.body.notes !== undefined, text(req.body.notes, 2000) || null,
        contacts ? JSON.stringify(contacts) : null]
    );
    if (result.rows.length === 0) { await db.query("ROLLBACK"); return res.status(404).json({ error: "Site not found" }); }
    if (name) await db.query(`UPDATE projects SET location = $2, updated_at = NOW() WHERE site_id = $1`, [result.rows[0].id, name]);
    // INT-12: the site's place on each project's installation shows its name.
    if (name) await db.query(`UPDATE install_zones SET name = $2 WHERE site_id = $1`, [result.rows[0].id, name]);
    await db.query("COMMIT");
    // A renamed site renames its CAMS zone (and the zone on its assets) (INT-1).
    if (name && (await pool.query(`SELECT 1 FROM clients WHERE id = $1 AND cams_client_id IS NOT NULL`, [result.rows[0].client_id])).rows.length) queueCams("site", result.rows[0].id, sessionUserName(req));
    res.json(mapSite(result.rows[0], false));
  } catch (err: any) {
    await db.query("ROLLBACK").catch(() => {});
    const msg = conflict(err);
    if (msg) return res.status(409).json({ error: msg });
    console.error("PATCH /clients/sites/:siteId error:", err);
    res.status(500).json({ error: "Failed to save site" });
  } finally {
    db.release();
  }
});

// DELETE /api/clients/sites/:siteId — FEAT-022: removes a site (sites aren't archived). What points
// at it moves to the client's site of the same name, otherwise to "No site" (returned). A site
// linked to CAMS is changed in CAMS, which is the truth for its sites.
router.delete("/sites/:siteId", requireAdmin, async (req: Request, res: Response) => {
  const db = await pool.connect();
  try {
    const site = (await db.query(`SELECT s.id, s.name, s.cams_zone_id, c.cams_client_id FROM client_sites s JOIN clients c ON c.id = s.client_id WHERE s.id::text = $1`, [req.params.siteId])).rows[0];
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (site.cams_zone_id != null && site.cams_client_id != null) return res.status(409).json({ error: "This site is in CAMS: remove it there and it goes here too" });
    await db.query("BEGIN");
    const out: ClientSiteResult = { client: "", matched: [], renamed: [], created: [], merged: [], retired: [], devicesMoved: 0, noSite: [] };
    const done = await removeSite(db, site.id, out);
    await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, 'Site removed', $1, $2)`,
      [`Site ${site.name} removed${done?.into ? `; what pointed at it moved to ${done.into}` : ""}${out.noSite.length ? `; left with no site: ${out.noSite.join("; ")}` : ""}`, sessionUserName(req)]);
    await db.query("COMMIT");
    res.json({ success: true, movedTo: done?.into ?? null, noSite: out.noSite });
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("DELETE /clients/sites/:siteId error:", err);
    res.status(500).json({ error: "Failed to remove site" });
  } finally {
    db.release();
  }
});

// What merging `from` into the client would move: its projects, sites (a site with the same name
// as one of this client's is folded into it) and contacts not already on this client.
async function mergePlan(db: { query: typeof pool.query }, keepId: string, fromId: string, lock = false) {
  const lockSql = lock ? " FOR UPDATE" : "";
  const keep = (await db.query(`SELECT * FROM clients WHERE id::text = $1${lockSql}`, [keepId])).rows[0];
  const from = (await db.query(`SELECT * FROM clients WHERE id::text = $1${lockSql}`, [fromId])).rows[0];
  if (!keep || !from) return null;
  const [projects, fromSites, keepSites] = await Promise.all([
    db.query(`SELECT id, name, deleted_at FROM projects WHERE client_id = $1 ORDER BY created_at`, [from.id]),
    db.query(`SELECT * FROM client_sites WHERE client_id = $1 ORDER BY lower(name)`, [from.id]),
    db.query(`SELECT id, name FROM client_sites WHERE client_id = $1`, [keep.id]),
  ]);
  const has = new Set(((keep.contacts || []) as Contact[]).map((c) => c.name.trim().toLowerCase()));
  return {
    keep, from,
    projects: projects.rows as { id: string; name: string; deleted_at: string | null }[],
    sites: fromSites.rows.map((s) => ({ ...s, into: keepSites.rows.find((k) => k.name.trim().toLowerCase() === s.name.trim().toLowerCase()) || null })),
    contacts: ((from.contacts || []) as Contact[]).filter((c) => !has.has(c.name.trim().toLowerCase())),
  };
}

const label = (c: any) => (c.code ? `${c.name} (${c.code})` : c.name);

// GET /api/clients/:id/merge-preview?from=<duplicate id>
router.get("/:id/merge-preview", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (req.params.id === req.query.from) return res.status(400).json({ error: "Pick a different client to merge" });
    const plan = await mergePlan(pool, req.params.id, String(req.query.from || ""));
    if (!plan) return res.status(404).json({ error: "Client not found" });
    res.json({
      from: { id: plan.from.id, name: plan.from.name, code: plan.from.code || undefined },
      projects: plan.projects.filter((p) => !p.deleted_at).map((p) => ({ id: p.id, name: p.name })),
      sites: plan.sites.map((s) => ({ name: s.name, mergesInto: s.into?.name })),
      contacts: plan.contacts.map((c) => c.name),
    });
  } catch (err) {
    console.error("GET /clients/:id/merge-preview error:", err);
    res.status(500).json({ error: "Failed to preview merge" });
  }
});

// POST /api/clients/:id/merge { from } — folds the duplicate client `from` into this one: its
// projects (their client name too), sites and contacts move across, the duplicate is deleted, and
// each moved project's audit trail records the merge. All or nothing.
router.post("/:id/merge", requireAdmin, async (req: Request, res: Response) => {
  const fromId = typeof req.body?.from === "string" ? req.body.from : "";
  if (!fromId || fromId === req.params.id) return res.status(400).json({ error: "Pick a different client to merge" });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const plan = await mergePlan(db, req.params.id, fromId, true);
    if (!plan) { await db.query("ROLLBACK"); return res.status(404).json({ error: "Client not found" }); }
    const { keep, from } = plan;
    // Demo data stays apart from real records, so removing it never touches them.
    if (keep.is_demo !== from.is_demo) { await db.query("ROLLBACK"); return res.status(400).json({ error: "A demo client can only be merged with another demo client" }); }
    for (const s of plan.sites) {
      if (s.into) {
        await db.query(`UPDATE projects SET site_id = $2 WHERE site_id = $1`, [s.id, s.into.id]);
        // The kept site takes the duplicate's address, notes and contacts where it has none.
        await db.query(
          `UPDATE client_sites SET address = COALESCE(NULLIF(trim(address), ''), $2), notes = COALESCE(NULLIF(trim(notes), ''), $3),
                  contacts = CASE WHEN jsonb_array_length(COALESCE(contacts, '[]'::jsonb)) = 0 THEN $4::jsonb ELSE contacts END, updated_at = NOW()
           WHERE id = $1`,
          [s.into.id, s.address || null, s.notes || null, JSON.stringify(s.contacts || [])]
        );
        await db.query(`DELETE FROM client_sites WHERE id = $1`, [s.id]);
      } else {
        await db.query(`UPDATE client_sites SET client_id = $2, updated_at = NOW() WHERE id = $1`, [s.id, keep.id]);
      }
    }
    await db.query(`UPDATE projects SET client_id = $2, client = $3, updated_at = NOW() WHERE client_id = $1`, [from.id, keep.id, keep.name]);
    const details = `Client ${label(from)} was merged into ${label(keep)}; this project moved to ${keep.name}.`;
    for (const p of plan.projects) {
      await db.query(
        `INSERT INTO audit_logs (project_id, event, details, user_name, user_email, field_path, old_value, new_value) VALUES ($1, 'Client merged', $2, $3, $4, 'client', $5, $6)`,
        [p.id, details, sessionUserName(req), (req as any).user?.email || null, from.name, keep.name]
      );
    }
    await db.query(`DELETE FROM clients WHERE id = $1`, [from.id]);
    // The duplicate's code carries over when this client has none (only once the duplicate is gone).
    await db.query(
      `UPDATE clients SET contacts = COALESCE(contacts, '[]'::jsonb) || $2::jsonb, code = COALESCE(NULLIF(trim(code), ''), $3), updated_at = NOW() WHERE id = $1`,
      [keep.id, JSON.stringify(plan.contacts), from.code || null]
    );
    await db.query("COMMIT");
    res.json({ success: true, movedProjects: plan.projects.filter((p) => !p.deleted_at).length, movedSites: plan.sites.length, addedContacts: plan.contacts.length });
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("POST /clients/:id/merge error:", err);
    res.status(500).json({ error: "Failed to merge clients" });
  } finally {
    db.release();
  }
});

export default router;
