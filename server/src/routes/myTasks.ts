import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, sessionUserName } from "../lib/roles";
import { teamMemberForEmail } from "../lib/team";
import { demoClause } from "../lib/demo";
import { setTaskDigest, taskDigestOn } from "../lib/alerts";
import { PRIORITIES, STATUSES, mentionedNames } from "../lib/taskPlan";
import { siteLabel } from "../lib/installSites";

// /api/my-tasks (EEST-019): a technician's My Tasks: every task assigned to them on projects they can
// reach, the tasks they created, and their private tasks (personal to-dos with no project, seen only
// by them). Admins don't have My Tasks. /settings (everyone): task emails one by one or as a daily digest.

const router = Router();
const email = (req: Request) => String((req as any).user?.email || "").toLowerCase();
const myName = (req: Request) => teamMemberForEmail(email(req))?.name ?? sessionUserName(req);
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);

router.get("/settings", async (req: Request, res: Response) => {
  try { res.json({ digest: await taskDigestOn(email(req)) }); }
  catch (err) { console.error("GET /my-tasks/settings error:", err); res.status(500).json({ error: "Failed to load the setting" }); }
});
router.put("/settings", async (req: Request, res: Response) => {
  try {
    if (typeof req.body?.digest !== "boolean") return res.status(400).json({ error: "digest must be true or false" });
    await setTaskDigest(email(req), req.body.digest, sessionUserName(req));
    res.json({ digest: req.body.digest });
  } catch (err) { console.error("PUT /my-tasks/settings error:", err); res.status(500).json({ error: "Failed to save the setting" }); }
});

// Everything else is for technicians only.
router.use((req, res, next) => (isTech(req) ? next() : res.status(403).json({ error: "My Tasks is for technicians" })));

const mapPrivate = (t: any) => ({ id: t.id, private: true, title: t.title, description: t.notes || "", status: t.status, priority: t.priority, dueDate: day(t.due_date), createdAt: t.created_at, completedAt: t.completed_at });

router.get("/", async (req: Request, res: Response) => {
  try {
    const name = myName(req);
    const [tasks, mine] = await Promise.all([
      pool.query(
        `SELECT t.id, t.project_id, t.title, t.description, t.status, t.priority, t.due_date, t.start_date, t.created_at, t.completed_at, t.created_by, t.assignee, t.assignees, t.label_ids, t.cams_request_id,
                p.name AS project_name, ($1 = ANY(t.assignees) OR t.assignee = $1) AS assigned
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demoClause(req, "p.is_demo")}
           AND ($1 = ANY(t.assignees) OR t.assignee = $1 OR t.created_by = $1)
           AND (t.status <> 'complete' OR t.completed_at > NOW() - INTERVAL '14 days')
         ORDER BY t.due_date NULLS LAST, t.title`, [name]),
      pool.query(`SELECT * FROM private_tasks WHERE lower(owner_email) = $1 AND (status <> 'complete' OR completed_at > NOW() - INTERVAL '14 days') ORDER BY due_date NULLS LAST, created_at`, [email(req)]),
    ]);
    res.json({
      name,
      tasks: tasks.rows.map((t) => ({
        id: t.id, projectId: t.project_id, projectName: t.project_name, title: t.title, description: t.description || "", status: t.status, priority: t.priority,
        dueDate: day(t.due_date), startDate: day(t.start_date), createdAt: t.created_at, completedAt: t.completed_at,
        assignees: t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : [], assignedToMe: t.assigned === true, createdByMe: t.created_by === name, cams: t.cams_request_id != null,
      })),
      private: mine.rows.map(mapPrivate),
    });
  } catch (err) {
    console.error("GET /my-tasks error:", err);
    res.status(500).json({ error: "Failed to load your tasks" });
  }
});

// GET /api/my-tasks/home (EEST-032): read-only extras for the My Tasks home: where each open task
// is (site name and address, for Directions), the projects you have open tasks or devices on, your
// devices still to install, your CAMS service requests and maintenance visits, and comments that
// @mention you. No money.
router.get("/home", async (req: Request, res: Response) => {
  try {
    const name = myName(req);
    const demo = demoClause(req, "p.is_demo");
    const mine = `($1 = ANY(t.assignees) OR t.assignee = $1)`;
    const [places, projects, devices, requests, mentions, waiting] = await Promise.all([
      // The site of each open task: a maintenance visit's own site, else its project's site.
      pool.query(
        `SELECT t.id, COALESCE(ms.name, ps.name) AS site_name, COALESCE(ms.address, ps.address) AS address
         FROM tasks t JOIN projects p ON p.id = t.project_id
         LEFT JOIN client_sites ps ON ps.id = p.site_id
         LEFT JOIN client_sites ms ON t.maintenance_key LIKE 'site:%' AND ms.id::text = substring(t.maintenance_key from 6)
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo} AND ${mine} AND t.status <> 'complete'`, [name]),
      pool.query(
        `WITH my_tasks AS (
           SELECT t.project_id, COUNT(*)::int AS open_tasks, MIN(t.due_date) AS next_due FROM tasks t WHERE ${mine} AND t.status <> 'complete' GROUP BY t.project_id),
         my_devices AS (
           SELECT z.project_id, COUNT(*)::int AS devices, COUNT(*) FILTER (WHERE d.status = 'complete')::int AS installed
           FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE lower(trim(d.assignee)) = lower($1) GROUP BY z.project_id)
         SELECT p.id, p.name, p.client, p.assignee_name, p.project_stage, COALESCE(mt.open_tasks, 0) AS open_tasks, mt.next_due, COALESCE(md.devices, 0) AS devices, COALESCE(md.installed, 0) AS installed
         FROM projects p LEFT JOIN my_tasks mt ON mt.project_id = p.id LEFT JOIN my_devices md ON md.project_id = p.id
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo} AND (mt.project_id IS NOT NULL OR md.project_id IS NOT NULL)
         ORDER BY mt.next_due NULLS LAST, lower(p.name)`, [name]),
      pool.query(
        `SELECT p.id AS project_id, p.name AS project_name, z.id AS zone_id, ${siteLabel("z")} AS zone_name, COUNT(*)::int AS to_install
         FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo} AND lower(trim(d.assignee)) = lower($1) AND d.status <> 'complete'
         GROUP BY p.id, p.name, z.id, z.name ORDER BY lower(p.name), lower(z.name)`, [name]),
      pool.query(
        `SELECT t.id, t.project_id, t.title, t.cams_request_id, t.cams_sr_code, t.cams_status, t.cams_url, t.maintenance_key, t.due_date, c.code AS client_code
         FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN clients c ON c.id = p.client_id
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo} AND ${mine} AND t.status <> 'complete'
           AND (t.cams_request_id IS NOT NULL OR t.maintenance_key IS NOT NULL)
         ORDER BY t.due_date NULLS LAST, t.created_at`, [name]),
      pool.query(
        `SELECT c.id, c.task_id, c.author_name, c.body, c.created_at, t.title AS task_title, t.project_id, p.name AS project_name
         FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN projects p ON p.id = t.project_id
         WHERE p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo}
           AND strpos(lower(c.body), '@' || lower($1)) > 0 AND lower(COALESCE(c.author_email, '')) <> $2
         ORDER BY c.created_at DESC LIMIT 60`, [name, email(req)]),
      // INT-13: your devices still to install that an open constraint blocks (waiting on others).
      pool.query(
        `SELECT c.id, c.title, c.needed_from, c.needed_by, c.status, s.name AS site_name, p.id AS project_id, p.name AS project_name, COUNT(d.id)::int AS devices
         FROM project_constraints c JOIN projects p ON p.id = c.project_id LEFT JOIN client_sites s ON s.id = c.site_id
         JOIN install_zones z ON z.project_id = c.project_id JOIN install_devices d ON d.zone_id = z.id
         WHERE c.status <> 'resolved' AND p.deleted_at IS NULL AND p.pipeline_type = 'project'${demo}
           AND lower(trim(d.assignee)) = lower($1) AND d.status <> 'complete'
           AND (d.id = ANY(c.blocked_device_ids) OR (c.blocks_site AND c.site_id IS NOT NULL AND z.site_id = c.site_id))
         GROUP BY c.id, s.name, p.id ORDER BY c.needed_by NULLS LAST, c.created_at`, [name]),
    ]);
    res.json({
      places: Object.fromEntries(places.rows.filter((r) => r.site_name || r.address).map((r) => [r.id, { siteName: r.site_name || null, address: r.address?.trim() || null }])),
      projects: projects.rows.map((r) => ({ id: r.id, name: r.name, client: r.client, lead: r.assignee_name || null, openTasks: r.open_tasks, nextDue: day(r.next_due), devices: r.devices, installed: r.installed })),
      waitingOnOthers: waiting.rows.map((r) => ({ constraintId: r.id, title: r.title, neededFrom: r.needed_from, neededBy: day(r.needed_by), status: r.status, siteName: r.site_name || null, projectId: r.project_id, projectName: r.project_name, devices: r.devices })),
      devicesToInstall: devices.rows.map((r) => ({ projectId: r.project_id, projectName: r.project_name, zoneId: r.zone_id, zoneName: r.zone_name, count: r.to_install })),
      serviceRequests: requests.rows.filter((r) => r.cams_request_id != null).map((r) => ({ taskId: r.id, projectId: r.project_id, title: r.title, srCode: r.cams_sr_code || `SR #${r.cams_request_id}`, clientCode: r.client_code || null, status: r.cams_status || null, url: r.cams_url || null })),
      visits: requests.rows.filter((r) => r.cams_request_id == null && r.maintenance_key).map((r) => ({ taskId: r.id, projectId: r.project_id, title: r.title, dueDate: day(r.due_date) })),
      // The same @name matching as the mention notifications (lib/taskPlan mentionedNames).
      mentions: mentions.rows.filter((r) => mentionedNames(String(r.body)).includes(name)).slice(0, 20).map((r) => ({ id: r.id, taskId: r.task_id, projectId: r.project_id, taskTitle: r.task_title, projectName: r.project_name, author: r.author_name, body: r.body, createdAt: r.created_at })),
    });
  } catch (err) {
    console.error("GET /my-tasks/home error:", err);
    res.status(500).json({ error: "Failed to load your home page" });
  }
});

router.post("/private", async (req: Request, res: Response) => {
  try {
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 300) : "";
    if (!title) return res.status(400).json({ error: "Enter a title" });
    const priority = PRIORITIES.includes(req.body?.priority) ? req.body.priority : "medium";
    const due = typeof req.body?.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.dueDate) ? req.body.dueDate : null;
    const row = (await pool.query(`INSERT INTO private_tasks (owner_email, title, priority, due_date) VALUES ($1, $2, $3, $4) RETURNING *`, [email(req), title, priority, due])).rows[0];
    res.status(201).json(mapPrivate(row));
  } catch (err) {
    console.error("POST /my-tasks/private error:", err);
    res.status(500).json({ error: "Failed to add the task" });
  }
});

router.patch("/private/:id", async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    if (b.status !== undefined && !STATUSES.includes(b.status)) return res.status(400).json({ error: "Unknown progress" });
    if (b.priority !== undefined && !PRIORITIES.includes(b.priority)) return res.status(400).json({ error: "Unknown priority" });
    const title = typeof b.title === "string" ? b.title.trim().slice(0, 300) || null : null;
    const row = (await pool.query(
      `UPDATE private_tasks SET title = COALESCE($3, title), notes = CASE WHEN $4::boolean THEN $5 ELSE notes END, status = COALESCE($6, status), priority = COALESCE($7, priority),
              due_date = CASE WHEN $8::boolean THEN $9::date ELSE due_date END,
              completed_at = CASE WHEN COALESCE($6, status) = 'complete' THEN COALESCE(completed_at, NOW()) ELSE NULL END, updated_at = NOW()
       WHERE id::text = $1 AND lower(owner_email) = $2 RETURNING *`,
      [req.params.id, email(req), title, typeof b.description === "string", typeof b.description === "string" ? b.description.slice(0, 4000) : null, b.status ?? null, b.priority ?? null,
        b.dueDate !== undefined, b.dueDate || null])).rows[0];
    if (!row) return res.status(404).json({ error: "Task not found" });
    res.json(mapPrivate(row));
  } catch (err) {
    console.error("PATCH /my-tasks/private/:id error:", err);
    res.status(500).json({ error: "Failed to save the task" });
  }
});

router.delete("/private/:id", async (req: Request, res: Response) => {
  try {
    await pool.query(`DELETE FROM private_tasks WHERE id::text = $1 AND lower(owner_email) = $2`, [req.params.id, email(req)]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /my-tasks/private/:id error:", err);
    res.status(500).json({ error: "Failed to delete the task" });
  }
});

export default router;
