import { Router, Request, Response, NextFunction } from "express";
import fs from "fs";
import pool from "../db";
import { storeUpload } from "../lib/storage";
import { taskStatusChanged } from "../lib/camsRequests";
import { documentUpload } from "./documents";
import { SET_INSTALL_STATUS } from "../lib/installStatus";
import { DecisionError, approvalInputError, clientProcurement, decideChangeOrder, progressFor } from "../lib/clientProjects";
import { CLIENT_PORTAL_MOVED, PortalError, camsPortalUrl, companyFor, domainAllowed, isClientPortalEmail, isEmail, portalUrl, requestCode, sendInvite, teamCard, verifyCode } from "../lib/portal";
import { signFileUrl, signFileUrls } from "../lib/uploads";
import { repeatTask } from "../lib/taskPlan";
import { siteLabel } from "../lib/installSites";

// /api/portal/* (F25): the only routes client and contractor accounts reach (middleware/auth.ts).
// Every query is scoped to the signed-in account's own company. Nothing here returns money, client
// or site contacts, or anything belonging to another company.

const router = Router();

type PortalUser = { email: string; name: string; role: "client" | "contractor"; extUserId: string; companyId: string; showDemo: boolean; isMainContact?: boolean };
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
router.get("/config", (_req, res) => res.json({ portalUrl: portalUrl(), camsUrl: camsPortalUrl() }));

// The same answer whether or not the address has access.
router.post("/auth/request-code", async (req: Request, res: Response) => {
  try {
    const email = req.body?.email;
    if (!isEmail(email)) return res.status(400).json({ error: "Enter your work email address" });
    // Client accounts use CAMS now (EEST-010): no code, and say where to go instead.
    if (await isClientPortalEmail(email)) return res.json({ movedToCams: true, camsUrl: camsPortalUrl(), message: CLIENT_PORTAL_MOVED });
    await requestCode(email, ipOf(req));
    res.json({ message: "If this address has access, we've sent a code. It works for 10 minutes." });
  } catch (err) {
    sendError(res, err, "Couldn't send a code", "POST /portal/auth/request-code");
  }
});

router.post("/auth/verify", async (req: Request, res: Response) => {
  try {
    const { email, code, remember } = req.body || {};
    if (!isEmail(email)) return res.status(400).json({ error: "Enter your work email address" });
    // "Keep me signed in on this device" is on unless they untick it (EEST-025).
    res.json(await verifyCode(email, String(code ?? ""), remember !== false));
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
    const extra = (await pool.query(`SELECT phone, welcomed_at FROM external_users WHERE id::text = $1`, [String(u.extUserId)])).rows[0];
    res.json({ email: u.email, name: u.name, role: u.role, isMainContact: u.isMainContact === true, company: { id: company.id, name: company.name }, phone: extra?.phone || "", firstVisit: !extra?.welcomed_at });
  } catch (err) {
    sendError(res, err, "Failed to load your account", "GET /portal/me");
  }
});

// POST /api/portal/me/welcome { name, phone? } — the first-visit screen (EEST-025, once per person):
// confirm their name and add a mobile number (optional; shown to E-Tech admins only, never to
// clients or other contractors).
router.post("/me/welcome", async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 120) : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 40) : "";
    if (!name) return res.status(400).json({ error: "Enter your name" });
    if (phone && !/^[+\d][\d\s().-]{5,}$/.test(phone)) return res.status(400).json({ error: "Enter a mobile number like +1 876 555 0100, or leave it empty" });
    await pool.query(`UPDATE external_users SET name = $2, phone = $3, welcomed_at = COALESCE(welcomed_at, NOW()) WHERE id::text = $1`, [String(u.extUserId), name, phone || null]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to save", "POST /portal/me/welcome");
  }
});

const demoFilter = (u: PortalUser) => (u.showDemo ? "" : " AND NOT p.is_demo");
const ACTIVE = `p.deleted_at IS NULL AND p.pipeline_type = 'project' AND COALESCE(p.project_stage, 'planning') <> 'complete' AND NOT COALESCE(p.is_sla_item, FALSE)`;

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
        `SELECT d.name, ${siteLabel("z")} AS zone, d.installed_photos, d.completed_at FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
         WHERE z.project_id = $1 AND jsonb_array_length(COALESCE(d.installed_photos, '[]'::jsonb)) > 0 ORDER BY d.completed_at DESC NULLS LAST`, [p.id]),
      pool.query(`SELECT id, filename, file_url, file_type, file_size, created_at FROM documents WHERE project_id = $1 AND shared_with_client AND kind NOT IN ('photo', 'change_order') ORDER BY created_at DESC`, [p.id]),
      pool.query(
        `SELECT co.id, co.title, co.description, co.status, co.created_at, co.updated_at, co.client_decision_note, a.signer_name, a.approved_at
         FROM change_orders co LEFT JOIN approvals a ON a.target_type = 'change_order' AND a.target_id = co.id
         WHERE co.project_id = $1 AND co.status <> 'draft' ORDER BY co.created_at DESC`, [p.id]),
      clientProcurement([p.id]),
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
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), fileType: d.file_type, fileSize: d.file_size, createdAt: d.created_at })),
      changeOrders: cos.rows.map((c) => ({ id: c.id, title: c.title, description: c.description || "", status: c.status, createdAt: c.created_at, decidedAt: c.status === "submitted" ? null : c.approved_at || c.updated_at, signerName: c.signer_name || undefined, note: c.client_decision_note || undefined })),
      procurement: orders.map(({ projectId: _p, ...o }) => o),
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
    const bad = approvalInputError(signerName, signature);
    if (bad) return res.status(400).json({ error: bad });
  }
  try {
    const p = await clientProject(req, res);
    if (!p) return;
    const u = who(req);
    await decideChangeOrder({ project: p, coId: req.params.coId, approve, signerName, signature, note, name: u.name, email: u.email, ip: ipOf(req), userAgent: String(req.headers["user-agent"] || ""), via: "portal" });
    res.json({ success: true });
  } catch (err) {
    if (err instanceof DecisionError) return res.status(err.status).json({ error: err.message });
    sendError(res, err, "Failed to record your decision", "POST /portal/client/.../change-orders");
  }
});

// ── Contractor ─────────────────────────────────────────────────────────────
// A contractor company works on a project through its subcontractor rows there. It sees a project
// only while it has devices or tasks assigned on it, and only its own devices, tasks and paperwork:
// never money, client contacts or another contractor's work.
const SUBS = `SELECT s.id FROM subcontractors s WHERE s.contractor_company_id::text = $2 AND s.project_id = p.id`;
// EEST-028: when the company is on site (its subcontractor rows' dates on the project).
const ON_SITE = `(SELECT to_char(MIN(s.on_site_start), 'YYYY-MM-DD') FROM subcontractors s WHERE s.contractor_company_id::text = $2 AND s.project_id = p.id) AS on_site_start,
  (SELECT to_char(MAX(s.on_site_finish), 'YYYY-MM-DD') FROM subcontractors s WHERE s.contractor_company_id::text = $2 AND s.project_id = p.id) AS on_site_finish`;
const HAS_WORK = `(EXISTS (SELECT 1 FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.subcontractor_id IN (${SUBS}))
  OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.subcontractor_id IN (${SUBS})))`;
// Dates are E-Tech's (Jamaica) days; a week runs Monday to Sunday.
const TODAY = `(NOW() AT TIME ZONE 'America/Jamaica')::date`;
const WEEK_END = `(date_trunc('week', ${TODAY})::date + 6)`;
const DUE_DAY = (col: string) => `(${col} AT TIME ZONE 'America/Jamaica')::date`;

// "<name> (<company>)", as every contractor action is recorded in the project's audit log.
async function actorOf(u: PortalUser): Promise<string> {
  const company = await companyFor(u.role, u.companyId);
  return `${u.name} (${company?.name ?? "contractor"})`;
}
async function audit(projectId: string, event: string, details: string, u: PortalUser, actor?: string) {
  const name = actor ?? (await actorOf(u));
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, $2, $3, $4, $5)`, [projectId, event, details, name, u.email]);
}

const mapPaperworkRequest = (r: any) => ({ id: r.id, projectId: r.project_id, projectName: r.project_name, title: r.title, note: r.note || "", requestedAt: r.created_at });

// GET /api/portal/contractor/home — the greeting, this week's numbers, what needs them and their
// projects.
router.get("/contractor/home", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const company = await companyFor(u.role, u.companyId);
    if (!company) return res.status(403).json({ error: "Your company no longer has access" });
    const scope = `${ACTIVE}${demoFilter(u)} AND $1::text IS NOT NULL`;
    const [projects, week, due, paperwork] = await Promise.all([
      pool.query(
        `SELECT p.id, p.name, p.location, p.project_stage, p.due_date, ${ON_SITE},
                (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.subcontractor_id IN (${SUBS}))::int AS devices,
                (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.subcontractor_id IN (${SUBS}) AND d.status = 'complete')::int AS installed
         FROM projects p WHERE ${scope} AND ${HAS_WORK} ORDER BY p.due_date NULLS LAST, p.name`, ["x", u.companyId]),
      pool.query(
        `SELECT
           (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
             WHERE ${scope} AND d.subcontractor_id IN (${SUBS}) AND d.status <> 'complete')::int AS devices_to_install,
           (SELECT COUNT(*) FROM tasks t JOIN projects p ON p.id = t.project_id
             WHERE ${scope} AND t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete' AND ${DUE_DAY("t.due_date")} BETWEEN ${TODAY} AND ${WEEK_END})::int AS tasks_this_week,
           (SELECT COUNT(*) FROM tasks t JOIN projects p ON p.id = t.project_id
             WHERE ${scope} AND t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete' AND ${DUE_DAY("t.due_date")} < ${TODAY})::int AS overdue`, ["x", u.companyId]),
      pool.query(
        `SELECT t.id, t.title, t.due_date, p.id AS project_id, p.name AS project_name, ${DUE_DAY("t.due_date")} < ${TODAY} AS overdue
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE ${scope} AND t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete' AND ${DUE_DAY("t.due_date")} <= ${TODAY}
         ORDER BY t.due_date, t.title`, ["x", u.companyId]),
      pool.query(
        `SELECT r.*, p.name AS project_name FROM contractor_paperwork_requests r JOIN projects p ON p.id = r.project_id
         WHERE ${scope} AND r.fulfilled_at IS NULL AND r.subcontractor_id IN (${SUBS}) ORDER BY r.created_at`, ["x", u.companyId]),
    ]);
    // The computer layout's right-hand column (EEST-025): the rest of this week's tasks and the
    // paperwork they uploaded lately.
    const [later, uploaded] = await Promise.all([
      pool.query(
        `SELECT t.id, t.title, t.due_date, p.id AS project_id, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE ${scope} AND t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete' AND ${DUE_DAY("t.due_date")} > ${TODAY} AND ${DUE_DAY("t.due_date")} <= ${WEEK_END}
         ORDER BY t.due_date, t.title`, ["x", u.companyId]),
      pool.query(
        `SELECT d.id, d.filename, d.file_url, d.created_at, p.id AS project_id, p.name AS project_name FROM documents d JOIN projects p ON p.id = d.project_id
         WHERE ${scope} AND d.contractor_company_id::text = $2 AND d.kind <> 'photo' ORDER BY d.created_at DESC LIMIT 5`, ["x", u.companyId]),
    ]);
    const w = week.rows[0];
    res.json({
      company: company.name,
      name: u.name,
      week: { devicesToInstall: w.devices_to_install, tasksDueThisWeek: w.tasks_this_week, overdue: w.overdue },
      needsYou: [
        ...due.rows.map((t) => ({ kind: "task" as const, id: t.id, title: t.title, projectId: t.project_id, projectName: t.project_name, dueDate: t.due_date, overdue: t.overdue === true })),
        ...paperwork.rows.map((r) => ({ kind: "paperwork" as const, ...mapPaperworkRequest(r) })),
      ],
      projects: projects.rows.map((r) => ({ id: r.id, name: r.name, site: r.location || "", stage: r.project_stage, dueDate: r.due_date, onSiteStart: r.on_site_start, onSiteFinish: r.on_site_finish, devices: r.devices, installed: r.installed })),
      thisWeek: later.rows.map((t) => ({ id: t.id, title: t.title, projectId: t.project_id, projectName: t.project_name, dueDate: t.due_date })),
      recentPaperwork: uploaded.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), projectId: d.project_id, projectName: d.project_name, createdAt: d.created_at })),
    });
  } catch (err) {
    sendError(res, err, "Failed to load your home page", "GET /portal/contractor/home");
  }
});

// GET /api/portal/contractor/tasks — the Tasks page (EEST-025): the company's tasks on all its
// projects, open ones and those done in the last 14 days.
router.get("/contractor/tasks", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const rows = (await pool.query(
      `SELECT t.id, t.title, CASE WHEN t.notes_internal THEN NULL ELSE t.description END AS description, t.status, t.priority, t.due_date, p.id AS project_id, p.name AS project_name, ${DUE_DAY("t.due_date")} < ${TODAY} AS overdue
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE ${ACTIVE}${demoFilter(u)} AND $1::text IS NOT NULL AND t.subcontractor_id IN (${SUBS})
         AND (t.status <> 'complete' OR t.completed_at > NOW() - INTERVAL '14 days')
       ORDER BY (t.status = 'complete'), t.due_date NULLS LAST, t.title`, ["x", u.companyId]
    )).rows;
    res.json(rows.map((t) => ({ id: t.id, title: t.title, description: t.description || "", status: t.status, priority: t.priority, dueDate: t.due_date, overdue: t.status !== "complete" && t.overdue === true, projectId: t.project_id, projectName: t.project_name })));
  } catch (err) {
    sendError(res, err, "Failed to load your tasks", "GET /portal/contractor/tasks");
  }
});

// GET /api/portal/contractor/paperwork — the Paperwork page (EEST-025): what E-Tech asked for and
// what the company uploaded, on all its projects.
router.get("/contractor/paperwork", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const scope = `${ACTIVE}${demoFilter(u)} AND $1::text IS NOT NULL AND ${HAS_WORK}`;
    const [asks, docs] = await Promise.all([
      pool.query(`SELECT r.*, p.name AS project_name FROM contractor_paperwork_requests r JOIN projects p ON p.id = r.project_id WHERE ${scope} AND r.fulfilled_at IS NULL AND r.subcontractor_id IN (${SUBS}) ORDER BY r.created_at`, ["x", u.companyId]),
      pool.query(`SELECT d.id, d.filename, d.file_url, d.file_type, d.uploaded_by, d.created_at, p.id AS project_id, p.name AS project_name FROM documents d JOIN projects p ON p.id = d.project_id WHERE ${scope} AND d.contractor_company_id::text = $2 AND d.kind <> 'photo' ORDER BY d.created_at DESC LIMIT 200`, ["x", u.companyId]),
    ]);
    res.json({
      requests: asks.rows.map(mapPaperworkRequest),
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), fileType: d.file_type, uploadedBy: d.uploaded_by, createdAt: d.created_at, projectId: d.project_id, projectName: d.project_name })),
    });
  } catch (err) {
    sendError(res, err, "Failed to load your paperwork", "GET /portal/contractor/paperwork");
  }
});

router.get("/contractor/projects", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const rows = (await pool.query(
      `SELECT p.id, p.name, p.location, p.project_stage, p.due_date, ${ON_SITE},
              (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.subcontractor_id IN (${SUBS}))::int AS devices,
              (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.subcontractor_id IN (${SUBS}) AND d.status = 'complete')::int AS installed,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.subcontractor_id IN (${SUBS}) AND t.status <> 'complete')::int AS open_tasks
       FROM projects p WHERE ${ACTIVE}${demoFilter(u)} AND ${HAS_WORK} AND $1::text IS NOT NULL ORDER BY p.updated_at DESC`,
      ["x", u.companyId]
    )).rows;
    res.json(rows.map((r) => ({ id: r.id, name: r.name, location: r.location || "", stage: r.project_stage, dueDate: r.due_date, onSiteStart: r.on_site_start, onSiteFinish: r.on_site_finish, devices: r.devices, installed: r.installed, openTasks: r.open_tasks })));
  } catch (err) {
    sendError(res, err, "Failed to load your projects", "GET /portal/contractor/projects");
  }
});

async function contractorProject(req: Request, res: Response, projectId: string): Promise<any | null> {
  const u = who(req);
  const p = (await pool.query(`SELECT p.id, p.name, p.location, p.project_stage, p.due_date, p.assignee_name, p.is_demo, ${ON_SITE} FROM projects p WHERE p.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND ${HAS_WORK}`, [projectId, u.companyId])).rows[0];
  if (!p) { res.status(404).json({ error: "Project not found" }); return null; }
  return p;
}

// GET /api/portal/contractor/projects/:id — the header (stage, due date, E-Tech project lead's
// name), the company's devices by zone, its tasks, the paperwork it uploaded and what E-Tech asked for.
router.get("/contractor/projects/:id", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const p = await contractorProject(req, res, req.params.id);
    if (!p) return;
    const [devices, tasks, docs, asks] = await Promise.all([
      pool.query(
        `SELECT d.id, d.name, d.type, d.location, d.status, d.installed_photos, ${siteLabel("z")} AS zone FROM install_devices d JOIN install_zones z ON z.id = d.zone_id, projects p
         WHERE p.id = $1 AND z.project_id = p.id AND d.subcontractor_id IN (${SUBS}) ORDER BY z.sort_order NULLS LAST, z.name, d.name`, [p.id, u.companyId]),
      pool.query(
        `SELECT t.id, t.title, CASE WHEN t.notes_internal THEN NULL ELSE t.description END AS description, t.status, t.priority, t.due_date, ${DUE_DAY("t.due_date")} < ${TODAY} AS overdue
         FROM tasks t, projects p WHERE p.id = $1 AND t.project_id = p.id AND t.subcontractor_id IN (${SUBS}) ORDER BY (t.status = 'complete'), t.due_date NULLS LAST`, [p.id, u.companyId]),
      pool.query(`SELECT id, filename, file_url, file_type, file_size, uploaded_by, created_at FROM documents WHERE project_id = $1 AND contractor_company_id::text = $2 AND kind <> 'photo' ORDER BY created_at DESC`, [p.id, u.companyId]),
      pool.query(`SELECT r.*, p.name AS project_name FROM contractor_paperwork_requests r JOIN projects p ON p.id = r.project_id WHERE p.id = $1 AND r.fulfilled_at IS NULL AND r.subcontractor_id IN (${SUBS}) ORDER BY r.created_at`, [p.id, u.companyId]),
    ]);
    res.json({
      id: p.id, name: p.name, site: p.location || "", stage: p.project_stage, dueDate: p.due_date, onSiteStart: p.on_site_start, onSiteFinish: p.on_site_finish, lead: p.assignee_name || null,
      devices: devices.rows.map((d) => ({ id: d.id, name: d.name, type: d.type, location: d.location || "", zone: d.zone, status: d.status, photos: signFileUrls(d.installed_photos) })),
      tasks: tasks.rows.map((t) => ({ id: t.id, title: t.title, description: t.description || "", status: t.status, priority: t.priority, dueDate: t.due_date, overdue: t.status !== "complete" && t.overdue === true })),
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), fileType: d.file_type, fileSize: d.file_size, uploadedBy: d.uploaded_by, createdAt: d.created_at })),
      paperworkRequests: asks.rows.map(mapPaperworkRequest),
    });
  } catch (err) {
    sendError(res, err, "Failed to load the project", "GET /portal/contractor/projects/:id");
  }
});

// The company's own device on a project it is assigned to.
async function contractorDevice(req: Request, res: Response): Promise<any | null> {
  const u = who(req);
  const d = (await pool.query(
    `SELECT d.id, d.name, d.status, z.project_id, ${siteLabel("z")} AS zone, p.name AS project_name, p.is_demo FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
     WHERE d.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND d.subcontractor_id IN (${SUBS})`, [req.params.deviceId, u.companyId]
  )).rows[0];
  if (!d) { res.status(404).json({ error: "Device not found" }); return null; }
  return d;
}
const discard = (req: Request) => { if (req.file) fs.promises.unlink(req.file.path).catch(() => {}); };
const DEVICE_STATUS_WORD: Record<string, string> = { pending: "not started", "in-progress": "in progress", complete: "installed" };

// PATCH /api/portal/contractor/devices/:deviceId { status: "pending" | "in-progress" | "complete" } —
// the same status update (and completed_at stamp) as the Installation page. "pending" is Undo.
router.patch("/contractor/devices/:deviceId", onlyRole("contractor"), async (req: Request, res: Response) => {
  try {
    const status = req.body?.status;
    if (!["pending", "in-progress", "complete"].includes(status)) return res.status(400).json({ error: "Status must be pending, in progress or complete" });
    const d = await contractorDevice(req, res);
    if (!d) return;
    if (d.status === status) return res.json({ success: true, status });
    await pool.query(`UPDATE install_devices SET ${SET_INSTALL_STATUS}, updated_at = NOW() WHERE id = $2`, [status, d.id]);
    const actor = await actorOf(who(req));
    await audit(d.project_id, "Installation update", `${d.zone} / ${d.name} marked ${DEVICE_STATUS_WORD[status]} by ${actor}`, who(req), actor);
    res.json({ success: true, status, previous: d.status });
  } catch (err) {
    sendError(res, err, "Failed to update the device", "PATCH /portal/contractor/devices/:deviceId");
  }
});

// POST /api/portal/contractor/devices/:deviceId/photo (multipart "file") — an as-installed photo,
// added to the device in the install tracker.
router.post("/contractor/devices/:deviceId/photo", onlyRole("contractor"), documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    if (!/^image\//.test(req.file.mimetype)) { discard(req); return res.status(400).json({ error: "Upload a photo" }); }
    const d = await contractorDevice(req, res);
    if (!d) { discard(req); return; }
    const u = who(req);
    const actor = await actorOf(u);
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: d.project_id, folder: "Photos" }, req.file.originalname);
    await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, contractor_company_id) VALUES ($1, $2, $3, $4, $5, $6, 'photo', $7)`,
      [d.project_id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, actor, u.companyId]
    );
    await pool.query(`UPDATE install_devices SET installed_photos = COALESCE(installed_photos, '[]'::jsonb) || $1::jsonb, updated_at = NOW() WHERE id = $2`, [JSON.stringify([fileUrl]), d.id]);
    await audit(d.project_id, "Installation update", `Photo added to ${d.zone} / ${d.name} by ${actor}`, u, actor);
    res.status(201).json({ url: signFileUrl(fileUrl) });
  } catch (err) {
    discard(req);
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
      `SELECT t.id, t.title, t.project_id, t.status FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id::text = $1 AND ${ACTIVE}${demoFilter(u)} AND t.subcontractor_id IN (${SUBS})`,
      [req.params.taskId, u.companyId]
    )).rows[0];
    if (!t) return res.status(404).json({ error: "Task not found" });
    const actor = await actorOf(u);
    await pool.query(`UPDATE tasks SET status = $2, completed_at = CASE WHEN $2 = 'complete' THEN COALESCE(completed_at, NOW()) ELSE NULL END, updated_at = NOW() WHERE id = $1`, [t.id, status]);
    await audit(t.project_id, "Task updated", `"${t.title}" set to ${status === "complete" ? "done" : status.replace("-", " ")} by ${actor}`, u, actor);
    await taskStatusChanged(t.id, status, actor, typeof req.body?.notes === "string" ? req.body.notes : null);
    // A repeating task's next one (EEST-019).
    if (status === "complete" && t.status !== "complete") await repeatTask((await pool.query(`SELECT * FROM tasks WHERE id = $1`, [t.id])).rows[0], actor);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to update the task", "PATCH /portal/contractor/tasks/:taskId");
  }
});

// POST /api/portal/contractor/projects/:id/documents (multipart "file", optional "requestId") —
// a photo or PDF for the project. With requestId it answers that paperwork request.
router.post("/contractor/projects/:id/documents", onlyRole("contractor"), documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    if (!/^image\//.test(req.file.mimetype) && req.file.mimetype !== "application/pdf") { discard(req); return res.status(400).json({ error: "Upload a photo or a PDF" }); }
    const p = await contractorProject(req, res, req.params.id);
    if (!p) { discard(req); return; }
    const u = who(req);
    const requestId = typeof req.body?.requestId === "string" && req.body.requestId ? req.body.requestId : null;
    const ask = requestId
      ? (await pool.query(`SELECT r.id, r.title FROM contractor_paperwork_requests r JOIN projects p ON p.id = r.project_id WHERE r.id::text = $1 AND p.id = $3 AND r.fulfilled_at IS NULL AND r.subcontractor_id IN (${SUBS})`, [requestId, u.companyId, p.id])).rows[0]
      : null;
    if (requestId && !ask) { discard(req); return res.status(404).json({ error: "That request was already answered or withdrawn" }); }
    const actor = await actorOf(u);
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: p.id, folder: "Documents" }, req.file.originalname);
    const row = (await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, contractor_company_id) VALUES ($1, $2, $3, $4, $5, $6, 'file', $7) RETURNING *`,
      [p.id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, actor, u.companyId]
    )).rows[0];
    if (ask) await pool.query(`UPDATE contractor_paperwork_requests SET fulfilled_at = NOW(), document_id = $2 WHERE id = $1`, [ask.id, row.id]);
    await audit(p.id, "Document uploaded", `${actor} uploaded ${req.file.originalname}${ask ? ` for "${ask.title}"` : ""}`, u, actor);
    res.status(201).json({ id: row.id, filename: row.filename, fileUrl: signFileUrl(row.file_url, row.filename), fileType: row.file_type, fileSize: row.file_size, uploadedBy: row.uploaded_by, createdAt: row.created_at });
  } catch (err) {
    discard(req);
    sendError(res, err, "Failed to upload", "POST /portal/contractor/projects/:id/documents");
  }
});

// ── Your team (Item D) ─────────────────────────────────────────────────────
// The company's main contact adds and removes the company's own people (named people only). Removing
// someone signs them out at once. Nobody else at the company sees these routes.
const mainContactOnly = (req: Request, res: Response, next: NextFunction) =>
  who(req)?.role === "contractor" && who(req)?.isMainContact ? next() : res.status(403).json({ error: "Only your company's main contact can manage its people" });
const mapTeamMember = (m: any) => ({ id: m.id, name: m.name || "", email: m.email, isMainContact: m.is_main_contact === true, lastLogin: m.last_login || null, invitedAt: m.invited_at || null });

router.get("/team", mainContactOnly, async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `SELECT id, name, email, is_main_contact, last_login, invited_at FROM external_users WHERE contractor_company_id::text = $1 AND role = 'contractor' AND active ORDER BY is_main_contact DESC, lower(coalesce(name, email))`,
      [who(req).companyId]
    )).rows;
    res.json(rows.map(mapTeamMember));
  } catch (err) {
    sendError(res, err, "Failed to load your team", "GET /portal/team");
  }
});

// POST /api/portal/team { name, email } — gives a colleague access and emails them an invite.
router.post("/team", mainContactOnly, async (req: Request, res: Response) => {
  try {
    const u = who(req);
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 120) : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!name) return res.status(400).json({ error: "Enter their name" });
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
    const company = await companyFor("contractor", u.companyId);
    if (!company) return res.status(403).json({ error: "Your company no longer has access" });
    // Only addresses at the company's own email domains (EEST-025); E-Tech approves anyone else.
    if (!domainAllowed(email, company.domains)) return res.status(400).json({ error: company.domains.length ? `Only addresses at ${company.domains.join(" or ")} can be added here. For anyone else, ask your E-Tech contact.` : "Ask your E-Tech contact to add them." });
    const existing = (await pool.query(`SELECT id, contractor_company_id, active FROM external_users WHERE lower(email) = $1`, [email])).rows[0];
    if (existing && String(existing.contractor_company_id) !== String(u.companyId)) return res.status(409).json({ error: "That address can't be added here. Ask your E-Tech contact for help." });
    if (existing?.active) return res.status(409).json({ error: "They already have access" });
    const invitedBy = `${u.name} (${company.name})`;
    const row = existing
      ? (await pool.query(`UPDATE external_users SET active = TRUE, name = $2, invited_by = $3, invited_at = NOW(), needs_access_review = FALSE WHERE id = $1 RETURNING *`, [existing.id, name, invitedBy])).rows[0]
      : (await pool.query(
          `INSERT INTO external_users (email, name, role, contractor_company_id, invited_by, invited_at, needs_access_review) VALUES ($1, $2, 'contractor', $3, $4, NOW(), FALSE) RETURNING *`,
          [email, name, u.companyId, invitedBy]
        )).rows[0];
    const emailed = await sendInvite({ email, name }, company.name, u.name, { fromCompany: true });
    res.status(201).json({ ...mapTeamMember(row), emailed });
  } catch (err) {
    sendError(res, err, "Failed to add them", "POST /portal/team");
  }
});

// DELETE /api/portal/team/:userId — removes a colleague's access (not your own, not the main contact).
router.delete("/team/:userId", mainContactOnly, async (req: Request, res: Response) => {
  try {
    const u = who(req);
    if (req.params.userId === String(u.extUserId)) return res.status(400).json({ error: "You can't remove yourself" });
    const row = (await pool.query(
      `UPDATE external_users SET active = FALSE, needs_access_review = FALSE, outside_approved_by = NULL, outside_approved_at = NULL WHERE id::text = $1 AND contractor_company_id::text = $2 AND role = 'contractor' AND active AND NOT is_main_contact RETURNING id`,
      [req.params.userId, u.companyId]
    )).rows[0];
    if (!row) return res.status(404).json({ error: "Person not found" });
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to remove them", "DELETE /portal/team/:userId");
  }
});

export default router;
