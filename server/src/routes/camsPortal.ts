import { Router, Request, Response, NextFunction } from "express";
import pool from "../db";
import { checkIntegrationKey } from "../lib/integrationKey";
import { DecisionError, NOT_SUPPORT, approvalInputError, clientProcurement, decideChangeOrder, progressFor } from "../lib/clientProjects";
import { teamCard } from "../lib/portal";
import { signFileUrl } from "../lib/uploads";
import { todayISO } from "../lib/procurement";
import { AnswerError, recordSiteAccess, recordVisitAnswer, upcomingInstalls } from "../lib/clientAnswers";
import { AttachmentError, checkClientAttachment, clientCostOf, saveClientAttachment, sharedCoDocs } from "../lib/changeOrderFiles";

// One client portal (INT-5): CAMS is the client portal, and these are the routes its server calls,
// with the shared X-Integration-Key, to show a linked client's EEST projects. CAMS checks the
// signed-in user belongs to the client before every call. The same rules as the EEST portal: no
// prices, costs, quotes, margins, suppliers, PO numbers, tracking or internal notes.
const router = Router();
const keyed = (req: Request, res: Response, next: NextFunction) => { if (checkIntegrationKey(req, res)) next(); };

const STAGES = ["planning", "procurement", "installation", "commissioning", "handover"] as const;
const STAGE_LABELS: Record<string, string> = { planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning", handover: "Handover", complete: "Complete", support: "Support" };
const day = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : null);
// Support items (service requests, maintenance visits: the Support stage or a support type) aren't
// client projects (EEST-021); they reach the client as service requests and visits instead.
const PROJECTS = `p.deleted_at IS NULL AND p.pipeline_type = 'project' AND ${NOT_SUPPORT} AND NOT COALESCE(p.is_demo, FALSE)`;
// With ?demo=1 (the client's demo switch is on in CAMS, FEAT-007) the client's demo projects are
// included too, tagged isDemo (EEST-016).
const projectsWhere = (req: Request) => (req.query.demo === "1" ? `p.deleted_at IS NULL AND p.pipeline_type = 'project' AND ${NOT_SUPPORT}` : PROJECTS);

async function clientOf(req: Request, res: Response) {
  const c = (await pool.query(`SELECT id, name FROM clients WHERE id::text = $1 AND NOT archived`, [req.params.clientId])).rows[0];
  if (!c) res.status(404).json({ error: "Client not found" });
  return c || null;
}

// A stage that isn't on the client timeline maps to the nearest one.
const timelineStage = (s: string | null) => (s === "complete" ? "handover" : (STAGES as readonly string[]).includes(s || "") ? s! : "planning");

// Stage timeline from the project's stage history: each finished stage is dated when the next one
// began, the current one is in progress, and Handover is planned for the target date.
function timeline(p: any) {
  const current = timelineStage(p.project_stage);
  const ci = STAGES.indexOf(current as any);
  const entered: Record<string, string> = {};
  for (const h of Array.isArray(p.stage_history) ? p.stage_history : []) {
    const s = h?.stage === "complete" ? "handover" : h?.stage;
    if ((STAGES as readonly string[]).includes(s) && h?.date) entered[s] = String(h.date).slice(0, 10);
  }
  return STAGES.map((s, i) => {
    if (p.project_stage === "complete") return { key: s, label: STAGE_LABELS[s], state: "done", date: i < 4 ? (entered[STAGES[i + 1]] || null) : (day(p.completed_at) || entered.handover || null) };
    if (i < ci) return { key: s, label: STAGE_LABELS[s], state: "done", date: STAGES.slice(i + 1).map((n) => entered[n]).find(Boolean) || null };
    if (i === ci) return { key: s, label: STAGE_LABELS[s], state: "current", date: entered[s] || null };
    return { key: s, label: STAGE_LABELS[s], state: "upcoming", date: s === "handover" ? day(p.due_date) : null };
  });
}

// GET /api/integrations/cams/client/:clientId/projects — the client's projects (Projects pipeline,
// including Support items and completed ones), what's waiting on the client, booked maintenance
// visits and equipment arriving. For the CAMS Projects list and client dashboard.
router.get("/client/:clientId/projects", keyed, async (req: Request, res: Response) => {
  try {
    const c = await clientOf(req, res);
    if (!c) return;
    const rows = (await pool.query(
      `SELECT p.id, p.name, p.project_stage, p.due_date, p.created_at, p.completed_at, COALESCE(s.name, p.location, '') AS site, s.cams_zone_id, p.is_demo
       FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
       WHERE p.client_id = $1 AND ${projectsWhere(req)} ORDER BY (p.project_stage = 'complete'), (p.project_stage = 'support'), p.updated_at DESC`, [c.id])).rows;
    const ids = rows.map((r) => r.id);
    const [progress, orders, waiting, visits, installs] = await Promise.all([
      progressFor(ids),
      clientProcurement(ids),
      ids.length ? pool.query(
        `SELECT co.id, co.project_id, co.title, co.description, co.show_cost_to_client, co.cost_impact, COALESCE(co.submitted_at, co.updated_at) AS sent FROM change_orders co
         WHERE co.project_id = ANY($1::uuid[]) AND co.status = 'submitted' ORDER BY sent`, [ids]) : Promise.resolve({ rows: [] as any[] }),
      pool.query(
        `SELECT t.id, t.title, t.due_date, (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = t.id AND mi.serviced_at IS NULL)::int AS devices
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE p.client_id = $1 AND p.deleted_at IS NULL AND t.maintenance_key IS NOT NULL AND t.status <> 'complete' ORDER BY t.due_date NULLS LAST`, [c.id]),
      upcomingInstalls(c.id),
    ]);
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const waitingDocs = await sharedCoDocs(waiting.rows.map((w) => w.id));
    const open = orders.filter((o) => !["received", "on_site"].includes(o.stage));
    res.json({
      client: { id: c.id, name: c.name },
      projects: rows.map((r) => {
        const zones = progress.get(r.id)?.zones || [];
        const devices = zones.reduce((s, z) => s + z.devices, 0), installed = zones.reduce((s, z) => s + z.installed, 0);
        const arriving = open.filter((o) => o.projectId === r.id && o.expectedArrival).sort((a, b) => a.expectedArrival!.localeCompare(b.expectedArrival!))[0];
        return {
          id: r.id, name: r.name, site: r.site, camsZoneId: r.cams_zone_id ?? null, ...(r.is_demo ? { isDemo: true } : {}), stage: r.project_stage || "planning", stageLabel: STAGE_LABELS[r.project_stage || "planning"] || r.project_stage,
          devices, installed, dueDate: day(r.due_date), startedAt: day(r.created_at), completed: r.project_stage === "complete", completedAt: day(r.completed_at),
          waiting: waiting.rows.filter((w) => w.project_id === r.id).length,
          equipment: arriving ? { expectedArrival: arriving.expectedArrival, late: arriving.late } : open.some((o) => o.projectId === r.id) ? { expectedArrival: null, late: false } : null,
        };
      }),
      // clientCost only when an admin chose to show it (EEST-020); the change order's shared files.
      attention: waiting.rows.map((w) => ({ projectId: w.project_id, projectName: names.get(w.project_id), id: w.id, title: w.title, description: w.description || "", sentAt: w.sent, ...(clientCostOf(w) !== null ? { clientCost: clientCostOf(w) } : {}), documents: waitingDocs.get(w.id) || [] })),
      visits: visits.rows.map((v) => ({ id: v.id, site: String(v.title || "").replace(/^Maintenance visit:\s*/i, ""), dueDate: day(v.due_date), devices: v.devices })),
      arrivals: open.filter((o) => o.expectedArrival).map((o) => ({ projectId: o.projectId, projectName: names.get(o.projectId), expectedArrival: o.expectedArrival, late: o.late, items: (o.items as any[]).length })),
      // Installations starting within 7 days, for "please confirm we'll have access" (FEAT-006).
      installs,
    });
  } catch (err) {
    console.error("GET /integrations/cams/client/:id/projects error:", err);
    res.status(500).json({ error: "Failed to load projects" });
  }
});

async function projectOf(req: Request, res: Response, clientId: string) {
  const p = (await pool.query(
    `SELECT p.*, COALESCE(s.name, p.location, '') AS site, s.cams_zone_id FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
     WHERE p.id::text = $1 AND p.client_id = $2 AND ${projectsWhere(req)}`, [req.params.projectId, clientId])).rows[0];
  if (!p) res.status(404).json({ error: "Project not found" });
  return p || null;
}

// GET /api/integrations/cams/client/:clientId/projects/:projectId — one project for the CAMS
// project page: timeline, change orders, installation by area, equipment orders, what's next,
// shared documents and the team.
router.get("/client/:clientId/projects/:projectId", keyed, async (req: Request, res: Response) => {
  try {
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    const [progress, orders, cos, docs, srTasks, team] = await Promise.all([
      progressFor([p.id]),
      clientProcurement([p.id]),
      pool.query(
        `SELECT co.id, co.title, co.description, co.status, co.created_at, co.updated_at, co.submitted_at, co.client_decision_note, co.show_cost_to_client, co.cost_impact, co.client_cost_shown, co.client_cost_seen, a.signer_name, a.approved_at
         FROM change_orders co LEFT JOIN approvals a ON a.target_type = 'change_order' AND a.target_id = co.id
         WHERE co.project_id = $1 AND co.status <> 'draft' ORDER BY (co.status = 'submitted') DESC, co.created_at DESC`, [p.id]),
      pool.query(`SELECT id, filename, file_type, file_size, created_at FROM documents WHERE project_id = $1 AND shared_with_client AND kind NOT IN ('photo', 'change_order') ORDER BY created_at DESC`, [p.id]),
      // The client's own CAMS requests on a Support item.
      pool.query(`SELECT title, due_date, created_at FROM tasks WHERE project_id = $1 AND cams_request_id IS NOT NULL AND status <> 'complete' ORDER BY due_date NULLS LAST, created_at`, [p.id]),
      teamCard(p.client_id, p.assignee_name),
    ]);
    const coDocs = await sharedCoDocs(cos.rows.map((co) => co.id));
    const prog = progress.get(p.id) || { zones: [], percent: 0 };
    const devices = prog.zones.reduce((s, z) => s + z.devices, 0), installed = prog.zones.reduce((s, z) => s + z.installed, 0);
    // What's next: equipment arriving, the client's open requests and the handover target.
    const today = todayISO();
    const next: { title: string; date: string | null }[] = [
      ...orders.filter((o) => !["received", "on_site"].includes(o.stage) && o.expectedArrival).map((o) => ({ title: `Equipment arriving (${(o.items as any[]).length} item${(o.items as any[]).length === 1 ? "" : "s"})`, date: o.expectedArrival })),
      ...srTasks.rows.map((t) => ({ title: t.title, date: day(t.due_date) })),
      ...(p.project_stage !== "complete" && p.project_stage !== "support" && p.due_date ? [{ title: "Handover", date: day(p.due_date) }] : []),
    ].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
    res.json({
      id: p.id, name: p.name, site: p.site, camsZoneId: p.cams_zone_id ?? null, stage: p.project_stage || "planning", stageLabel: STAGE_LABELS[p.project_stage || "planning"] || p.project_stage,
      startedAt: day(p.created_at), dueDate: day(p.due_date), completedAt: day(p.completed_at), today,
      timeline: p.project_stage === "support" ? [] : timeline(p),
      progress: { percent: prog.percent, devices, installed, areas: prog.zones.map((z) => ({ name: z.name, devices: z.devices, installed: z.installed })) },
      changeOrders: cos.rows.map((co) => ({
        id: co.id, title: co.title, description: co.description || "", status: co.status, sentAt: co.submitted_at || co.created_at,
        decidedAt: co.status === "submitted" ? null : co.approved_at || co.updated_at, signerName: co.signer_name || undefined, note: co.client_decision_note || undefined,
        // EEST-020: the cost only when shown to the client — while waiting, the current one; once
        // decided, the amount they saw then. Never otherwise.
        ...(co.status === "submitted" ? (clientCostOf(co) !== null ? { clientCost: clientCostOf(co) } : {}) : co.client_cost_shown ? { clientCost: Number(co.client_cost_seen) } : {}),
        documents: coDocs.get(co.id) || [],
      })),
      procurement: orders.map(({ projectId: _p, ...o }) => o),
      next: next.slice(0, 3),
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileType: d.file_type, fileSize: d.file_size, createdAt: d.created_at })),
      team,
    });
  } catch (err) {
    console.error("GET /integrations/cams/client/:id/projects/:id error:", err);
    res.status(500).json({ error: "Failed to load the project" });
  }
});

// POST /api/integrations/cams/client/:clientId/projects/:projectId/change-orders/:coId/decision
// { decision: approve|decline, signerName, signature, note, user: { name, email } } — a CAMS client
// admin's decision, recorded as the EEST portal records one, audited as "<name> (via CAMS)".
router.post("/client/:clientId/projects/:projectId/change-orders/:coId/decision", keyed, async (req: Request, res: Response) => {
  const { decision, signerName, signature, note, user, costSeen, attachment } = req.body || {};
  if (decision !== "approve" && decision !== "decline") return res.status(400).json({ error: "decision must be approve or decline" });
  const email = typeof user?.email === "string" ? user.email.trim().slice(0, 200) : "";
  const name = typeof user?.name === "string" && user.name.trim() ? user.name.trim().slice(0, 120) : email;
  if (!email) return res.status(400).json({ error: "user.email is required" });
  if (decision === "approve") {
    const bad = approvalInputError(signerName, signature);
    if (bad) return res.status(400).json({ error: bad });
  }
  if (costSeen !== undefined && costSeen !== null && (typeof costSeen !== "number" || !Number.isFinite(costSeen))) return res.status(400).json({ error: "costSeen must be a number or null" });
  try {
    // An optional file the client attached (EEST-020), checked before anything is recorded.
    const file = checkClientAttachment(attachment);
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    await decideChangeOrder({ project: p, coId: req.params.coId, approve: decision === "approve", signerName, signature, note, name, email, ip: null, userAgent: "CAMS", via: "CAMS", costSeen: costSeen ?? null });
    if (file) await saveClientAttachment(p, req.params.coId, file, { name, email }).catch((err) => console.error("Saving the client's change order attachment failed:", err));
    res.json({ success: true });
  } catch (err) {
    if (err instanceof DecisionError || err instanceof AttachmentError) return res.status(err.status).json({ error: err.message });
    console.error("POST /integrations/cams/client/.../decision error:", err);
    res.status(500).json({ error: "Failed to record the decision" });
  }
});

// The CAMS user answering: { name, email }.
function camsUser(req: Request, res: Response) {
  const u = req.body?.user;
  const email = typeof u?.email === "string" ? u.email.trim().slice(0, 200) : "";
  const name = typeof u?.name === "string" && u.name.trim() ? u.name.trim().slice(0, 120) : email;
  if (!email) { res.status(400).json({ error: "user.email is required" }); return null; }
  return { name, email };
}

// POST /api/integrations/cams/client/:clientId/visits/:taskId/answer { answer: confirm|suggest, date,
// note, user } — the client confirmed a booked maintenance visit or suggested another date (FEAT-006).
router.post("/client/:clientId/visits/:taskId/answer", keyed, async (req: Request, res: Response) => {
  try {
    const user = camsUser(req, res);
    if (!user) return;
    const c = await clientOf(req, res);
    if (!c) return;
    res.json({ answer: await recordVisitAnswer(c.id, req.params.taskId, req.body, user) });
  } catch (err) {
    if (err instanceof AnswerError) return res.status(err.status).json({ error: err.message });
    console.error("POST /integrations/cams/client/.../visits/.../answer error:", err);
    res.status(500).json({ error: "Failed to record the answer" });
  }
});

// POST /api/integrations/cams/client/:clientId/projects/:projectId/site-access { answer: confirm|problem,
// note, user } — site access for an installation starting soon (FEAT-006). Emails the project lead.
router.post("/client/:clientId/projects/:projectId/site-access", keyed, async (req: Request, res: Response) => {
  try {
    const user = camsUser(req, res);
    if (!user) return;
    const c = await clientOf(req, res);
    if (!c) return;
    res.json({ answer: await recordSiteAccess(c.id, req.params.projectId, req.body, user) });
  } catch (err) {
    if (err instanceof AnswerError) return res.status(err.status).json({ error: err.message });
    console.error("POST /integrations/cams/client/.../site-access error:", err);
    res.status(500).json({ error: "Failed to record the answer" });
  }
});

// GET /api/integrations/cams/client/:clientId/projects/:projectId/documents/:docId — a shared
// document's short-lived signed link (relative to EEST when the file is stored by EEST).
router.get("/client/:clientId/projects/:projectId/documents/:docId", keyed, async (req: Request, res: Response) => {
  try {
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    const d = (await pool.query(`SELECT filename, file_url FROM documents WHERE id::text = $1 AND project_id = $2 AND shared_with_client AND kind <> 'photo'`, [req.params.docId, p.id])).rows[0];
    if (!d) return res.status(404).json({ error: "Document not found" });
    res.json({ filename: d.filename, url: signFileUrl(d.file_url) });
  } catch (err) {
    console.error("GET /integrations/cams/client/.../documents error:", err);
    res.status(500).json({ error: "Failed to open the document" });
  }
});

export default router;
