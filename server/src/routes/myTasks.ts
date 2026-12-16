import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, sessionUserName } from "../lib/roles";
import { teamMemberForEmail } from "../lib/team";
import { demoClause } from "../lib/demo";
import { setTaskDigest, taskDigestOn } from "../lib/alerts";
import { PRIORITIES, STATUSES } from "../lib/taskPlan";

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
