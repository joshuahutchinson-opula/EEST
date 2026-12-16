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
import fs from "fs";
import { isTech, techMayAccessProject } from "../lib/roles";
import { emailTaskComment } from "../lib/alerts";
import { emailForTeamMember } from "../lib/team";
import { documentUpload } from "./documents";
import { storeUpload } from "../lib/storage";
import { signFileUrl } from "../lib/uploads";
import { MAX_LABELS, PRIORITIES, PRIORITY_LABEL, PROGRESS_LABEL, STATUSES, TaskError, bucketsFor, logActivity, mentionedNames, parseAssignees, parseRepeat, repeatTask, type Repeat } from "../lib/taskPlan";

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
  // EEST-019 (Planner): bucket and order, several assignees (assignee is the first), start date,
  // repeat, labels, checklist count (and items when shown on the card), the card preview, counts.
  assignees: row.assignees?.length ? row.assignees : row.assignee ? [row.assignee] : [],
  bucketId: row.bucket_id || null, sortOrder: row.sort_order === null || row.sort_order === undefined ? null : Number(row.sort_order),
  startDate: row.start_date ? new Date(row.start_date).toISOString().slice(0, 10) : null,
  repeat: row.repeat || null, labelIds: row.label_ids || [], showChecklist: row.show_checklist === true, notesInternal: row.notes_internal === true,
  createdBy: row.created_by || null, completedAt: row.completed_at || null,
  ...(row.cl_total !== undefined ? { checklist: { done: Number(row.cl_done ?? 0), total: Number(row.cl_total ?? 0), items: row.cl_items || undefined } } : {}),
  ...(row.preview ? { preview: { ...row.preview, url: row.preview.kind === "file" ? signFileUrl(row.preview.url) : row.preview.url } } : {}),
  ...(row.comment_count !== undefined ? { commentCount: Number(row.comment_count), attachmentCount: Number(row.attachment_count) } : {}),
  ...mapCamsFields(row),
  // A maintenance visit booked from CAMS (INT-3): how many of its devices are serviced.
  // The client's answer from CAMS (FEAT-006), for the visit's current date only.
  ...(row.maintenance_key ? { maintenance: { total: Number(row.maint_total ?? 0), serviced: Number(row.maint_done ?? 0),
    clientAnswer: row.client_visit_answer && row.due_date && row.client_visit_answer.forDate === new Date(row.due_date).toISOString().slice(0, 10) ? row.client_visit_answer : null } } : {}),
});
const MAINT_COUNTS = `(SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = tasks.id) AS maint_total,
  (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = tasks.id AND mi.serviced_at IS NOT NULL) AS maint_done`;
const PLAN_EXTRAS = `(SELECT COUNT(*) FROM task_checklist_items c WHERE c.task_id = tasks.id) AS cl_total,
  (SELECT COUNT(*) FROM task_checklist_items c WHERE c.task_id = tasks.id AND c.done) AS cl_done,
  CASE WHEN tasks.show_checklist THEN (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'text', c.text, 'done', c.done) ORDER BY c.sort_order, c.created_at), '[]') FROM task_checklist_items c WHERE c.task_id = tasks.id) END AS cl_items,
  (SELECT json_build_object('id', a.id, 'name', a.name, 'url', a.url, 'kind', a.kind, 'fileType', a.file_type) FROM task_attachments a WHERE a.id = tasks.preview_attachment_id) AS preview,
  (SELECT COUNT(*) FROM task_comments c WHERE c.task_id = tasks.id) AS comment_count,
  (SELECT COUNT(*) FROM task_attachments a WHERE a.task_id = tasks.id) AS attachment_count`;
const loadTask = async (id: string) => (await pool.query(`SELECT tasks.*, ${MAINT_COUNTS}, ${CAMS_MESSAGE_COUNT}, ${PLAN_EXTRAS} FROM tasks WHERE id = $1`, [id])).rows[0];
const me = (req: Request) => sessionUserName(req);
const dayText = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : "none");

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof TaskError) return res.status(err.status).json({ error: err.message });
  if ((err as { code?: string })?.code === "22P02") return res.status(400).json({ error: "Something in that request isn't valid" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

// The task, on this project (every per-task route checks it).
async function taskIn(projectId: string, id: string): Promise<any> {
  const t = (await pool.query(`SELECT * FROM tasks WHERE id::text = $1 AND project_id = $2`, [id, projectId])).rows[0];
  if (!t) throw new TaskError("Task not found", 404);
  return t;
}

// In-app notification for a task's (new) assignees, unless they assigned it to themselves.
async function notifyAssignee(req: Request, task: any, names: string[] = [task.assignee]) {
  const project = (await pool.query(`SELECT name FROM projects WHERE id = $1`, [task.project_id])).rows[0];
  await notifyTeamMembers(names, {
    type: "task-assigned", title: "Task assigned to you",
    details: `${sessionUserName(req)} assigned you "${task.title}"${project ? ` on ${project.name}` : ""}.`, projectId: task.project_id, link: taskLink(task.project_id, task.id),
  }, { exceptEmail: (req as any).user?.email });
}

// GET /api/tasks/:projectId
router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    await bucketsFor(projectId);
    const result = await pool.query(
      `SELECT tasks.*, ${MAINT_COUNTS}, ${CAMS_MESSAGE_COUNT}, ${PLAN_EXTRAS} FROM tasks WHERE project_id = $1 ORDER BY created_at DESC`,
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
    const { title, description, subcontractorId, status, priority, dueDate } = req.body;
    if (typeof title !== "string" || !title.trim()) throw new TaskError("Enter a title");
    if (priority && !PRIORITIES.includes(priority)) throw new TaskError("Unknown priority");
    if (status && !STATUSES.includes(status)) throw new TaskError("Unknown progress");
    // EEST-019: several assignees (assignee stays the first), a bucket (the first one if none given;
    // new tasks go to the top of it), start date, repeat, labels, internal notes.
    const assignees = req.body.assignees !== undefined ? parseAssignees(req.body.assignees) : req.body.assignee ? [String(req.body.assignee)] : [];
    const buckets = await bucketsFor(projectId);
    const bucketId = req.body.bucketId && buckets.some((b) => b.id === req.body.bucketId) ? req.body.bucketId : buckets[0].id;
    const top = (await pool.query(`SELECT COALESCE(MIN(sort_order), 1) - 1 AS n FROM tasks WHERE bucket_id = $1`, [bucketId])).rows[0].n;
    const repeat = parseRepeat(req.body.repeat);
    const labelIds = Array.isArray(req.body.labelIds) ? (await pool.query(`SELECT id FROM task_labels WHERE project_id = $1 AND id::text = ANY($2)`, [projectId, req.body.labelIds.map(String)])).rows.map((r) => r.id) : [];
    const result = await pool.query(
      `INSERT INTO tasks (project_id, title, description, assignee, subcontractor_id, status, priority, due_date, completed_at, assignees, bucket_id, sort_order, start_date, repeat, label_ids, notes_internal, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $6 = 'complete' THEN NOW() END, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
      [projectId, title.trim(), description || null, assignees[0] || null, subcontractorId || null, status || "todo", priority || "medium", dueDate || null,
        assignees, bucketId, typeof req.body.sortOrder === "number" ? req.body.sortOrder : top, req.body.startDate || null, repeat ? JSON.stringify(repeat) : null, labelIds, req.body.notesInternal === true, me(req)]
    );
    const row = result.rows[0];
    await logActivity(row.id, me(req), "created the task");
    res.status(201).json(mapRow(await loadTask(row.id)));
    void syncTaskToCalendar(row.id);
    if (assignees.length) { void notifyTaskAssigned(row.id, me(req), assignees); void notifyAssignee(req, row, assignees); }
  } catch (err) {
    sendError(res, err, "Failed to create task", "POST /tasks/:projectId");
  }
});

// PATCH /api/tasks/:projectId/:id
router.patch("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const before = (await pool.query("SELECT * FROM tasks WHERE id = $1 AND project_id = $2", [id, req.params.projectId])).rows[0];
    if (!before) return res.status(404).json({ error: "Task not found" });
    const b = { ...(req.body ?? {}) };
    if (b.priority !== undefined && b.priority !== null && !PRIORITIES.includes(b.priority)) throw new TaskError("Unknown priority");
    if (b.status !== undefined && b.status !== null && !STATUSES.includes(b.status)) throw new TaskError("Unknown progress");
    // EEST-019: assignees (assignee follows the first); the old single "assignee" still works.
    if (b.assignees !== undefined) { b.assignees = parseAssignees(b.assignees); b.assignee = b.assignees[0] ?? null; }
    else if (b.assignee !== undefined) b.assignees = b.assignee ? [b.assignee] : [];
    if (b.repeat !== undefined) b.repeat = parseRepeat(b.repeat);
    if (b.bucketId) { const ok = (await pool.query(`SELECT 1 FROM task_buckets WHERE id::text = $1 AND project_id = $2`, [b.bucketId, req.params.projectId])).rows.length; if (!ok) throw new TaskError("That bucket isn't on this project"); }
    if (Array.isArray(b.labelIds)) b.labelIds = (await pool.query(`SELECT id FROM task_labels WHERE project_id = $1 AND id::text = ANY($2)`, [req.params.projectId, b.labelIds.map(String)])).rows.map((r) => r.id);
    if (b.previewAttachmentId) { const ok = (await pool.query(`SELECT 1 FROM task_attachments WHERE id::text = $1 AND task_id = $2`, [b.previewAttachmentId, id])).rows.length; if (!ok) throw new TaskError("That attachment isn't on this task"); }
    // Present fields are set ("" or null clears the clearable ones); absent fields are left alone.
    const { sets, values, paramFor } = patchSets(b, [
      { key: "title", column: "title" },
      { key: "description", column: "description", clearable: true },
      { key: "assignee", column: "assignee", clearable: true },
      { key: "subcontractorId", column: "subcontractor_id", clearable: true },
      { key: "status", column: "status" }, { key: "priority", column: "priority" },
      { key: "dueDate", column: "due_date", clearable: true },
      { key: "assignees", column: "assignees" },
      { key: "bucketId", column: "bucket_id" }, { key: "sortOrder", column: "sort_order" },
      { key: "startDate", column: "start_date", clearable: true },
      { key: "repeat", column: "repeat", clearable: true, toParam: (v: Repeat) => JSON.stringify(v) },
      { key: "labelIds", column: "label_ids" },
      { key: "showChecklist", column: "show_checklist" }, { key: "notesInternal", column: "notes_internal" },
      { key: "previewAttachmentId", column: "preview_attachment_id", clearable: true },
    ], 3);
    if (!sets.length) return res.json(mapRow(await loadTask(id)));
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
    await recordChanges(req, before, result.rows[0]);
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
    const next = result.rows[0].status === "complete" && before.status !== "complete" ? await repeatTask(result.rows[0], me(req)) : null;
    res.json({ ...mapRow(await loadTask(id)), ...(next ? { nextTask: mapRow(await loadTask(next)) } : {}) });
    void syncTaskToCalendar(id);
    const added = (result.rows[0].assignees || []).filter((n: string) => !(before.assignees?.length ? before.assignees : before.assignee ? [before.assignee] : []).includes(n));
    if (added.length) { void notifyTaskAssigned(id, me(req), added); void notifyAssignee(req, result.rows[0], added); }
  } catch (err) {
    sendError(res, err, "Failed to update task", "PATCH /tasks/:projectId/:id");
  }
});

// What changed on a task, for its Activity list (EEST-019).
async function recordChanges(req: Request, a: any, b: any) {
  const changes: string[] = [];
  const names = (t: any) => (t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : []).join(", ") || "nobody";
  if (a.title !== b.title) changes.push(`renamed it to "${b.title}"`);
  if (a.status !== b.status) changes.push(`set progress to ${PROGRESS_LABEL[b.status] ?? b.status}`);
  if (a.priority !== b.priority) changes.push(`set priority to ${PRIORITY_LABEL[b.priority] ?? b.priority}`);
  if (dayText(a.due_date) !== dayText(b.due_date)) changes.push(`set the due date to ${dayText(b.due_date)}`);
  if (dayText(a.start_date) !== dayText(b.start_date)) changes.push(`set the start date to ${dayText(b.start_date)}`);
  if (names(a) !== names(b)) changes.push(`assigned it to ${names(b)}`);
  if (a.bucket_id !== b.bucket_id) { const bk = (await pool.query(`SELECT name FROM task_buckets WHERE id = $1`, [b.bucket_id])).rows[0]; changes.push(`moved it to ${bk?.name ?? "another bucket"}`); }
  if (JSON.stringify(a.label_ids || []) !== JSON.stringify(b.label_ids || [])) changes.push("changed the labels");
  if ((a.description || "") !== (b.description || "")) changes.push("edited the notes");
  if (a.notes_internal !== b.notes_internal) changes.push(b.notes_internal ? "made the notes internal" : "showed the notes to the contractor");
  if (JSON.stringify(a.repeat) !== JSON.stringify(b.repeat)) changes.push(b.repeat ? `set it to repeat ${b.repeat.freq}` : "stopped it repeating");
  if (a.subcontractor_id !== b.subcontractor_id) changes.push(b.subcontractor_id ? "assigned it to a contractor company" : "removed the contractor company");
  for (const c of changes) await logActivity(b.id, me(req), c);
}

// ── Plan: buckets and labels (EEST-019) ────────────────────────────────────
const LABEL_COLORS = ["#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16", "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#0ea5e9", "#3b82f6", "#6366f1", "#8b5cf6", "#a855f7", "#d946ef", "#ec4899", "#f43f5e", "#78716c", "#64748b", "#0f766e", "#1d4ed8", "#7c3aed", "#be185d", "#b45309", "#4d7c0f"];

router.get("/:projectId/plan", async (req: Request, res: Response) => {
  try {
    const buckets = await bucketsFor(req.params.projectId);
    const labels = (await pool.query(`SELECT id, name, color FROM task_labels WHERE project_id = $1 ORDER BY sort_order, name`, [req.params.projectId])).rows;
    res.json({ buckets: buckets.map((b) => ({ id: b.id, name: b.name, sortOrder: b.sort_order })), labels, labelColors: LABEL_COLORS });
  } catch (err) {
    sendError(res, err, "Failed to load the plan", "GET /tasks/:projectId/plan");
  }
});

router.post("/:projectId/buckets", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    if (!name) throw new TaskError("Name the bucket");
    await bucketsFor(req.params.projectId);
    const row = (await pool.query(
      `INSERT INTO task_buckets (project_id, name, sort_order) SELECT $1, $2, COALESCE(MAX(sort_order), -1) + 1 FROM task_buckets WHERE project_id = $1 RETURNING id, name, sort_order`,
      [req.params.projectId, name])).rows[0];
    res.status(201).json({ id: row.id, name: row.name, sortOrder: row.sort_order });
  } catch (err) {
    sendError(res, err, "Failed to add the bucket", "POST /tasks/:projectId/buckets");
  }
});

// PUT /api/tasks/:projectId/buckets/order { ids } — the buckets in their new order.
router.put("/:projectId/buckets/order", async (req: Request, res: Response) => {
  try {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    for (const [i, bid] of ids.entries()) await pool.query(`UPDATE task_buckets SET sort_order = $3 WHERE id::text = $1 AND project_id = $2`, [bid, req.params.projectId, i]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to reorder the buckets", "PUT /tasks/:projectId/buckets/order");
  }
});

router.patch("/:projectId/buckets/:bucketId", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    if (!name) throw new TaskError("Name the bucket");
    const row = (await pool.query(`UPDATE task_buckets SET name = $3 WHERE id::text = $1 AND project_id = $2 RETURNING id, name, sort_order`, [req.params.bucketId, req.params.projectId, name])).rows[0];
    if (!row) throw new TaskError("Bucket not found", 404);
    res.json({ id: row.id, name: row.name, sortOrder: row.sort_order });
  } catch (err) {
    sendError(res, err, "Failed to rename the bucket", "PATCH /tasks/:projectId/buckets/:bucketId");
  }
});

// DELETE /api/tasks/:projectId/buckets/:bucketId?moveTo=<bucketId> — its tasks move to moveTo.
router.delete("/:projectId/buckets/:bucketId", async (req: Request, res: Response) => {
  try {
    const buckets = await bucketsFor(req.params.projectId);
    if (!buckets.some((b) => b.id === req.params.bucketId)) throw new TaskError("Bucket not found", 404);
    if (buckets.length === 1) throw new TaskError("A plan needs at least one bucket");
    const moveTo = String(req.query.moveTo || "");
    if (!buckets.some((b) => b.id === moveTo && b.id !== req.params.bucketId)) throw new TaskError("Choose the bucket its tasks move to");
    await pool.query(`UPDATE tasks SET bucket_id = $2 WHERE bucket_id = $1`, [req.params.bucketId, moveTo]);
    await pool.query(`DELETE FROM task_buckets WHERE id = $1`, [req.params.bucketId]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to delete the bucket", "DELETE /tasks/:projectId/buckets/:bucketId");
  }
});

router.post("/:projectId/labels", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 40) : "";
    const color = LABEL_COLORS.includes(req.body?.color) ? req.body.color : null;
    if (!name) throw new TaskError("Name the label");
    if (!color) throw new TaskError("Pick one of the label colours");
    const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM task_labels WHERE project_id = $1`, [req.params.projectId])).rows[0].n;
    if (n >= MAX_LABELS) throw new TaskError(`Up to ${MAX_LABELS} labels per project`);
    const row = (await pool.query(`INSERT INTO task_labels (project_id, name, color, sort_order) VALUES ($1, $2, $3, $4) RETURNING id, name, color`, [req.params.projectId, name, color, n])).rows[0];
    res.status(201).json(row);
  } catch (err) {
    sendError(res, err, "Failed to add the label", "POST /tasks/:projectId/labels");
  }
});

router.patch("/:projectId/labels/:labelId", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 40) : null;
    const color = req.body?.color !== undefined ? (LABEL_COLORS.includes(req.body.color) ? req.body.color : null) : undefined;
    if (name === "") throw new TaskError("Name the label");
    if (color === null) throw new TaskError("Pick one of the label colours");
    const row = (await pool.query(`UPDATE task_labels SET name = COALESCE($3, name), color = COALESCE($4, color) WHERE id::text = $1 AND project_id = $2 RETURNING id, name, color`, [req.params.labelId, req.params.projectId, name, color ?? null])).rows[0];
    if (!row) throw new TaskError("Label not found", 404);
    res.json(row);
  } catch (err) {
    sendError(res, err, "Failed to save the label", "PATCH /tasks/:projectId/labels/:labelId");
  }
});

router.delete("/:projectId/labels/:labelId", async (req: Request, res: Response) => {
  try {
    const row = (await pool.query(`DELETE FROM task_labels WHERE id::text = $1 AND project_id = $2 RETURNING id`, [req.params.labelId, req.params.projectId])).rows[0];
    if (row) await pool.query(`UPDATE tasks SET label_ids = array_remove(label_ids, $2) WHERE project_id = $1`, [req.params.projectId, row.id]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to delete the label", "DELETE /tasks/:projectId/labels/:labelId");
  }
});

// POST /api/tasks/:projectId/bulk { ids, action, value } — several tasks at once: bucket, assign,
// due, priority, label, complete or delete.
router.post("/:projectId/bulk", async (req: Request, res: Response) => {
  try {
    const { action, value } = req.body || {};
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 500) : [];
    const tasks = ids.length ? (await pool.query(`SELECT * FROM tasks WHERE project_id = $1 AND id::text = ANY($2)`, [req.params.projectId, ids])).rows : [];
    if (!tasks.length) throw new TaskError("Choose some tasks");
    const user = me(req);
    if (action === "delete") {
      for (const t of tasks) { await removeTaskFromCalendar(t.id); await pool.query(`DELETE FROM tasks WHERE id = $1`, [t.id]); }
      return res.json({ success: true, count: tasks.length });
    }
    for (const t of tasks) {
      let set: string; let params: unknown[];
      if (action === "bucket") {
        const ok = (await pool.query(`SELECT 1 FROM task_buckets WHERE id::text = $1 AND project_id = $2`, [value, req.params.projectId])).rows.length;
        if (!ok) throw new TaskError("That bucket isn't on this project");
        set = "bucket_id = $2"; params = [value];
      } else if (action === "assign") { const names = parseAssignees(value); set = "assignees = $2, assignee = $3"; params = [names, names[0] ?? null]; }
      else if (action === "due") { set = "due_date = $2, overdue_notified_at = NULL"; params = [value || null]; }
      else if (action === "priority") { if (!PRIORITIES.includes(value)) throw new TaskError("Unknown priority"); set = "priority = $2"; params = [value]; }
      else if (action === "label") {
        const ok = (await pool.query(`SELECT 1 FROM task_labels WHERE id::text = $1 AND project_id = $2`, [value, req.params.projectId])).rows.length;
        if (!ok) throw new TaskError("That label isn't on this project");
        set = "label_ids = CASE WHEN $2 = ANY(label_ids) THEN label_ids ELSE array_append(label_ids, $2::uuid) END"; params = [value];
      } else if (action === "complete") { set = "status = 'complete', completed_at = COALESCE(completed_at, NOW())"; params = []; }
      else throw new TaskError("Unknown action");
      const after = (await pool.query(`UPDATE tasks SET ${set}, updated_at = NOW() WHERE id = $1 RETURNING *`, [t.id, ...params])).rows[0];
      await recordChanges(req, t, after);
      if (action === "complete" && t.status !== "complete") {
        if (after.cams_request_id) await taskStatusChanged(t.id, "complete", user, null);
        if (after.maintenance_key) await setServiced(t.id, "all-remaining", true, user);
        await repeatTask(after, user);
      }
      if (action === "assign") {
        const added = (after.assignees || []).filter((n: string) => !(t.assignees || []).includes(n));
        if (added.length) { void notifyTaskAssigned(t.id, user, added); void notifyAssignee(req, after, added); }
      }
      void syncTaskToCalendar(t.id);
    }
    res.json({ success: true, count: tasks.length });
  } catch (err) {
    sendError(res, err, "Failed to update the tasks", "POST /tasks/:projectId/bulk");
  }
});

// ── One task's details (EEST-019) ──────────────────────────────────────────
const mapAttachment = (a: any) => ({ id: a.id, kind: a.kind, name: a.name, url: a.kind === "file" ? signFileUrl(a.url) : a.url, fileType: a.file_type, fileSize: a.file_size, addedBy: a.added_by, createdAt: a.created_at });

router.get("/:projectId/:id/details", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const [checklist, attachments, comments, activity] = await Promise.all([
      pool.query(`SELECT id, text, done FROM task_checklist_items WHERE task_id = $1 ORDER BY sort_order, created_at`, [t.id]),
      pool.query(`SELECT * FROM task_attachments WHERE task_id = $1 ORDER BY created_at`, [t.id]),
      pool.query(`SELECT id, author_name, author_email, body, created_at FROM task_comments WHERE task_id = $1 ORDER BY created_at`, [t.id]),
      pool.query(`SELECT user_name, action, created_at FROM task_activity WHERE task_id = $1 ORDER BY created_at DESC LIMIT 200`, [t.id]),
    ]);
    res.json({
      checklist: checklist.rows,
      attachments: attachments.rows.map(mapAttachment),
      comments: comments.rows.map((c) => ({ id: c.id, author: c.author_name, authorEmail: c.author_email, body: c.body, createdAt: c.created_at })),
      activity: activity.rows.map((a) => ({ user: a.user_name, action: a.action, at: a.created_at })),
    });
  } catch (err) {
    sendError(res, err, "Failed to load the task", "GET /tasks/:projectId/:id/details");
  }
});

router.post("/:projectId/:id/checklist", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 300) : "";
    if (!text) throw new TaskError("Type the item");
    const n = (await pool.query(`SELECT COUNT(*)::int AS n, COALESCE(MAX(sort_order), 0) AS top FROM task_checklist_items WHERE task_id = $1`, [t.id])).rows[0];
    if (n.n >= 100) throw new TaskError("Up to 100 checklist items");
    const row = (await pool.query(`INSERT INTO task_checklist_items (task_id, text, sort_order) VALUES ($1, $2, $3) RETURNING id, text, done`, [t.id, text, Number(n.top) + 1])).rows[0];
    await logActivity(t.id, me(req), `added "${text}" to the checklist`);
    res.status(201).json(row);
  } catch (err) {
    sendError(res, err, "Failed to add the item", "POST /tasks/:projectId/:id/checklist");
  }
});

// PUT /api/tasks/:projectId/:id/checklist/order { ids }
router.put("/:projectId/:id/checklist/order", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    for (const [i, cid] of ids.entries()) await pool.query(`UPDATE task_checklist_items SET sort_order = $3 WHERE id::text = $1 AND task_id = $2`, [cid, t.id, i]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to reorder", "PUT /tasks/:projectId/:id/checklist/order");
  }
});

router.patch("/:projectId/:id/checklist/:itemId", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 300) : null;
    if (text === "") throw new TaskError("Type the item");
    const done = typeof req.body?.done === "boolean" ? req.body.done : null;
    const row = (await pool.query(`UPDATE task_checklist_items SET text = COALESCE($3, text), done = COALESCE($4, done) WHERE id::text = $1 AND task_id = $2 RETURNING id, text, done`, [req.params.itemId, t.id, text, done])).rows[0];
    if (!row) throw new TaskError("Item not found", 404);
    if (done !== null) await logActivity(t.id, me(req), `${done ? "ticked" : "unticked"} "${row.text}"`);
    res.json(row);
  } catch (err) {
    sendError(res, err, "Failed to save the item", "PATCH /tasks/:projectId/:id/checklist/:itemId");
  }
});

router.delete("/:projectId/:id/checklist/:itemId", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    await pool.query(`DELETE FROM task_checklist_items WHERE id::text = $1 AND task_id = $2`, [req.params.itemId, t.id]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to remove the item", "DELETE /tasks/:projectId/:id/checklist/:itemId");
  }
});

// POST /api/tasks/:projectId/:id/checklist/:itemId/promote — the item becomes its own task (same
// bucket) and leaves the checklist.
router.post("/:projectId/:id/checklist/:itemId/promote", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const item = (await pool.query(`DELETE FROM task_checklist_items WHERE id::text = $1 AND task_id = $2 RETURNING text`, [req.params.itemId, t.id])).rows[0];
    if (!item) throw new TaskError("Item not found", 404);
    const row = (await pool.query(
      `INSERT INTO tasks (project_id, title, status, priority, bucket_id, sort_order, created_by) VALUES ($1, $2, 'todo', 'medium', $3, $4, $5) RETURNING id`,
      [t.project_id, item.text, t.bucket_id, Number(t.sort_order ?? 0) + 0.5, me(req)])).rows[0];
    await logActivity(row.id, me(req), `created the task from a checklist item on "${t.title}"`);
    await logActivity(t.id, me(req), `made "${item.text}" its own task`);
    res.status(201).json(mapRow(await loadTask(row.id)));
  } catch (err) {
    sendError(res, err, "Failed to make it a task", "POST /tasks/:projectId/:id/checklist/:itemId/promote");
  }
});

// POST /api/tasks/:projectId/:id/attachments — multipart "files" (kept in the project's SharePoint
// folder, Documents/Tasks), or JSON { url, name } for a link.
router.post("/:projectId/:id/attachments", documentUpload.array("files", 10), async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const out: any[] = [];
    if (files.length) {
      for (const f of files) {
        const url = `/uploads/documents/${f.filename}`;
        await storeUpload(url, { projectId: t.project_id, folder: "Documents", subPath: ["Tasks"] }, f.originalname);
        out.push((await pool.query(`INSERT INTO task_attachments (task_id, kind, name, url, file_type, file_size, added_by) VALUES ($1, 'file', $2, $3, $4, $5, $6) RETURNING *`, [t.id, f.originalname, url, f.mimetype, f.size, me(req)])).rows[0]);
      }
      await logActivity(t.id, me(req), `attached ${files.map((f) => f.originalname).join(", ")}`);
    } else {
      const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
      if (!/^https?:\/\/\S+$/i.test(url)) throw new TaskError("Enter a link starting with https://");
      const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 200) : url.slice(0, 200);
      out.push((await pool.query(`INSERT INTO task_attachments (task_id, kind, name, url, added_by) VALUES ($1, 'link', $2, $3, $4) RETURNING *`, [t.id, name, url, me(req)])).rows[0]);
      await logActivity(t.id, me(req), `added the link ${name}`);
    }
    res.status(201).json(out.map(mapAttachment));
  } catch (err) {
    for (const f of files) fs.promises.unlink(f.path).catch(() => {});
    sendError(res, err, "Failed to attach", "POST /tasks/:projectId/:id/attachments");
  }
});

router.delete("/:projectId/:id/attachments/:attId", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const row = (await pool.query(`DELETE FROM task_attachments WHERE id::text = $1 AND task_id = $2 RETURNING name`, [req.params.attId, t.id])).rows[0];
    if (row) await logActivity(t.id, me(req), `removed ${row.name}`);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to remove it", "DELETE /tasks/:projectId/:id/attachments/:attId");
  }
});

// POST /api/tasks/:projectId/:id/comments { body } — @mentioned team members, and the task's
// assignees, are told (in-app, and by email or in their daily digest).
router.post("/:projectId/:id/comments", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const body = typeof req.body?.body === "string" ? req.body.body.trim().slice(0, 4000) : "";
    if (!body) throw new TaskError("Write a comment");
    const author = me(req);
    const authorEmail = ((req as any).user?.email || "").toLowerCase();
    const row = (await pool.query(`INSERT INTO task_comments (task_id, author_name, author_email, body) VALUES ($1, $2, $3, $4) RETURNING *`, [t.id, author, authorEmail, body])).rows[0];
    res.status(201).json({ id: row.id, author: row.author_name, authorEmail: row.author_email, body: row.body, createdAt: row.created_at });
    const project = (await pool.query(`SELECT name FROM projects WHERE id = $1`, [t.project_id])).rows[0];
    const where = `"${t.title}"${project ? ` on ${project.name}` : ""}`;
    const mentioned = mentionedNames(body);
    const owners = (t.assignees?.length ? t.assignees : t.assignee ? [t.assignee] : []).filter((n: string) => !mentioned.includes(n));
    const link = taskLink(t.project_id, t.id);
    await notifyTeamMembers(mentioned, { type: "task-mention", title: "You were mentioned", details: `${author} mentioned you on ${where}: ${body.slice(0, 200)}`, projectId: t.project_id, link }, { exceptEmail: authorEmail });
    await notifyTeamMembers(owners, { type: "task-comment", title: "New comment on your task", details: `${author} on ${where}: ${body.slice(0, 200)}`, projectId: t.project_id, link }, { exceptEmail: authorEmail });
    const emails = (names: string[]) => names.map((n) => emailForTeamMember(n)).filter((e): e is string => !!e && e.toLowerCase() !== authorEmail);
    void emailTaskComment(t.id, emails(mentioned), "You were mentioned", author, body);
    void emailTaskComment(t.id, emails(owners), "New comment on your task", author, body);
  } catch (err) {
    sendError(res, err, "Failed to add the comment", "POST /tasks/:projectId/:id/comments");
  }
});

// POST /api/tasks/:projectId/:id/copy { projectId? } — a copy (on this or another project), not started.
// POST /api/tasks/:projectId/:id/move { projectId } — moves it to another project.
async function targetProject(req: Request): Promise<string> {
  const target = typeof req.body?.projectId === "string" && req.body.projectId ? req.body.projectId : req.params.projectId;
  const p = (await pool.query(`SELECT id FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [target])).rows[0];
  if (!p) throw new TaskError("Project not found", 404);
  if (isTech(req) && !(await techMayAccessProject(p.id))) throw new TaskError("You can't add tasks to that project", 403);
  return p.id;
}
router.post("/:projectId/:id/copy", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    const target = await targetProject(req);
    const same = target === t.project_id;
    const bucket = same ? t.bucket_id : (await bucketsFor(target))[0].id;
    const row = (await pool.query(
      `INSERT INTO tasks (project_id, title, description, assignee, assignees, status, priority, due_date, start_date, label_ids, bucket_id, sort_order, show_checklist, notes_internal, created_by, subcontractor_id)
       VALUES ($1, $2, $3, $4, $5, 'todo', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [target, t.title, t.description, t.assignee, t.assignees || [], t.priority, t.due_date, t.start_date, same ? t.label_ids : [], bucket, Number(t.sort_order ?? 0) + 0.5, t.show_checklist, t.notes_internal, me(req), same ? t.subcontractor_id : null])).rows[0];
    await pool.query(`INSERT INTO task_checklist_items (task_id, text, done, sort_order) SELECT $2, text, FALSE, sort_order FROM task_checklist_items WHERE task_id = $1`, [t.id, row.id]);
    await logActivity(row.id, me(req), `copied the task from "${t.title}"`);
    res.status(201).json(mapRow(await loadTask(row.id)));
    void syncTaskToCalendar(row.id);
  } catch (err) {
    sendError(res, err, "Failed to copy the task", "POST /tasks/:projectId/:id/copy");
  }
});
router.post("/:projectId/:id/move", async (req: Request, res: Response) => {
  try {
    const t = await taskIn(req.params.projectId, req.params.id);
    if (t.cams_request_id || t.maintenance_key) throw new TaskError("CAMS tasks stay on their project");
    const target = await targetProject(req);
    if (target === t.project_id) throw new TaskError("Choose another project");
    const bucket = (await bucketsFor(target))[0].id;
    // Labels, the bucket and the contractor company belong to the old project, so they don't go along.
    await pool.query(`UPDATE tasks SET project_id = $2, bucket_id = $3, label_ids = '{}', subcontractor_id = NULL, updated_at = NOW() WHERE id = $1`, [t.id, target, bucket]);
    const name = (await pool.query(`SELECT name FROM projects WHERE id = $1`, [target])).rows[0]?.name;
    await logActivity(t.id, me(req), `moved the task to ${name ?? "another project"}`);
    res.json(mapRow(await loadTask(t.id)));
    void syncTaskToCalendar(t.id);
  } catch (err) {
    sendError(res, err, "Failed to move the task", "POST /tasks/:projectId/:id/move");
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
