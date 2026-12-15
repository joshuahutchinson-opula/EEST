import { Router, Request, Response } from "express";
import { taskLink } from "../lib/links";
import pool from "../db";
import { requireProjectAccess, sessionUserName } from "../lib/roles";
import { notifyTaskAssigned } from "../lib/alerts";
import { notifyTeamMembers } from "../lib/notify";
import { removeTaskFromCalendar, syncTaskToCalendar } from "../lib/calendarSync";
import { patchSets } from "../lib/patch";
import { CAMS_MESSAGE_COUNT, camsMessagesFor, mapCamsFields, taskStatusChanged } from "../lib/camsRequests";
import { maintenanceItems, setServiced } from "../lib/maintenance";

const router = Router();
router.param("projectId", requireProjectAccess());

const mapRow = (row: any) => ({
  id: row.id,
  projectId: row.project_id,
  title: row.title,
  description: row.description,
  assignee: row.assignee,
  subcontractorId: row.subcontractor_id || undefined,
  status: row.status,
  priority: row.priority,
  dueDate: row.due_date ? new Date(row.due_date).toISOString().slice(0, 10) : null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...mapCamsFields(row),
  // A maintenance visit booked from CAMS (INT-3): how many of its devices are serviced.
  // The client's answer from CAMS (FEAT-006), for the visit's current date only.
  ...(row.maintenance_key ? { maintenance: { total: Number(row.maint_total ?? 0), serviced: Number(row.maint_done ?? 0),
    clientAnswer: row.client_visit_answer && row.due_date && row.client_visit_answer.forDate === new Date(row.due_date).toISOString().slice(0, 10) ? row.client_visit_answer : null } } : {}),
});
const MAINT_COUNTS = `(SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = tasks.id) AS maint_total,
  (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = tasks.id AND mi.serviced_at IS NOT NULL) AS maint_done`;

// In-app notification for a task's (new) assignee, unless they assigned it to themselves.
async function notifyAssignee(req: Request, task: any) {
  const project = (await pool.query(`SELECT name FROM projects WHERE id = $1`, [task.project_id])).rows[0];
  await notifyTeamMembers([task.assignee], {
    type: "task-assigned", title: "Task assigned to you",
    details: `${sessionUserName(req)} assigned you "${task.title}"${project ? ` on ${project.name}` : ""}.`, projectId: task.project_id, link: taskLink(task.project_id, task.id),
  }, { exceptEmail: (req as any).user?.email });
}

// GET /api/tasks/:projectId
router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const result = await pool.query(
      `SELECT tasks.*, ${MAINT_COUNTS}, ${CAMS_MESSAGE_COUNT} FROM tasks WHERE project_id = $1 ORDER BY created_at DESC`,
      [projectId]
    );
    res.json(result.rows.map(mapRow));
  } catch (err) {
    console.error("GET /tasks/:projectId error:", err);
    res.status(500).json({ error: "Failed to fetch tasks" });
  }
});

// POST /api/tasks/:projectId
router.post("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const { title, description, assignee, subcontractorId, status, priority, dueDate } = req.body;
    const result = await pool.query(
      `INSERT INTO tasks (project_id, title, description, assignee, subcontractor_id, status, priority, due_date, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $6 = 'complete' THEN NOW() END) RETURNING *`,
      [projectId, title, description || null, assignee || null, subcontractorId || null, status || "todo", priority || "medium", dueDate || null]
    );
    res.status(201).json(mapRow(result.rows[0]));
    void syncTaskToCalendar(result.rows[0].id);
    if (result.rows[0].assignee) { void notifyTaskAssigned(result.rows[0].id, sessionUserName(req)); void notifyAssignee(req, result.rows[0]); }
  } catch (err) {
    console.error("POST /tasks/:projectId error:", err);
    res.status(500).json({ error: "Failed to create task" });
  }
});

// PATCH /api/tasks/:projectId/:id
router.patch("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const before = (await pool.query("SELECT assignee, status FROM tasks WHERE id = $1 AND project_id = $2", [id, req.params.projectId])).rows[0];
    // Present fields are set ("" or null clears the clearable ones); absent fields are left alone.
    const { sets, values, paramFor } = patchSets(req.body ?? {}, [
      { key: "title", column: "title" },
      { key: "description", column: "description", clearable: true },
      { key: "assignee", column: "assignee", clearable: true },
      { key: "subcontractorId", column: "subcontractor_id", clearable: true },
      { key: "status", column: "status" }, { key: "priority", column: "priority" },
      { key: "dueDate", column: "due_date", clearable: true },
    ], 3);
    // Completing a task stamps completed_at; reopening it clears it.
    if (paramFor.status) sets.push(`completed_at = CASE WHEN $${paramFor.status} = 'complete' THEN COALESCE(completed_at, NOW()) ELSE NULL END`);
    // A changed (or cleared) due date re-arms the overdue alert. SET expressions see the old row.
    if (paramFor.dueDate) {
      values.push(values[paramFor.dueDate - 3]);
      sets.push(`overdue_notified_at = CASE WHEN $${values.length + 2}::date IS DISTINCT FROM due_date::date THEN NULL ELSE overdue_notified_at END`);
    }
    const result = await pool.query(
      `UPDATE tasks SET ${[...sets, "updated_at = NOW()"].join(", ")} WHERE id=$1 AND project_id=$2 RETURNING *`,
      [id, req.params.projectId, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Task not found" });
    // A CAMS service request task closes (or stops closing) its CAMS request; completionNotes go with it.
    if (result.rows[0].cams_request_id && result.rows[0].status !== before?.status) {
      await taskStatusChanged(id, result.rows[0].status, sessionUserName(req), typeof req.body?.completionNotes === "string" ? req.body.completionNotes : null);
      Object.assign(result.rows[0], (await pool.query("SELECT * FROM tasks WHERE id = $1", [id])).rows[0]);
    }
    // Completing a maintenance visit ticks off any devices not yet ticked (each resets in CAMS).
    if (result.rows[0].maintenance_key) {
      if (result.rows[0].status === "complete" && before?.status !== "complete") await setServiced(id, "all-remaining", true, sessionUserName(req));
      Object.assign(result.rows[0], (await pool.query(`SELECT ${MAINT_COUNTS} FROM tasks WHERE id = $1`, [id])).rows[0]);
    }
    res.json(mapRow(result.rows[0]));
    void syncTaskToCalendar(id);
    if (result.rows[0].assignee && result.rows[0].assignee !== before?.assignee) { void notifyTaskAssigned(id, sessionUserName(req)); void notifyAssignee(req, result.rows[0]); }
  } catch (err) {
    console.error("PATCH /tasks/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to update task" });
  }
});

// GET /api/tasks/:projectId/:id/cams-messages — the CAMS request's chat as comments (CAMS FEAT-005).
router.get("/:projectId/:id/cams-messages", async (req: Request, res: Response) => {
  try {
    const t = (await pool.query(`SELECT cams_request_id FROM tasks WHERE id::text = $1 AND project_id = $2 AND cams_request_id IS NOT NULL`, [req.params.id, req.params.projectId])).rows[0];
    if (!t) return res.status(404).json({ error: "CAMS task not found" });
    res.json(await camsMessagesFor(t.cams_request_id));
  } catch (err) {
    console.error("GET /tasks/:projectId/:id/cams-messages error:", err);
    res.status(500).json({ error: "Failed to load the messages" });
  }
});

// GET /api/tasks/:projectId/:id/maintenance — a maintenance visit's devices (INT-3).
router.get("/:projectId/:id/maintenance", async (req: Request, res: Response) => {
  try {
    const t = (await pool.query(`SELECT id FROM tasks WHERE id::text = $1 AND project_id = $2 AND maintenance_key IS NOT NULL`, [req.params.id, req.params.projectId])).rows[0];
    if (!t) return res.status(404).json({ error: "Maintenance visit not found" });
    res.json(await maintenanceItems(t.id));
  } catch (err) {
    console.error("GET /tasks/:projectId/:id/maintenance error:", err);
    res.status(500).json({ error: "Failed to load the devices" });
  }
});

// POST /api/tasks/:projectId/:id/maintenance { itemIds, serviced } — tick devices off (resets
// each one's Next Service Due in CAMS) or back on.
router.post("/:projectId/:id/maintenance", async (req: Request, res: Response) => {
  const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(String).slice(0, 500) : [];
  if (!itemIds.length) return res.status(400).json({ error: "itemIds is required" });
  try {
    const t = (await pool.query(`SELECT id FROM tasks WHERE id::text = $1 AND project_id = $2 AND maintenance_key IS NOT NULL`, [req.params.id, req.params.projectId])).rows[0];
    if (!t) return res.status(404).json({ error: "Maintenance visit not found" });
    await setServiced(t.id, itemIds, req.body?.serviced !== false, sessionUserName(req));
    res.json(await maintenanceItems(t.id));
  } catch (err) {
    console.error("POST /tasks/:projectId/:id/maintenance error:", err);
    res.status(500).json({ error: "Failed to save" });
  }
});

// DELETE /api/tasks/:projectId/:id
router.delete("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const owned = await pool.query("SELECT 1 FROM tasks WHERE id = $1 AND project_id = $2", [id, req.params.projectId]);
    if (owned.rows.length > 0) await removeTaskFromCalendar(id);
    await pool.query("DELETE FROM tasks WHERE id = $1 AND project_id = $2", [id, req.params.projectId]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /tasks/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to delete task" });
  }
});

export default router;
