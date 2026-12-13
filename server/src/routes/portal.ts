import { Router, Request, Response, NextFunction } from "express";
import { changeOrderLink } from "../lib/links";
import pool from "../db";
import { storeUpload } from "../lib/storage";
import { taskStatusChanged } from "../lib/camsRequests";
import { documentUpload } from "./documents";
import { notifyClientApproval } from "../lib/alerts";
import { notifyAdmins } from "../lib/notify";
import { SET_INSTALL_STATUS } from "../lib/installStatus";
import { PortalError, companyFor, isEmail, portalUrl, requestCode, teamCard, verifyCode } from "../lib/portal";
import { PO_STAGE_LABELS, isLate, type PoStage } from "../lib/procurementMath";
import { todayISO } from "../lib/procurement";
import { signFileUrl, signFileUrls } from "../lib/uploads";

// /api/portal/* (F25): the only routes client and contractor accounts reach (middleware/auth.ts).
// Every query is scoped to the signed-in account's own company. Nothing here returns money, client
// or site contacts, or anything belonging to another company.

const router = Router();
const MAX_SIGNATURE_LENGTH = 400_000;

type PortalUser = { email: string; name: string; role: "client" | "contractor"; extUserId: string; companyId: string; showDemo: boolean };
const who = (req: Request) => (req as any).user as PortalUser;
const ipOf = (req: Request) => (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0].trim() || req.socket.remoteAddress || null;

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof PortalError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "22P02") return res.status(404).json({ error: "Not found" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

// ── Public: config and sign-in ─────────────────────────────────────────────
router.get("/config", (_req, res) => res.json({ portalUrl: portalUrl() }));

// The same answer whether or not the address has access.
router.post("/auth/request-code", async (req: Request, res: Response) => {
  try {
    const email = req.body?.email;
    if (!isEmail(email)) return res.status(400).json({ error: "Enter your work email address" });
    await requestCode(email, ipOf(req));
    res.json({ message: "If this address has access, we've sent a code. It works for 10 minutes." });
  } catch (err) {
    sendError(res, err, "Couldn't send a code", "POST /portal/auth/request-code");
  }
});

router.post("/auth/verify", async (req: Request, res: Response) => {
  try {
    const { email, code } = req.body || {};
    if (!isEmail(email)) return res.status(400).json({ error: "Enter your work email address" });
    res.json(await verifyCode(email, String(code ?? "")));
  } catch (err) {
    sendError(res, err, "Couldn't sign you in", "POST /portal/auth/verify");
  }
});

// ── Signed in ──────────────────────────────────────────────────────────────
const onlyRole = (role: "client" | "contractor") => (req: Request, res: Response, next: NextFunction) =>
  who(req)?.role === role ? next() : res.status(403).json({ error: "Forbidden for this role" });

router.get("/me", async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const company = await companyFor(u.role, u.companyId);
    if (!company) return res.status(403).json({ error: "Your company no longer has access" });
    res.json({ email: u.email, name: u.name, role: u.role, company: { id: company.id, name: company.name } });
  } catch (err) {
    sendError(res, err, "Failed to load your account", "GET /portal/me");
  }
});

const demoFilter = (u: PortalUser) => (u.showDemo ? "" : " AND NOT p.is_demo");
const ACTIVE = `p.deleted_at IS NULL AND p.pipeline_type = 'project' AND COALESCE(p.project_stage, 'planning') <> 'complete'`;

// Installed (status complete) and commissioned (checklist pass) per zone, and the percentage:
// installed plus commissioned over twice the device count.
async function progressFor(projectIds: string[]) {
  if (!projectIds.length) return new Map<string, { zones: { name: string; devices: number; installed: number; commissioned: number }[]; percent: number }>();
  const rows = (await pool.query(
    `SELECT z.project_id, z.name, z.sort_order, COUNT(d.id)::int AS devices,
            COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
            COUNT(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM commissioning_checklists cc WHERE cc.device_id = d.id::text AND cc.status = 'pass'))::int AS commissioned
     FROM install_zones z LEFT JOIN install_devices d ON d.zone_id = z.id
     WHERE z.project_id = ANY($1::uuid[]) GROUP BY z.id ORDER BY z.sort_order NULLS LAST, z.name`,
    [projectIds]
  )).rows;
  const out = new Map<string, { zones: { name: string; devices: number; installed: number; commissioned: number }[]; percent: number }>();
  for (const id of projectIds) {
    const zones = rows.filter((r) => r.project_id === id && r.devices > 0).map((r) => ({ name: r.name, devices: r.devices, installed: r.installed, commissioned: r.commissioned }));
    const total = zones.reduce((s, z) => s + z.devices, 0);
    const done = zones.reduce((s, z) => s + z.installed + z.commissioned, 0);
    out.set(id, { zones, percent: total ? Math.round((done / (2 * total)) * 100) : 0 });
  }
  return out;
}

// ── Client ─────────────────────────────────────────────────────────────────
// GET /api/portal/client/projects — the company's active projects and its Support item.
router.get("/client/projects", onlyRole("client"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const rows = (await pool.query(
      `SELECT p.id, p.name, p.location, p.project_stage, p.due_date, p.updated_at FROM projects p
       WHERE p.client_id::text = $1 AND ${ACTIVE}${demoFilter(u)} ORDER BY (p.project_stage = 'support'), p.updated_at DESC`,
      [u.companyId]
    )).rows;
    const progress = await progressFor(rows.map((r) => r.id));
    res.json(rows.map((r) => ({ id: r.id, name: r.name, location: r.location || "", stage: r.project_stage, dueDate: r.due_date, updatedAt: r.updated_at, percent: progress.get(r.id)?.percent ?? 0 })));
  } catch (err) {
    sendError(res, err, "Failed to load your projects", "GET /portal/client/projects");
  }
});

async function clientProject(req: Request, res: Response): Promise<any | null> {
  const u = who(req);
  const p = (await pool.query(`SELECT p.* FROM projects p WHERE p.id::text = $1 AND p.client_id::text = $2 AND ${ACTIVE}${demoFilter(u)}`, [req.params.id, u.companyId])).rows[0];
  if (!p) { res.status(404).json({ error: "Project not found" }); return null; }
  return p;
}

// GET /api/portal/client/projects/:id — live progress, photos, shared documents, change orders
// (no prices), procurement (no supplier, costs or PO numbers), support tasks and the team card.
router.get("/client/projects/:id", onlyRole("client"), async (req: Request, res: Response) => {
  try {
    const p = await clientProject(req, res);
    if (!p) return;
    const [progress, photos, docs, cos, orders, tasks, team] = await Promise.all([
      progressFor([p.id]),
      pool.query(
        `SELECT d.name, z.name AS zone, d.installed_photos, d.completed_at FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
         WHERE z.project_id = $1 AND jsonb_array_length(COALESCE(d.installed_photos, '[]'::jsonb)) > 0 ORDER BY d.completed_at DESC NULLS LAST`, [p.id]),
      pool.query(`SELECT id, filename, file_url, file_type, file_size, created_at FROM documents WHERE project_id = $1 AND shared_with_client AND kind <> 'photo' ORDER BY created_at DESC`, [p.id]),
      pool.query(
        `SELECT co.id, co.title, co.description, co.status, co.created_at, co.updated_at, co.client_decision_note, a.signer_name, a.approved_at
         FROM change_orders co LEFT JOIN approvals a ON a.target_type = 'change_order' AND a.target_id = co.id
         WHERE co.project_id = $1 AND co.status <> 'draft' ORDER BY co.created_at DESC`, [p.id]),
      pool.query(
        `SELECT po.id, po.stage, po.expected_arrival,
           COALESCE((SELECT json_agg(json_build_object('description', i.description, 'quantity', i.quantity) ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '[]') AS items,
           COALESCE((SELECT json_agg(json_build_object('stage', e.stage, 'occurredAt', e.occurred_at) ORDER BY e.occurred_at, e.created_at) FROM purchase_order_events e WHERE e.order_id = po.id), '[]') AS events
         FROM purchase_orders po WHERE po.project_id = $1 ORDER BY po.created_at`, [p.id]),
      p.project_stage === "support"
        ? pool.query(`SELECT id, title, status, due_date, created_at, completed_at, cams_requester FROM tasks WHERE project_id = $1 ORDER BY (status = 'complete'), created_at DESC`, [p.id])
        : Promise.resolve({ rows: [] as any[] }),
      teamCard(p.client_id, p.assignee_name),
    ]);
    const day = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : null);
    res.json({
      id: p.id, name: p.name, location: p.location || "", stage: p.project_stage, dueDate: p.due_date, summary: p.summary || "",
      progress: progress.get(p.id),
      photos: photos.rows.flatMap((d) => signFileUrls(d.installed_photos).map((url) => ({ url, device: d.name, zone: d.zone, at: d.completed_at }))).slice(0, 60),
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url), fileType: d.file_type, fileSize: d.file_size, createdAt: d.created_at })),
      changeOrders: cos.rows.map((c) => ({ id: c.id, title: c.title, description: c.description || "", status: c.status, createdAt: c.created_at, decidedAt: c.status === "submitted" ? null : c.approved_at || c.updated_at, signerName: c.signer_name || undefined, note: c.client_decision_note || undefined })),
      procurement: orders.rows.map((o) => ({
        id: o.id, stage: o.stage, stageLabel: PO_STAGE_LABELS[o.stage as PoStage], expectedArrival: day(o.expected_arrival),
        late: isLate({ stage: o.stage, expectedArrival: day(o.expected_arrival) }, todayISO()), items: o.items, events: o.events,
      })),
      supportTasks: tasks.rows.map((t) => ({ id: t.id, title: t.title, status: t.status, dueDate: t.due_date, createdAt: t.created_at, completedAt: t.completed_at, requestedBy: t.cams_requester || null })),
      team,
    });
  } catch (err) {
    sendError(res, err, "Failed to load the project", "GET /portal/client/projects/:id");
  }
});

// POST /api/portal/client/projects/:id/change-orders/:coId/approve { signerName, signature }
// POST /api/portal/client/projects/:id/change-orders/:coId/decline { note }
router.post("/client/projects/:id/change-orders/:coId/:decision(approve|decline)", onlyRole("client"), async (req: Request, res: Response) => {
  const approve = req.params.decision === "approve";
  const { signerName, signature, note } = req.body || {};
  if (approve) {
    if (typeof signerName !== "string" || !signerName.trim() || signerName.length > 120) return res.status(400).json({ error: "Type your full name to approve" });
    if (typeof signature !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > MAX_SIGNATURE_LENGTH) return res.status(400).json({ error: "A drawn signature is required" });
  }
  const client = await pool.connect();
  try {
    const p = await clientProject(req, res);
    if (!p) return;
    const u = who(req);
    await client.query("BEGIN");
    const co = (await client.query(`SELECT id, status, title FROM change_orders WHERE id::text = $1 AND project_id = $2 FOR UPDATE`, [req.params.coId, p.id])).rows[0];
    if (!co) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Change order not found" }); }
    if (co.status !== "submitted") { await client.query("ROLLBACK"); return res.status(409).json({ error: "This change order isn't waiting for a decision" }); }
    const by = approve ? signerName.trim() : u.name;
    if (approve) {
      await client.query(
        `INSERT INTO approvals (project_id, target_type, target_id, signer_name, signature, ip_address, user_agent) VALUES ($1, 'change_order', $2, $3, $4, $5, $6)`,
        [p.id, co.id, by, signature, ipOf(req), String(req.headers["user-agent"] || "").slice(0, 300)]
      );
    }
    const noteText = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
    await client.query(`UPDATE change_orders SET status = $2, client_decision_note = $3, updated_at = NOW() WHERE id = $1`, [co.id, approve ? "approved" : "rejected", noteText]);
    const details = `${by} (${u.email}) ${approve ? "approved" : "declined"} change order "${co.title}" for ${p.name} on the portal.${noteText ? ` Note: ${noteText}` : ""}`;
    await client.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email, notification_type, action_url) VALUES ($1, $2, $3, $4, $5, 'client-approval', $6)`,
      [p.id, approve ? "Client Approval" : "Client Declined", details, by, u.email, changeOrderLink(p.id, co.id)]);
    await client.query("COMMIT");
    res.json({ success: true });
    if (!p.is_demo) {
      if (approve) void notifyClientApproval({ projectName: p.name, what: `change order "${co.title}"`, signerName: by, projectId: p.id, changeOrderId: co.id });
      void notifyAdmins({ type: "client-approval", title: approve ? "Client approval" : "Change order declined", details, projectId: p.id, link: changeOrderLink(p.id, co.id) });
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to record your decision", "POST /portal/client/.../change-orders");
  } finally {
    client.release();
  }
});

// ── Contractor ─────────────────────────────────────────────────────────────
// A contractor company works on a project through its subcontractor rows there.
const SUBS = `SELECT s.id FROM subcontractors s WHERE s.contractor_company_id::text = $2 AND s.project_id = p.id`;

router.get("/contractor/projects", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const rows = (await pool.query(
      `SELECT p.id, p.name, p.location, p.project_stage, p.due_date,
              (SELECT COUNT(*) FROM install_devices d WHERE d.subcontractor_id IN (${SUBS}))::int AS devices,
              (SELECT COUNT(*) FROM install_devices d WHERE d.subcontractor_id IN (${SUBS}) AND d.status = 'complete')::int AS installed,
              (SELECT COUNT(*) FROM tasks t WHERE t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete')::int AS open_tasks
       FROM projects p WHERE ${ACTIVE}${demoFilter(u)} AND EXISTS (${SUBS}) AND $1::text IS NOT NULL ORDER BY p.updated_at DESC`,
      ["x", u.companyId]
    )).rows;
    res.json(rows.map((r) => ({ id: r.id, name: r.name, location: r.location || "", stage: r.project_stage, dueDate: r.due_date, devices: r.devices, installed: r.installed, openTasks: r.open_tasks })));
  } catch (err) {
    sendError(res, err, "Failed to load your projects", "GET /portal/contractor/projects");
  }
});

async function contractorProject(req: Request, res: Response, projectId: string): Promise<any | null> {
  const u = who(req);
  const p = (await pool.query(`SELECT p.id, p.name, p.location, p.project_stage, p.due_date, p.assignee_name, p.is_demo FROM projects p WHERE p.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND EXISTS (${SUBS})`, [projectId, u.companyId])).rows[0];
  if (!p) { res.status(404).json({ error: "Project not found" }); return null; }
  return p;
}

// GET /api/portal/contractor/projects/:id — the company's devices (by zone), its tasks and the
// paperwork it uploaded. No client or site contacts, no money, no other contractors.
router.get("/contractor/projects/:id", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const p = await contractorProject(req, res, req.params.id);
    if (!p) return;
    const [devices, tasks, docs, team] = await Promise.all([
      pool.query(
        `SELECT d.id, d.name, d.type, d.location, d.status, d.installed_photos, z.name AS zone FROM install_devices d JOIN install_zones z ON z.id = d.zone_id, projects p
         WHERE p.id = $1 AND z.project_id = p.id AND d.subcontractor_id IN (${SUBS}) ORDER BY z.sort_order NULLS LAST, z.name, d.name`, [p.id, u.companyId]),
      pool.query(`SELECT t.id, t.title, t.description, t.status, t.priority, t.due_date FROM tasks t, projects p WHERE p.id = $1 AND t.project_id = p.id AND t.subcontractor_id IN (${SUBS}) ORDER BY (t.status = 'complete'), t.due_date NULLS LAST`, [p.id, u.companyId]),
      pool.query(`SELECT id, filename, file_url, file_type, file_size, uploaded_by, created_at FROM documents WHERE project_id = $1 AND contractor_company_id::text = $2 AND kind <> 'photo' ORDER BY created_at DESC`, [p.id, u.companyId]),
      teamCard(null, p.assignee_name),
    ]);
    res.json({
      id: p.id, name: p.name, location: p.location || "", stage: p.project_stage, dueDate: p.due_date,
      devices: devices.rows.map((d) => ({ id: d.id, name: d.name, type: d.type, location: d.location || "", zone: d.zone, status: d.status, photos: signFileUrls(d.installed_photos) })),
      tasks: tasks.rows.map((t) => ({ id: t.id, title: t.title, description: t.description || "", status: t.status, priority: t.priority, dueDate: t.due_date })),
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url), fileType: d.file_type, fileSize: d.file_size, uploadedBy: d.uploaded_by, createdAt: d.created_at })),
      team: team.filter((t) => t.role === "Project lead"),
    });
  } catch (err) {
    sendError(res, err, "Failed to load the project", "GET /portal/contractor/projects/:id");
  }
});

// The company's own device on a project it is assigned to.
async function contractorDevice(req: Request, res: Response): Promise<any | null> {
  const u = who(req);
  const d = (await pool.query(
    `SELECT d.id, d.name, d.status, z.project_id, p.name AS project_name, p.is_demo FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
     WHERE d.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND d.subcontractor_id IN (${SUBS})`, [req.params.deviceId, u.companyId]
  )).rows[0];
  if (!d) { res.status(404).json({ error: "Device not found" }); return null; }
  return d;
}
const audit = (projectId: string, event: string, details: string, u: PortalUser) =>
  pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, $2, $3, $4, $5)`, [projectId, event, details, u.name, u.email]);

// PATCH /api/portal/contractor/devices/:deviceId { status: "in-progress" | "complete" } — the same
// status update (and completed_at stamp) as the Installation page.
router.patch("/contractor/devices/:deviceId", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const status = req.body?.status;
    if (!["pending", "in-progress", "complete"].includes(status)) return res.status(400).json({ error: "Status must be pending, in progress or complete" });
    const d = await contractorDevice(req, res);
    if (!d) return;
    await pool.query(`UPDATE install_devices SET ${SET_INSTALL_STATUS}, updated_at = NOW() WHERE id = $2`, [status, d.id]);
    await audit(d.project_id, "Installation update", `${d.name} marked ${status.replace("-", " ")} by ${who(req).name} (contractor)`, who(req));
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to update the device", "PATCH /portal/contractor/devices/:deviceId");
  }
});

// POST /api/portal/contractor/devices/:deviceId/photo (multipart "file") — an as-installed photo.
router.post("/contractor/devices/:deviceId/photo", onlyRole("contractor"), documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    if (!/^image\//.test(req.file.mimetype)) return res.status(400).json({ error: "Upload a photo" });
    const d = await contractorDevice(req, res);
    if (!d) return;
    const u = who(req);
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: d.project_id, folder: "Photos" }, req.file.originalname);
    await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, contractor_company_id) VALUES ($1, $2, $3, $4, $5, $6, 'photo', $7)`,
      [d.project_id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, u.name, u.companyId]
    );
    await pool.query(`UPDATE install_devices SET installed_photos = COALESCE(installed_photos, '[]'::jsonb) || $1::jsonb, updated_at = NOW() WHERE id = $2`, [JSON.stringify([fileUrl]), d.id]);
    res.status(201).json({ url: signFileUrl(fileUrl) });
  } catch (err) {
    sendError(res, err, "Failed to add the photo", "POST /portal/contractor/devices/:deviceId/photo");
  }
});

// PATCH /api/portal/contractor/tasks/:taskId { status } — tasks assigned to the company.
router.patch("/contractor/tasks/:taskId", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const status = req.body?.status;
    if (!["todo", "in-progress", "complete"].includes(status)) return res.status(400).json({ error: "Unknown status" });
    const t = (await pool.query(
      `SELECT t.id, t.title, t.project_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND t.subcontractor_id IN (${SUBS})`,
      [req.params.taskId, u.companyId]
    )).rows[0];
    if (!t) return res.status(404).json({ error: "Task not found" });
    await pool.query(`UPDATE tasks SET status = $2, completed_at = CASE WHEN $2 = 'complete' THEN COALESCE(completed_at, NOW()) ELSE NULL END, updated_at = NOW() WHERE id = $1`, [t.id, status]);
    await audit(t.project_id, "Task updated", `"${t.title}" set to ${status.replace("-", " ")} by ${u.name} (contractor)`, u);
    await taskStatusChanged(t.id, status, `${u.name} (contractor)`, typeof req.body?.notes === "string" ? req.body.notes : null);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to update the task", "PATCH /portal/contractor/tasks/:taskId");
  }
});

// POST /api/portal/contractor/projects/:id/documents (multipart "file") — paperwork for the project.
router.post("/contractor/projects/:id/documents", onlyRole("contractor"), documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    const p = await contractorProject(req, res, req.params.id);
    if (!p) return;
    const u = who(req);
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: p.id, folder: "Documents" }, req.file.originalname);
    const row = (await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, contractor_company_id) VALUES ($1, $2, $3, $4, $5, $6, 'file', $7) RETURNING *`,
      [p.id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, `${u.name} (contractor)`, u.companyId]
    )).rows[0];
    await audit(p.id, "Document uploaded", `${u.name} (contractor) uploaded ${req.file.originalname}`, u);
    res.status(201).json({ id: row.id, filename: row.filename, fileUrl: signFileUrl(row.file_url), fileType: row.file_type, fileSize: row.file_size, uploadedBy: row.uploaded_by, createdAt: row.created_at });
  } catch (err) {
    sendError(res, err, "Failed to upload", "POST /portal/contractor/projects/:id/documents");
  }
});

export default router;
