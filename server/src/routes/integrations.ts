import { Router, Request, Response, NextFunction } from "express";
import { checkIntegrationKey } from "../lib/integrationKey";
import fs from "fs";
import pool from "../db";
import { storeUpload } from "../lib/storage";
import { teamDirectory, TeamMember } from "../lib/team";
import { mapAsBuilt, parseAsBuilt } from "../lib/asBuilt";
import { INSTALL_STATUSES, SET_INSTALL_STATUS } from "../lib/installStatus";
import { stockFollowsStatus } from "../lib/installStock";
import { signFileUrl, signFileUrls } from "../lib/uploads";
import { documentUpload } from "./documents";
import { setServiced } from "../lib/maintenance";
import { siteLabel } from "../lib/installSites";
import { ITEM_SELECT, mapItem } from "../lib/inventory";
import { isCamsConfigured } from "../lib/cams";
import tasksRouter from "./tasks";
import devicesRouter from "./devices";
import camsRouter, { projectCamsClient, readyForCams } from "./cams";
import { getRoleForEmail } from "../lib/microsoftAuth";

// Server-to-server API for the CAMS mobile app (Install, My Tasks, My stock, Device Library). Only the CAMS server calls
// these (never the phone): every request carries the shared X-Integration-Key and the email of
// the tech it acts for in X-User-Email. The tech gets the Tech role's view: no prices, Projects
// pipeline only. The contract is documented in the README ("CAMS integration").
const router = Router();

const auditName = (m: TeamMember) => `${m.name} (via CAMS mobile)`;
const memberOf = (req: Request) => (req as any).integrationMember as TeamMember;
const AS_BUILT_LABEL: Record<string, string> = { serialNumber: "serial", macAddress: "MAC", ipAddress: "IP", firmware: "firmware", warrantyExpiry: "warranty expiry" };

router.use((req: Request, res: Response, next: NextFunction) => {
  if (!checkIntegrationKey(req, res)) return;
  const email = (req.header("x-user-email") || "").trim().toLowerCase();
  const member = email ? teamDirectory().find((m) => m.email === email) : undefined;
  if (!member) return res.status(403).json({ error: "X-User-Email isn't an Operations Center team member" });
  (req as any).integrationMember = member;
  // Downstream helpers see a Tech session for this person.
  (req as any).user = { email: member.email, name: auditName(member), role: "tech" };
  next();
});

// SQL that is true when the text column matches the tech: their name (or "Name Surname"), or email.
const matchesMember = (col: string) => `(lower(${col}) = lower($1) OR lower(${col}) LIKE lower($1) || ' %' OR lower(${col}) = $2)`;

// Projects that are the tech's installation work: Projects pipeline, Installation,
// Commissioning or Client SLA stage, where they're on the project team or assigned to one of its devices.
const JOB_PROJECTS_SQL = `
  SELECT p.id FROM projects p
  WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL AND NOT p.is_demo AND p.project_stage IN ('installation', 'commissioning', 'sla')
    AND (${matchesMember("p.assignee_name")}
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p.collaborators, '[]'::jsonb)) c WHERE ${matchesMember("c->>'name'")})
      OR EXISTS (SELECT 1 FROM install_devices d2 JOIN install_zones z2 ON z2.id = d2.zone_id WHERE z2.project_id = p.id AND ${matchesMember("d2.assignee")}))`;

const mapDevice = (d: any) => ({
  id: d.id,
  name: d.name,
  type: d.type,
  location: d.location || "",
  status: d.status,
  assignee: d.assignee || "",
  notes: d.notes || "",
  completedAt: d.completed_at || null,
  photos: signFileUrls(d.installed_photos),
  asBuilt: mapAsBuilt(d),
});

// The device with its project, if it belongs to one of this tech's jobs.
async function jobDevice(member: TeamMember, deviceId: string) {
  const result = await pool.query(
    `SELECT d.*, z.project_id, ${siteLabel("z")} AS zone_name FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
     WHERE d.id::text = $3 AND z.project_id IN (${JOB_PROJECTS_SQL})`,
    [member.name, member.email, deviceId]
  );
  return result.rows[0] ?? null;
}

async function logChange(member: TeamMember, projectId: string, details: string) {
  await pool.query(
    `INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Installation update', $2, $3, $4)`,
    [projectId, details, auditName(member), member.email]
  );
}

// GET /api/integrations/cams/jobs
router.get("/jobs", async (req: Request, res: Response) => {
  const member = memberOf(req);
  try {
    const result = await pool.query(
      `SELECT p.id AS project_id, p.name AS project_name, p.client, p.location AS project_location, p.project_stage, p.due_date,
              z.id AS zone_id, ${siteLabel("z")} AS zone_name, d.*
       FROM projects p
       JOIN install_zones z ON z.project_id = p.id
       JOIN install_devices d ON d.zone_id = z.id
       WHERE p.id IN (${JOB_PROJECTS_SQL})
       ORDER BY p.name, z.sort_order, z.name, d.name`,
      [member.name, member.email]
    );
    const projects: any[] = [];
    for (const row of result.rows) {
      let project = projects.find((p) => p.id === row.project_id);
      if (!project) {
        project = { id: row.project_id, name: row.project_name, client: row.client, location: row.project_location || "", stage: row.project_stage, dueDate: row.due_date || null, zones: [] };
        projects.push(project);
      }
      let zone = project.zones.find((z: any) => z.id === row.zone_id);
      if (!zone) { zone = { id: row.zone_id, name: row.zone_name, devices: [] }; project.zones.push(zone); }
      zone.devices.push(mapDevice(row));
    }
    // Maintenance visits assigned to the tech (INT-3) are jobs too: one per visit, its devices by
    // zone. Ticking a device complete ("mt:<id>") marks it serviced, which resets it in CAMS.
    const maint = (await pool.query(
      `SELECT t.id AS task_id, t.title, t.due_date, t.assignee, p.client, mi.*
       FROM tasks t JOIN projects p ON p.id = t.project_id JOIN maintenance_items mi ON mi.task_id = t.id
       WHERE t.maintenance_key IS NOT NULL AND t.status <> 'complete' AND p.deleted_at IS NULL AND NOT p.is_demo AND ${matchesMember("t.assignee")}
       ORDER BY t.due_date NULLS LAST, mi.zone, mi.name`,
      [member.name, member.email]
    )).rows;
    for (const r of maint) {
      const pid = `maint:${r.task_id}`;
      let project = projects.find((p) => p.id === pid);
      if (!project) {
        project = { id: pid, name: r.title, client: r.client, location: "", stage: "maintenance", dueDate: r.due_date || null, zones: [] };
        projects.push(project);
      }
      const zid = `${pid}:${r.zone || ""}`;
      let zone = project.zones.find((z: any) => z.id === zid);
      if (!zone) { zone = { id: zid, name: r.zone || "No site", devices: [] }; project.zones.push(zone); }
      zone.devices.push({
        id: `mt:${r.id}`, name: r.name, type: r.cams_asset_type, location: "", status: r.serviced_at ? "complete" : "pending", assignee: r.assignee || "",
        notes: r.due_date ? `Service due ${new Date(r.due_date).toISOString().slice(0, 10)}` : "", completedAt: r.serviced_at || null, photos: [],
        asBuilt: { serialNumber: null, macAddress: null, ipAddress: null, firmware: null, warrantyExpiry: null },
      });
    }
    res.json({ tech: { name: member.name, email: member.email }, projects });
  } catch (err) {
    console.error("GET /integrations/cams/jobs error:", err);
    res.status(500).json({ error: "Failed to load jobs" });
  }
});

// PATCH /api/integrations/cams/devices/:id  { status?, notes?, asBuilt?: { ...only the fields to change } }
router.patch("/devices/:id", async (req: Request, res: Response) => {
  const member = memberOf(req);
  const { status, notes, asBuilt } = req.body || {};
  if (status !== undefined && !INSTALL_STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of ${INSTALL_STATUSES.join(", ")}` });
  if (notes !== undefined && notes !== null && (typeof notes !== "string" || notes.length > 2000)) return res.status(400).json({ error: "notes must be text up to 2000 characters" });
  if (asBuilt !== undefined && (typeof asBuilt !== "object" || asBuilt === null || Array.isArray(asBuilt))) return res.status(400).json({ error: "asBuilt must be an object" });
  try {
    // A maintenance visit device (INT-3): complete = serviced (resets its date in CAMS).
    if (req.params.id.startsWith("mt:")) {
      const item = (await pool.query(
        `SELECT mi.*, t.assignee FROM maintenance_items mi JOIN tasks t ON t.id = mi.task_id
         WHERE mi.id::text = $3 AND t.maintenance_key IS NOT NULL AND t.status <> 'complete' AND ${matchesMember("t.assignee")}`,
        [member.name, member.email, req.params.id.slice(3)])).rows[0];
      if (!item) return res.status(404).json({ error: "Device not found in your jobs" });
      if (asBuilt !== undefined) return res.status(400).json({ error: "Maintenance devices have no as-built details here; edit them in CAMS" });
      if (status !== undefined && (status === "complete") !== !!item.serviced_at) await setServiced(item.task_id, [item.id], status === "complete", auditName(member));
      const now = (await pool.query(`SELECT * FROM maintenance_items WHERE id = $1`, [item.id])).rows[0];
      return res.json({
        id: `mt:${now.id}`, name: now.name, type: now.cams_asset_type, location: "", status: now.serviced_at ? "complete" : "pending", assignee: item.assignee || "",
        notes: now.due_date ? `Service due ${new Date(now.due_date).toISOString().slice(0, 10)}` : "", completedAt: now.serviced_at || null, photos: [],
        asBuilt: { serialNumber: null, macAddress: null, ipAddress: null, firmware: null, warrantyExpiry: null },
      });
    }
    const device = await jobDevice(member, req.params.id);
    if (!device) return res.status(404).json({ error: "Device not found in your jobs" });
    const changes: string[] = [];
    if (asBuilt !== undefined) {
      // Only the fields sent change; the rest keep their current values.
      const current = mapAsBuilt(device);
      const parsed = parseAsBuilt({ ...current, ...asBuilt });
      if (typeof parsed === "string") return res.status(400).json({ error: parsed });
      await pool.query(
        `UPDATE install_devices SET serial_number = $2, mac_address = $3, ip_address = $4, firmware = $5, warranty_expiry = $6 WHERE id = $1`,
        [device.id, parsed.serialNumber, parsed.macAddress, parsed.ipAddress, parsed.firmware, parsed.warrantyExpiry]
      );
      for (const k of Object.keys(parsed) as (keyof typeof parsed)[]) if (parsed[k] !== current[k]) changes.push(`${AS_BUILT_LABEL[k]} ${current[k] ?? "(empty)"} → ${parsed[k] ?? "(empty)"}`);
    }
    if (notes !== undefined && (notes || null) !== (device.notes || null)) {
      await pool.query(`UPDATE install_devices SET notes = $2 WHERE id = $1`, [device.id, notes || null]);
      changes.push("notes updated");
    }
    if (status !== undefined && status !== device.status) {
      await pool.query(`UPDATE install_devices SET ${SET_INSTALL_STATUS} WHERE id = $2`, [status, device.id]);
      await stockFollowsStatus([device.id], { name: auditName(member), email: member.email || null });
      changes.push(`status ${device.status} → ${status}`);
    }
    if (changes.length) await logChange(member, device.project_id, `${device.zone_name} / ${device.name}: ${changes.join("; ")}`);
    const updated = (await pool.query(`SELECT * FROM install_devices WHERE id = $1`, [device.id])).rows[0];
    res.json(mapDevice(updated));
  } catch (err) {
    console.error("PATCH /integrations/cams/devices/:id error:", err);
    res.status(500).json({ error: "Failed to update device" });
  }
});

// POST /api/integrations/cams/devices/:id/photos  (multipart/form-data, one image in field "file")
// Stored like the Installation page's as-installed photos: a project document plus a link on the device.
router.post("/devices/:id/photos", documentUpload.single("file"), async (req: Request, res: Response) => {
  const member = memberOf(req);
  const discard = () => { if (req.file) fs.promises.unlink(req.file.path).catch(() => {}); };
  try {
    if (!req.file) return res.status(400).json({ error: "Attach an image in the \"file\" field" });
    if (!req.file.mimetype.startsWith("image/")) { discard(); return res.status(400).json({ error: "Only images can be uploaded" }); }
    const device = await jobDevice(member, req.params.id);
    if (!device) { discard(); return res.status(404).json({ error: "Device not found in your jobs" }); }
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: device.project_id, folder: "Photos" }, req.file.originalname);
    await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind) VALUES ($1, $2, $3, $4, $5, $6, 'photo')`,
      [device.project_id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, auditName(member)]
    );
    const updated = await pool.query(
      `UPDATE install_devices SET installed_photos = COALESCE(installed_photos, '[]'::jsonb) || $2::jsonb WHERE id = $1 RETURNING *`,
      [device.id, JSON.stringify([fileUrl])]
    );
    await logChange(member, device.project_id, `${device.zone_name} / ${device.name}: as-installed photo added`);
    res.status(201).json(mapDevice(updated.rows[0]));
  } catch (err) {
    discard();
    console.error("POST /integrations/cams/devices/:id/photos error:", err);
    res.status(500).json({ error: "Failed to upload photo" });
  }
});

// ── Send to CAMS from the phone ─────────────────────────────────────────────

const jobProjectIds = async (m: TeamMember): Promise<string[]> => (await pool.query(JOB_PROJECTS_SQL, [m.name, m.email])).rows.map((r) => r.id);

// Hands a request to one of the app's own routers, as the tech's session, so the phone and the
// Operations Center pages follow exactly the same rules.
function handTo(target: Router, url: string, req: Request, res: Response) {
  req.url = url;
  target(req, res, () => { if (!res.headersSent) res.status(404).json({ error: "Not found" }); });
}

// GET /api/integrations/cams/send-to-cams — per job, how many installed devices haven't been sent to CAMS.
router.get("/send-to-cams", async (req: Request, res: Response) => {
  try {
    if (!isCamsConfigured()) return res.json({ configured: false, projects: [] });
    const projects = [];
    for (const id of await jobProjectIds(memberOf(req))) {
      projects.push({ id, ready: (await readyForCams(id)).length, linked: (await projectCamsClient(id)) !== null });
    }
    res.json({ configured: true, projects });
  } catch (err) {
    console.error("GET /integrations/cams/send-to-cams error:", err);
    res.status(500).json({ error: "Failed to check what's ready to send" });
  }
});

// POST /api/integrations/cams/send-to-cams { projectId } — the Installation page's Send to CAMS,
// to the project's own CAMS client.
router.post("/send-to-cams", async (req: Request, res: Response) => {
  try {
    const projectId = String(req.body?.projectId || "");
    if (!(await jobProjectIds(memberOf(req))).includes(projectId)) return res.status(404).json({ error: "That project isn't in your jobs" });
    const clientId = await projectCamsClient(projectId);
    if (!clientId) return res.status(400).json({ error: "This project's client isn't linked to CAMS yet. Ask an admin to link it in Operations Center." });
    req.body = { clientId };
    handTo(camsRouter, `/projects/${projectId}/send`, req, res);
  } catch (err) {
    console.error("POST /integrations/cams/send-to-cams error:", err);
    res.status(500).json({ error: "Failed to send to CAMS" });
  }
});

// ── My Tasks ────────────────────────────────────────────────────────────────

// Tasks a tech may see: live projects in the Projects pipeline, never demo data.
const TASK_SCOPE = `p.deleted_at IS NULL AND p.pipeline_type = 'project' AND NOT p.is_demo`;
const TASK_SELECT = `
  SELECT t.*, p.name AS project_name, p.client AS client_name, NULLIF(trim(c.code), '') AS client_code,
    COALESCE(ms.name, ps.name, NULLIF(trim(p.location), '')) AS site_name,
    (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'text', i.text, 'done', i.done) ORDER BY i.sort_order, i.created_at), '[]') FROM task_checklist_items i WHERE i.task_id = t.id) AS checklist,
    (SELECT COALESCE(json_agg(json_build_object('id', 'mt:' || m.id, 'text', concat_ws(' · ', m.name, NULLIF(m.zone, '')), 'done', m.serviced_at IS NOT NULL) ORDER BY m.zone, m.name), '[]') FROM maintenance_items m WHERE m.task_id = t.id) AS visit
  FROM tasks t JOIN projects p ON p.id = t.project_id
  LEFT JOIN clients c ON c.id = p.client_id
  LEFT JOIN client_sites ps ON ps.id = p.site_id
  LEFT JOIN client_sites ms ON t.maintenance_key LIKE 'site:%' AND ms.id::text = substring(t.maintenance_key from 6)`;

function mapTask(t: any, member: TeamMember) {
  const assignees: string[] = t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : [];
  const due = t.due_date ? new Date(t.due_date).toISOString() : null;
  const me = member.name.toLowerCase();
  return {
    id: t.id, projectId: t.project_id, projectName: t.project_name, clientName: t.client_name || "", clientCode: t.client_code || "", site: t.site_name || "",
    title: t.title, notes: t.description || "", status: t.status, priority: t.priority || "medium",
    // Due dates are normally a day; a due time is only sent when the task has one.
    dueDate: due ? due.slice(0, 10) : null, dueAt: due && !due.endsWith("T00:00:00.000Z") ? due : null,
    assignees, mine: assignees.some((n) => n.toLowerCase() === me || n.toLowerCase().startsWith(`${me} `)), completedAt: t.completed_at || null,
    // A maintenance visit's checklist is its devices: ticking one marks it serviced.
    maintenance: !!t.maintenance_key, checklist: [...t.checklist, ...t.visit],
    request: t.cams_request_id ? { id: t.cams_request_id, code: t.cams_sr_code || null, status: t.cams_status || null } : null,
  };
}

// The task's id and project, if the tech may open it; answers 404 otherwise.
async function reachableTask(req: Request, res: Response): Promise<{ id: string; project_id: string } | null> {
  const t = (await pool.query(`SELECT t.id, t.project_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id::text = $1 AND ${TASK_SCOPE}`, [req.params.id])).rows[0];
  if (!t) res.status(404).json({ error: "That task no longer exists" });
  return t ?? null;
}

// Runs a per-task action through /api/tasks; body (when given) limits what the phone can change.
const taskAction = (path: (req: Request) => string, body?: (b: any) => Record<string, unknown>) => async (req: Request, res: Response) => {
  try {
    const t = await reachableTask(req, res);
    if (!t) return;
    if (body) req.body = body(req.body || {});
    handTo(tasksRouter, `/${t.project_id}/${t.id}${path(req)}`, req, res);
  } catch (err) {
    console.error(`${req.method} /integrations/cams/tasks error:`, err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to update the task" });
  }
};

// GET /api/integrations/cams/tasks — every open task (mine: true on the tech's own), and the team
// names for @mentions.
router.get("/tasks", async (req: Request, res: Response) => {
  const member = memberOf(req);
  try {
    const rows = (await pool.query(`${TASK_SELECT} WHERE ${TASK_SCOPE} AND t.status <> 'complete' ORDER BY t.due_date NULLS LAST, t.title`)).rows;
    res.json({ tech: { name: member.name, email: member.email, role: getRoleForEmail(member.email) === "admin" ? "Admin" : "Technician" }, team: teamDirectory().map((m) => m.name), tasks: rows.map((t) => mapTask(t, member)) });
  } catch (err) {
    console.error("GET /integrations/cams/tasks error:", err);
    res.status(500).json({ error: "Failed to load tasks" });
  }
});

// GET /api/integrations/cams/tasks/:id — one task with its comments and attachments.
router.get("/tasks/:id", async (req: Request, res: Response) => {
  try {
    const t = (await pool.query(`${TASK_SELECT} WHERE ${TASK_SCOPE} AND t.id::text = $1`, [req.params.id])).rows[0];
    if (!t) return res.status(404).json({ error: "That task no longer exists" });
    const [comments, files] = await Promise.all([
      pool.query(`SELECT id, author_name, body, created_at FROM task_comments WHERE task_id = $1 ORDER BY created_at`, [t.id]),
      pool.query(`SELECT id, kind, name, url, file_type FROM task_attachments WHERE task_id = $1 ORDER BY created_at`, [t.id]),
    ]);
    res.json({
      ...mapTask(t, memberOf(req)),
      comments: comments.rows.map((c) => ({ id: c.id, author: c.author_name, body: c.body, createdAt: c.created_at })),
      attachments: files.rows.map((a) => ({ id: a.id, name: a.name, url: a.kind === "file" ? signFileUrl(a.url, a.name) : a.url, image: String(a.file_type || "").startsWith("image/") })),
    });
  } catch (err) {
    console.error("GET /integrations/cams/tasks/:id error:", err);
    res.status(500).json({ error: "Failed to load the task" });
  }
});

// PATCH /api/integrations/cams/tasks/:id { status?, notes? }
router.patch("/tasks/:id", taskAction(() => "", (b) => ({
  ...(b.status !== undefined ? { status: b.status } : {}),
  ...(typeof b.notes === "string" ? { description: b.notes.slice(0, 10000) } : {}),
})));

// PATCH /api/integrations/cams/tasks/:id/checklist/:itemId { done }
const tickItem = taskAction((req) => `/checklist/${encodeURIComponent(req.params.itemId)}`, (b) => ({ done: b.done === true }));
router.patch("/tasks/:id/checklist/:itemId", async (req: Request, res: Response) => {
  if (!req.params.itemId.startsWith("mt:")) return tickItem(req, res);
  try {
    const t = await reachableTask(req, res);
    if (!t) return;
    const itemId = req.params.itemId.slice(3), done = req.body?.done === true;
    const item = (await pool.query(`SELECT serviced_at FROM maintenance_items WHERE id::text = $1 AND task_id = $2`, [itemId, t.id])).rows[0];
    if (!item) return res.status(404).json({ error: "Item not found" });
    if (done !== !!item.serviced_at) await setServiced(t.id, [itemId], done, auditName(memberOf(req)));
    res.json({ id: req.params.itemId, done });
  } catch (err) {
    console.error("PATCH /integrations/cams/tasks/:id/checklist/:itemId error:", err);
    res.status(500).json({ error: "Failed to save the item" });
  }
});

// POST /api/integrations/cams/tasks/:id/comments { body } — @mentions are notified as usual.
router.post("/tasks/:id/comments", taskAction(() => "/comments", (b) => ({ body: b.body })));

// POST /api/integrations/cams/tasks/:id/photos — multipart, images in the field "files".
router.post("/tasks/:id/photos", taskAction(() => "/attachments"));

// ── Inventory and the Device Library (read-only, no prices) ──────────────────

// GET /api/integrations/cams/stock?location=vehicle|storage|all — inventory on this technician's
// vehicle (the default), in the storage unit, or all of it, each with its location. No prices.
const STOCK_WHERE: Record<string, string> = {
  vehicle: "ii.location_type = 'vehicle' AND lower(ii.location_technician) = lower($1)",
  storage: "ii.location_type = 'storage'",
  all: "TRUE",
};
router.get("/stock", async (req: Request, res: Response) => {
  try {
    const where = STOCK_WHERE[String(req.query.location || "vehicle")] ?? STOCK_WHERE.vehicle;
    const name = memberOf(req).name;
    const rows = (await pool.query(
      `${ITEM_SELECT} WHERE ${where} AND NOT COALESCE(ii.is_demo, FALSE) ORDER BY lower(ii.name)`,
      where.includes("$1") ? [name] : [])).rows;
    res.json({ items: rows.map((r) => {
      const i = mapItem(r, true);
      const mine = r.location_type === "vehicle" && String(r.location_technician || "").toLowerCase() === String(name || "").toLowerCase();
      return { id: i.id, kind: i.kind, name: i.name, quantity: i.quantityOnHand, status: i.status, category: i.category, manufacturer: i.manufacturer, model: i.model,
        partNumber: i.partNumber, sizeSpec: i.sizeSpec, serialNumber: i.serialNumber, macAddress: i.macAddress, storageSpot: i.storageSpot, projectName: i.projectName,
        locationType: r.location_type || undefined, locationName: mine ? "My vehicle" : i.locationName };
    }) });
  } catch (err) {
    console.error("GET /integrations/cams/stock error:", err);
    res.status(500).json({ error: "Failed to load the inventory" });
  }
});

// GET /api/integrations/cams/device-library — the catalog as a Tech sees it.
router.get("/device-library", (req: Request, res: Response) => handTo(devicesRouter, "/", req, res));

export default router;
