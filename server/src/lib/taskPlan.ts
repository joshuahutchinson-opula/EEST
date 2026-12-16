import pool from "../db";
import { TEAM_MEMBERS } from "./teamMembers";

// Planner-style tasks (EEST-019): buckets, labels, repeats and the activity log. Status and priority
// keep their stored values; these are the names people see.
export const PROGRESS_LABEL: Record<string, string> = { todo: "Not started", "in-progress": "In progress", review: "In progress", complete: "Completed" };
export const PRIORITY_LABEL: Record<string, string> = { urgent: "Urgent", high: "Important", medium: "Medium", low: "Low" };
export const PRIORITIES = ["urgent", "high", "medium", "low"];
export const STATUSES = ["todo", "in-progress", "review", "complete"];
export const MAX_LABELS = 25;
export const REPEAT_FREQS = ["daily", "weekdays", "weekly", "monthly", "yearly", "custom"] as const;
export type Repeat = { freq: (typeof REPEAT_FREQS)[number]; every?: number; unit?: "day" | "week" | "month" | "year" };

export class TaskError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

// A project's buckets, creating its "Tasks" bucket if it has none (new projects start with one).
export async function bucketsFor(projectId: string): Promise<{ id: string; name: string; sort_order: number }[]> {
  let rows = (await pool.query(`SELECT id, name, sort_order FROM task_buckets WHERE project_id = $1 ORDER BY sort_order, created_at`, [projectId])).rows;
  if (!rows.length) {
    await pool.query(`INSERT INTO task_buckets (project_id, name, sort_order) SELECT $1, 'Tasks', 0 WHERE NOT EXISTS (SELECT 1 FROM task_buckets WHERE project_id = $1)`, [projectId]);
    rows = (await pool.query(`SELECT id, name, sort_order FROM task_buckets WHERE project_id = $1 ORDER BY sort_order, created_at`, [projectId])).rows;
    await pool.query(`UPDATE tasks SET bucket_id = $2 WHERE project_id = $1 AND bucket_id IS NULL`, [projectId, rows[0].id]);
  }
  return rows;
}

export function parseRepeat(v: unknown): Repeat | null {
  if (v === null || v === undefined || v === "") return null;
  const r = v as Partial<Repeat>;
  if (!r || !REPEAT_FREQS.includes(r.freq as any)) throw new TaskError("Repeat must be daily, weekdays, weekly, monthly, yearly or custom");
  const every = Math.max(1, Math.min(99, Math.floor(Number(r.every ?? 1)) || 1));
  if (r.freq === "custom") {
    if (!["day", "week", "month", "year"].includes(String(r.unit))) throw new TaskError("A custom repeat needs days, weeks, months or years");
    return { freq: "custom", every, unit: r.unit };
  }
  return { freq: r.freq as Repeat["freq"], ...(every > 1 ? { every } : {}) };
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
// The next due date of a repeating task, from its due date (or today when it has none).
export function nextDue(repeat: Repeat, from: string | null): string {
  const d = new Date(`${from ?? ymd(new Date())}T12:00:00Z`);
  const n = repeat.every ?? 1;
  const unit = repeat.freq === "custom" ? repeat.unit : ({ daily: "day", weekly: "week", monthly: "month", yearly: "year" } as Record<string, string>)[repeat.freq];
  if (repeat.freq === "weekdays") {
    do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  } else if (unit === "day") d.setUTCDate(d.getUTCDate() + n);
  else if (unit === "week") d.setUTCDate(d.getUTCDate() + 7 * n);
  else if (unit === "month") d.setUTCMonth(d.getUTCMonth() + n);
  else d.setUTCFullYear(d.getUTCFullYear() + n);
  return ymd(d);
}

export async function logActivity(taskId: string, user: string, action: string): Promise<void> {
  await pool.query(`INSERT INTO task_activity (task_id, user_name, action) VALUES ($1, $2, $3)`, [taskId, user, action]).catch(() => {});
}

// Team members @mentioned in a comment ("@Joshua").
export function mentionedNames(body: string): string[] {
  const found = new Set<string>();
  for (const m of body.matchAll(/@([A-Za-z][\w'-]*)/g)) {
    const member = TEAM_MEMBERS.find((t) => t.name.toLowerCase() === m[1].toLowerCase());
    if (member) found.add(member.name);
  }
  return [...found];
}

// Validated assignees: team members only, no repeats.
export function parseAssignees(v: unknown): string[] {
  if (!Array.isArray(v)) throw new TaskError("Assignees must be a list");
  const names = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  for (const n of names) if (!TEAM_MEMBERS.some((t) => t.name === n)) throw new TaskError(`${n} isn't on the team`);
  return names.slice(0, 20);
}

// Completing a repeating task creates its next one (once): the same task with the next due date
// (start date moved by as much), not started, its checklist unticked. Returns the new task's id.
export async function repeatTask(t: any, by: string): Promise<string | null> {
  if (!t.repeat) return null;
  if ((await pool.query(`SELECT 1 FROM tasks WHERE repeated_from = $1`, [t.id])).rows.length) return null;
  const due = t.due_date ? new Date(t.due_date).toISOString().slice(0, 10) : null;
  const nextDueDay = nextDue(t.repeat, due);
  const shift = due ? Date.parse(nextDueDay) - Date.parse(due) : 0;
  const start = t.start_date ? new Date(new Date(t.start_date).getTime() + shift).toISOString().slice(0, 10) : null;
  const row = (await pool.query(
    `INSERT INTO tasks (project_id, title, description, assignee, assignees, subcontractor_id, status, priority, due_date, start_date, repeat, label_ids, bucket_id, sort_order, show_checklist, notes_internal, created_by, repeated_from)
     SELECT project_id, title, description, assignee, assignees, subcontractor_id, 'todo', priority, $2, $3, repeat, label_ids, bucket_id, sort_order, show_checklist, notes_internal, $4, id FROM tasks WHERE id = $1 RETURNING id`,
    [t.id, nextDueDay, start, by]
  )).rows[0];
  await pool.query(`INSERT INTO task_checklist_items (task_id, text, done, sort_order) SELECT $2, text, FALSE, sort_order FROM task_checklist_items WHERE task_id = $1`, [t.id, row.id]);
  await logActivity(row.id, by, `created this repeat of the task (due ${nextDueDay})`);
  return row.id;
}
