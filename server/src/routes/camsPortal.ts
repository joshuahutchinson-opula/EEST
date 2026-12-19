import { Router, Request, Response, NextFunction } from "express";
import pool from "../db";
import { checkIntegrationKey } from "../lib/integrationKey";
import { DecisionError, NOT_SUPPORT, approvalInputError, clientProcurement, decideChangeOrder, progressFor } from "../lib/clientProjects";
import { teamCard } from "../lib/portal";
import { signFileUrl } from "../lib/uploads";
import { todayISO } from "../lib/procurement";
import { PO_STAGES, stageIndex, type PoStage } from "../lib/procurementMath";
import { siteLabel } from "../lib/installSites";
import { clientConstraintsFor, saveConstraintFile } from "../lib/constraints";
import { clientHandover, handoverFileUrl } from "../lib/handoverPack";
import { notifyAdmins, notifyTeamMembers } from "../lib/notify";
import { projectLink } from "../lib/links";
import { AnswerError, recordSiteAccess, recordVisitAnswer, upcomingInstalls } from "../lib/clientAnswers";
import { AttachmentError, checkClientAttachment, clientCostOf, saveClientAttachment, sharedCoDocs } from "../lib/changeOrderFiles";
import { arrivalWhat, projectViews } from "../lib/clientProjectView";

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
    const [progress, orders, waiting, visits, installs, constraints, views] = await Promise.all([
      progressFor(ids),
      clientProcurement(ids),
      ids.length ? pool.query(
        `SELECT co.id, co.project_id, co.title, co.description, co.show_cost_to_client, co.cost_impact, COALESCE(co.submitted_at, co.updated_at) AS sent,
                GREATEST(co.reminder_3_sent_at, co.reminder_7_sent_at) AS reminded FROM change_orders co
         WHERE co.project_id = ANY($1::uuid[]) AND co.status = 'submitted' ORDER BY sent`, [ids]) : Promise.resolve({ rows: [] as any[] }),
      pool.query(
        `SELECT t.id, t.title, t.due_date, (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = t.id AND mi.serviced_at IS NULL)::int AS devices
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE p.client_id = $1 AND p.deleted_at IS NULL AND t.maintenance_key IS NOT NULL AND t.status <> 'complete' ORDER BY t.due_date NULLS LAST`, [c.id]),
      upcomingInstalls(c.id),
      clientConstraintsFor(ids),
      projectViews(ids),
    ]);
    // INT-23: completed projects whose Handover Pack is out, for the Completed rows' download.
    const packs = new Map(await Promise.all(rows.filter((r) => r.project_stage === "complete").map(async (r) => [r.id, await clientHandover(r.id)] as const)));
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
          // INT-23: its sites, devices delivered and arriving (counts and dates only), and Next on site.
          ...(() => { const v = views.get(r.id); return v ? { sites: v.sites, delivery: { ...v.devices, arriving: v.devices.arriving.map(({ date, count }) => ({ date, count })) }, deliveryBySite: v.bySite, nextOnSite: v.nextOnSite } : {}; })(),
          ...(packs.get(r.id) ? { handover: { camsZoneIds: packs.get(r.id)!.camsZoneIds, allSitesLinked: packs.get(r.id)!.allSitesLinked } } : {}),
        };
      }),
      // clientCost only when an admin chose to show it (EEST-020); the change order's shared files.
      attention: waiting.rows.map((w) => ({ projectId: w.project_id, projectName: names.get(w.project_id), id: w.id, title: w.title, description: w.description || "", sentAt: w.sent, remindedAt: w.reminded || null, ...(clientCostOf(w) !== null ? { clientCost: clientCostOf(w) } : {}), documents: waitingDocs.get(w.id) || [] })),
      visits: visits.rows.map((v) => ({ id: v.id, site: String(v.title || "").replace(/^Maintenance visit:\s*/i, ""), dueDate: day(v.due_date), devices: v.devices })),
      arrivals: open.filter((o) => o.expectedArrival).map((o) => ({ projectId: o.projectId, projectName: names.get(o.projectId), expectedArrival: o.expectedArrival, late: o.late, items: (o.items as any[]).length })),
      // Installations starting within 7 days, for "please confirm we'll have access" (FEAT-006).
      installs,
      // INT-13: what E-Tech needs from the client, for Needs your attention (open and arranged).
      needs: constraints.filter((k) => k.needsFromYou).map((k) => ({ ...k, projectName: names.get(k.projectId) })),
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
    const [progress, orders, cos, docs, srTasks, team, assets, clientOrderList, constraints, installs, handover, views] = await Promise.all([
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
      clientAssets(p.id),
      clientOrders(req, c.id, p.id),
      clientConstraintsFor([p.id]),
      upcomingInstalls(c.id),
      // INT-14: the Handover Pack, once built and released (complete projects).
      p.project_stage === "complete" ? clientHandover(p.id) : Promise.resolve(null),
      projectViews([p.id]),
    ]);
    const view = views.get(p.id)!;
    const coDocs = await sharedCoDocs(cos.rows.map((co) => co.id));
    const prog = progress.get(p.id) || { zones: [], percent: 0 };
    const devices = prog.zones.reduce((s, z) => s + z.devices, 0), installed = prog.zones.reduce((s, z) => s + z.installed, 0);
    // What's next: equipment arriving, the client's open requests and the handover target.
    const today = todayISO();
    const next: { title: string; date: string | null; constraintId?: string }[] = [
      ...orders.filter((o) => !["received", "on_site"].includes(o.stage) && o.expectedArrival).map((o) => ({ title: `Equipment arriving (${(o.items as any[]).length} item${(o.items as any[]).length === 1 ? "" : "s"})`, date: o.expectedArrival })),
      ...srTasks.rows.map((t) => ({ title: t.title, date: day(t.due_date) })),
      ...(p.project_stage !== "complete" && p.project_stage !== "support" && p.due_date ? [{ title: "Handover", date: day(p.due_date) }] : []),
      // INT-13: on-site dates and what's needed from the client, by when.
      ...installs.filter((i) => i.projectId === p.id).map((i) => ({ title: "Installation on site", date: i.startDate })),
      ...constraints.filter((k) => k.needsFromYou && k.status === "open" && k.neededBy).map((k) => ({ title: `Needed from you: ${k.title}`, date: k.neededBy, constraintId: k.id })),
    ].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
    // INT-23: Coming up — devices arriving, E-Tech on site and what's needed from the client, future
    // dates only.
    const comingUp = [
      ...view.devices.arriving.map((a) => ({ date: a.date, kind: "devices", title: "Devices arrive", detail: `${a.count} device${a.count === 1 ? "" : "s"} · ${arrivalWhat(a.names)}` })),
      ...(view.nextOnSite ? [{ date: view.nextOnSite.date, kind: "on_site", title: "E-Tech on site", detail: view.nextOnSite.what }] : []),
      ...constraints.filter((k) => k.needsFromYou && k.status === "open" && k.neededBy && k.neededBy >= today).map((k) => ({ date: k.neededBy as string, kind: "needed", title: `${k.title} needed`, detail: `${k.site ? `${k.site}, ` : ""}from you`, constraintId: k.id })),
      ...srTasks.rows.filter((t) => day(t.due_date) && day(t.due_date)! >= today).map((t) => ({ date: day(t.due_date) as string, kind: "request", title: t.title, detail: "" })),
      ...(p.project_stage !== "complete" && p.project_stage !== "support" && p.due_date && day(p.due_date)! >= today ? [{ date: day(p.due_date) as string, kind: "handover", title: "Handover planned", detail: "" }] : []),
    ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6);
    // Sites where installation waits on something from the client.
    const blocked = constraints.filter((k) => k.needsFromYou && k.status === "open" && k.blocksWork);
    // INT-13: % installed per site (installed or in CAMS), from the devices.
    const siteRows = new Map<string, { name: string; camsZoneId: number | null; devices: number; installed: number }>();
    for (const a of assets) {
      const k = `${a.site}|${a.camsZoneId ?? ""}`;
      const r = siteRows.get(k) || { name: a.site, camsZoneId: a.camsZoneId, devices: 0, installed: 0 };
      r.devices++; if (a.status === "installed" || a.status === "in_cams") r.installed++;
      siteRows.set(k, r);
    }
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
      next: next.slice(0, 5),
      // INT-13: devices by site with their status, each site's progress, this project's orders in the
      // client widget's shape, and its constraints shown to the client.
      sites: [...siteRows.values()].map((r) => {
        const waits = blocked.filter((k) => (k.site && k.site === r.name) || (k.camsZoneId != null && k.camsZoneId === r.camsZoneId));
        return { ...r, percent: r.devices ? Math.round((r.installed / r.devices) * 100) : 0, ...(waits.length ? { blockedBy: waits.map((k) => k.title) } : {}) };
      }),
      // INT-23: devices by delivery step, when the rest arrive, Next on site and Coming up; each
      // device's expected arrival, and whether it waits on the client.
      delivery: view.devices, nextOnSite: view.nextOnSite, comingUp, siteNames: view.sites,
      assets: assets.map((a) => {
        const info = view.deviceInfo.get(a.id);
        const waiting = a.status !== "installed" && a.status !== "in_cams" && blocked.some((k) => (k.site && k.site === a.site) || (k.camsZoneId != null && k.camsZoneId === a.camsZoneId));
        return { ...a, orderStep: info?.step ?? null, ...(info?.arrives ? { arrives: info.arrives } : {}), ...(waiting ? { waitingOnYou: true } : {}) };
      }),
      orders: clientOrderList.orders,
      constraints,
      documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileType: d.file_type, fileSize: d.file_size, createdAt: d.created_at })),
      ...(handover ? { handover } : {}),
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

// INT-13: the project's devices for the client, by site: name, type, model, manufacturer and where
// each is (Planned · Ordered · Delivered · Installed · In CAMS), with its CAMS record once it's there.
// Nothing else from the device (no serial, IP, MAC, logins, notes or who installed it).
const DEVICE_TYPE_LABEL: Record<string, string> = { camera: "Camera", access: "Access", nvr: "Recorder", door: "Door", panel: "Panel", power: "Power", server: "Server", intercom: "Intercom", software: "Software" };
const ASSET_STATUS_LABEL = { planned: "Planned", ordered: "Ordered", delivered: "Delivered", installed: "Installed", in_cams: "In CAMS" } as const;
async function clientAssets(projectId: string) {
  const rows = (await pool.query(
    `SELECT d.id, d.name, d.type, d.status, d.completed_at, d.cams_sent_at, d.cams_asset_type, d.cams_asset_id, ${siteLabel("z")} AS site, s.cams_zone_id,
       dv.model, dv.manufacturer,
       (SELECT MAX(CASE WHEN po.stage IN ('received', 'on_site') OR i.received_at IS NOT NULL THEN 2 ELSE 1 END)
          FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.order_id WHERE d.project_asset_id IS NOT NULL AND i.project_asset_id = d.project_asset_id) AS ordered
     FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN client_sites s ON s.id = z.site_id
     LEFT JOIN project_assets pa ON pa.id = d.project_asset_id LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref
     WHERE z.project_id = $1
     ORDER BY z.sort_order NULLS LAST, z.name, regexp_replace(d.name, ' #[0-9]+$', ''), NULLIF(substring(d.name from '#([0-9]+)$'), '')::int NULLS FIRST, d.id`, [projectId])).rows;
  return rows.map((d) => {
    const inCams = !!d.cams_sent_at && d.cams_asset_id != null && !!d.cams_asset_type;
    const status: keyof typeof ASSET_STATUS_LABEL = inCams ? "in_cams" : d.status === "complete" ? "installed" : d.ordered === 2 ? "delivered" : d.ordered === 1 ? "ordered" : "planned";
    return {
      id: d.id as string, name: d.name as string, type: DEVICE_TYPE_LABEL[d.type] || (d.type ? String(d.type) : "Device"),
      model: (d.model || null) as string | null, manufacturer: (d.manufacturer || null) as string | null,
      status, statusLabel: ASSET_STATUS_LABEL[status], installedAt: d.status === "complete" || inCams ? day(d.completed_at) : null,
      site: d.site as string, camsZoneId: (d.cams_zone_id ?? null) as number | null,
      ...(inCams ? { camsAsset: { type: String(d.cams_asset_type), id: Number(d.cams_asset_id) } } : {}),
    };
  });
}

// The constraint a client may act on: shown to them, needed from them and not resolved.
async function clientConstraintOf(req: Request, res: Response, projectId: string) {
  const k = (await pool.query(`SELECT * FROM project_constraints WHERE id::text = $1 AND project_id = $2 AND show_to_client AND needed_from = 'client' AND status <> 'resolved'`, [req.params.constraintId, projectId])).rows[0];
  if (!k) res.status(404).json({ error: "This request isn't open any more" });
  return k || null;
}

// POST /api/integrations/cams/client/:clientId/projects/:projectId/constraints/:constraintId/arranged
// { note?, date?, attachment?, user } — the client says it's arranged (INT-13). Staff resolve it.
router.post("/client/:clientId/projects/:projectId/constraints/:constraintId/arranged", keyed, async (req: Request, res: Response) => {
  try {
    const user = camsUser(req, res);
    if (!user) return;
    const file = checkClientAttachment(req.body?.attachment);
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    const k = await clientConstraintOf(req, res, p.id);
    if (!k) return;
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 2000) : null;
    const date = typeof req.body?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date : null;
    await pool.query(
      `UPDATE project_constraints SET status = 'arranged', arranged_note = $2, arranged_date = $3, arranged_by = $4, arranged_by_email = $5, arranged_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [k.id, note, date, user.name, user.email]);
    if (file) await saveConstraintFile(p.id, k, file, user).catch((err) => console.error("Saving the client's constraint file failed:", err));
    const details = `${user.name} (${user.email}) marked "${k.title}" arranged in CAMS${date ? ` for ${date}` : ""}.${note ? ` Note: ${note}` : ""}${file ? ` Attached ${file.filename}.` : ""}`;
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Constraint', $2, $3, $4)`, [p.id, details, `${user.name} (via CAMS)`, user.email]);
    const n = { type: "client-constraint", title: `Client arranged: ${k.title}`, details, projectId: p.id, link: projectLink(p.id) };
    await notifyAdmins(n);
    await notifyTeamMembers([p.assignee_name], n);
    res.json({ success: true });
  } catch (err) {
    if (err instanceof AttachmentError) return res.status(err.status).json({ error: err.message });
    console.error("POST /integrations/cams/client/.../constraints/.../arranged error:", err);
    res.status(500).json({ error: "Failed to record it" });
  }
});

// POST .../constraints/:constraintId/question { question, user } — the client asks E-Tech about it:
// on the project's log and to the admins and the project lead.
router.post("/client/:clientId/projects/:projectId/constraints/:constraintId/question", keyed, async (req: Request, res: Response) => {
  try {
    const user = camsUser(req, res);
    if (!user) return;
    const q = typeof req.body?.question === "string" ? req.body.question.trim().slice(0, 2000) : "";
    if (!q) return res.status(400).json({ error: "Type your question" });
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    const k = await clientConstraintOf(req, res, p.id);
    if (!k) return;
    const details = `${user.name} (${user.email}) asked about "${k.title}" in CAMS: ${q}`;
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Client question', $2, $3, $4)`, [p.id, details, `${user.name} (via CAMS)`, user.email]);
    const n = { type: "client-constraint", title: `Client question: ${k.title}`, details, projectId: p.id, link: projectLink(p.id) };
    await notifyAdmins(n);
    await notifyTeamMembers([p.assignee_name], n);
    res.json({ success: true });
  } catch (err) {
    console.error("POST /integrations/cams/client/.../constraints/.../question error:", err);
    res.status(500).json({ error: "Failed to send the question" });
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
    res.json({ filename: d.filename, url: signFileUrl(d.file_url, d.filename) });
  } catch (err) {
    console.error("GET /integrations/cams/client/.../documents error:", err);
    res.status(500).json({ error: "Failed to open the document" });
  }
});

// GET /api/integrations/cams/client/:clientId/projects/:projectId/handover/pdf|zip[?file=<key>] —
// INT-14: a short-lived signed link to the released Handover Pack: one of its PDFs (the Project
// overview, or a system's by key; INT-19) or the ZIP of them all. CAMS checks the user may see its sites.
router.get("/client/:clientId/projects/:projectId/handover/:kind(pdf|zip)", keyed, async (req: Request, res: Response) => {
  try {
    const c = await clientOf(req, res);
    if (!c) return;
    const p = await projectOf(req, res, c.id);
    if (!p) return;
    const f = p.project_stage === "complete" ? await handoverFileUrl(p.id, req.params.kind as "pdf" | "zip", true, typeof req.query.file === "string" ? req.query.file : null) : null;
    const h = f ? await clientHandover(p.id) : null;
    if (!f || !h) return res.status(404).json({ error: "The handover pack isn't available" });
    const signed = signFileUrl(f.url);
    res.json({ filename: f.filename, url: `${signed}${signed.includes("?") ? "&" : "?"}name=${encodeURIComponent(f.filename)}`, camsZoneIds: h.camsZoneIds, allSitesLinked: h.allSitesLinked });
  } catch (err) {
    console.error("GET /integrations/cams/client/.../handover error:", err);
    res.status(500).json({ error: "Failed to open the handover pack" });
  }
});

// INT-11: the client's equipment orders, for the Procurement widget and its modal on the CAMS client
// dashboard. The same orders as the admin dashboard's Procurement widget (orders on projects that
// aren't complete), on this client's projects only: no support items, demo projects only with
// ?demo=1. Built field by field (an allow-list): no money, files, supplier, PO number, carrier,
// tracking, notes, who made it or event text. Each item lists where it's going (the install devices
// it's linked to, with their CAMS site id) so CAMS can limit a client user to their sites; CAMS shows
// an item with no site to client admins only.
const JAMAICA_TODAY = `(NOW() AT TIME ZONE 'America/Jamaica')::date`;
const localDay = (col: string) => `to_char((${col} AT TIME ZONE 'America/Jamaica')::date, 'YYYY-MM-DD')`;
// Device Library specs a client may see (no price, SKU, image or files).
// The admin dashboard widget's step names (PO_STEPS there).
const CLIENT_STEP_LABELS: Record<PoStage, string> = { ordered: "Ordered", shipped: "Shipped", arrived_jamaica: "In Jamaica", received: "Received", on_site: "On site" };
const SPEC_FIELDS: [string, string][] = [
  ["category", "Category"], ["system", "System"], ["resolution", "Resolution"], ["lens", "Lens"], ["sensor", "Sensor"], ["fov", "Field of view"],
  ["frame_rate", "Frame rate"], ["compression", "Compression"], ["night_vision", "Night vision"], ["weather_rating", "Weather rating"],
  ["power_input", "Power"], ["storage", "Storage"], ["channels", "Channels"], ["readers", "Readers"], ["authentication", "Authentication"], ["operating_temp", "Operating temperature"],
];
// The client's orders in that shape: every order on their active projects (the widget), or one
// project's orders (its page, INT-13, whatever its stage).
async function clientOrders(req: Request, clientId: string, projectId?: string) {
    const today = (await pool.query(`SELECT to_char(${JAMAICA_TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
    const orders = (await pool.query(
      `SELECT po.id, po.stage, to_char(po.expected_arrival, 'YYYY-MM-DD') AS expected_arrival, to_char(po.ordered_date, 'YYYY-MM-DD') AS ordered_date,
         ${localDay("po.created_at")} AS created, ${localDay("po.received_at")} AS received, p.id AS project_id, p.name AS project_name, p.is_demo
       FROM purchase_orders po JOIN projects p ON p.id = po.project_id
       WHERE p.client_id = $1 AND ${projectsWhere(req)} AND ${projectId ? "p.id = $2" : "COALESCE(p.project_stage, 'planning') <> 'complete'"}
       ORDER BY po.expected_arrival NULLS LAST, po.created_at`, projectId ? [clientId, projectId] : [clientId])).rows;
    const ids = orders.map((o) => o.id);
    const [items, events] = ids.length ? await Promise.all([
      pool.query(
        `SELECT i.id, i.order_id, i.description, i.quantity, d.model, d.manufacturer, ${SPEC_FIELDS.map(([k]) => `d.${k}`).join(", ")},
           COALESCE((SELECT json_agg(json_build_object('site', COALESCE(s.name, z.name), 'camsZoneId', s.cams_zone_id, 'location', NULLIF(dv.location, ''),
               'camsType', CASE WHEN dv.cams_sent_at IS NOT NULL AND dv.cams_asset_id IS NOT NULL THEN dv.cams_asset_type END,
               'camsId', CASE WHEN dv.cams_sent_at IS NOT NULL THEN dv.cams_asset_id END) ORDER BY z.sort_order, dv.name)
             FROM install_devices dv JOIN install_zones z ON z.id = dv.zone_id LEFT JOIN client_sites s ON s.id = z.site_id
             WHERE i.project_asset_id IS NOT NULL AND dv.project_asset_id = i.project_asset_id), '[]') AS places
         FROM purchase_order_items i
         LEFT JOIN project_assets pa ON pa.id = i.project_asset_id
         LEFT JOIN devices d ON d.id::text = COALESCE(i.device_id::text, pa.device_store_ref)
         WHERE i.order_id = ANY($1::uuid[]) ORDER BY i.sort_order, i.description`, [ids]),
      pool.query(`SELECT order_id, stage, ${localDay("MIN(occurred_at)")} AS at FROM purchase_order_events WHERE order_id = ANY($1::uuid[]) GROUP BY order_id, stage`, [ids]),
    ]).then(([a, b]) => [a.rows, b.rows]) : [[], []];
    const text = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());
    return {
      today,
      orders: orders.map((o) => {
        const stage = o.stage as PoStage;
        const happened = new Map(events.filter((e) => e.order_id === o.id).map((e) => [e.stage as string, e.at as string]));
        return {
          id: o.id as string, projectId: o.project_id as string, projectName: o.project_name as string, ...(o.is_demo ? { isDemo: true } : {}),
          stage, stageLabel: CLIENT_STEP_LABELS[stage] || stage, expectedArrival: o.expected_arrival as string | null,
          // Ordered, Shipped, In Jamaica, Received, On site: done up to the order's step, with the date each happened.
          steps: PO_STAGES.map((s) => ({
            stage: s, label: CLIENT_STEP_LABELS[s], done: stageIndex(s) <= stageIndex(stage),
            date: happened.get(s) || (s === "ordered" ? o.ordered_date || o.created : s === "received" ? o.received : null) || null,
          })),
          items: items.filter((i) => i.order_id === o.id).map((i) => ({
            id: i.id as string, name: (i.description as string) || "Item", quantity: Number(i.quantity) || 1,
            model: text(i.model), manufacturer: text(i.manufacturer),
            specs: SPEC_FIELDS.filter(([k]) => text(i[k]) !== null).map(([k, label]) => ({ label, value: text(i[k]) })),
            places: (i.places as any[]).map((pl) => ({
              site: text(pl.site), camsZoneId: pl.camsZoneId ?? null, location: text(pl.location),
              ...(pl.camsType && pl.camsId != null ? { camsAsset: { type: String(pl.camsType), id: Number(pl.camsId) } } : {}),
            })),
          })),
        };
      }),
    };
}
router.get("/client/:clientId/procurement", keyed, async (req: Request, res: Response) => {
  try {
    const c = await clientOf(req, res);
    if (!c) return;
    res.json(await clientOrders(req, c.id));
  } catch (err) {
    console.error("GET /integrations/cams/client/:id/procurement error:", err);
    res.status(500).json({ error: "Failed to load orders" });
  }
});

export default router;
