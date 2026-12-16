import pool from "../db";
import { graph, GraphError, isGraphConfigured } from "./graph";
import { emailForTeamMember } from "./team";

// Jamaica (UTC-5, no daylight saving), as a Windows time zone name, which Graph always accepts.
export const CALENDAR_TIME_ZONE = "SA Pacific Standard Time";

const appBaseUrl = () => process.env.APP_BASE_URL || "";

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const day = (v: unknown) => new Date(v as string).toISOString().slice(0, 10);

// An all-day event from the start date (when set and not after the due date) to the due date (EEST-019).
function taskEventBody(t: any) {
  const due = day(t.due_date);
  const start = t.start_date && day(t.start_date) <= due ? day(t.start_date) : due;
  const done = t.status === "complete";
  return {
    subject: `${done ? "Done: " : "Task due: "}${t.title} (${t.project_name})`,
    isAllDay: true,
    start: { dateTime: `${start}T00:00:00`, timeZone: CALENDAR_TIME_ZONE },
    end: { dateTime: `${nextDay(due)}T00:00:00`, timeZone: CALENDAR_TIME_ZONE },
    showAs: "free",
    categories: ["Operations Center Task"],
    body: { contentType: "text", content: `${t.description || ""}\n\nProject: ${t.project_name}\nPriority: ${t.priority}\nStatus: ${t.status}${appBaseUrl() ? `\n${appBaseUrl()}` : ""}`.trim() },
  };
}

const dropEvent = async (taskId: string, email: string, eventId: string) => {
  await graph("DELETE", `/users/${encodeURIComponent(email)}/events/${eventId}`).catch((err) => { if (!(err instanceof GraphError && err.status === 404)) throw err; });
  await pool.query(`DELETE FROM task_assignee_events WHERE task_id = $1 AND user_email = $2`, [taskId, email]);
};

// Keeps a task's Outlook events in step with the task (unless the task has outlook_sync off or is on
// a demo project): one on each assignee's calendar (EEST-019: every assignee, not only the first)
// while it has a due date, updated when it changes, removed from anyone no longer assigned. Best
// effort: failures are logged, never thrown at callers.
export async function syncTaskToCalendar(taskId: string): Promise<void> {
  if (!isGraphConfigured()) return;
  try {
    const task = (await pool.query(`SELECT t.*, p.name AS project_name, p.is_demo FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1`, [taskId])).rows[0];
    const links: { user_email: string; event_id: string }[] = (await pool.query(`SELECT user_email, event_id FROM task_assignee_events WHERE task_id = $1`, [taskId])).rows;
    const names: string[] = task ? (task.assignees?.length ? task.assignees : task.assignee ? [task.assignee] : []) : [];
    const wanted = task && task.due_date && task.outlook_sync !== false && !task.is_demo
      ? [...new Set(names.map((n) => emailForTeamMember(n)).filter((e): e is string => !!e))] : [];
    for (const l of links) if (!wanted.includes(l.user_email)) await dropEvent(taskId, l.user_email, l.event_id);
    for (const email of wanted) {
      const link = links.find((l) => l.user_email === email);
      if (link) {
        try {
          await graph("PATCH", `/users/${encodeURIComponent(email)}/events/${link.event_id}`, taskEventBody(task));
          await pool.query(`UPDATE task_assignee_events SET synced_at = NOW() WHERE task_id = $1 AND user_email = $2`, [taskId, email]);
          continue;
        } catch (err) {
          if (!(err instanceof GraphError && err.status === 404)) throw err;
          // Deleted in Outlook: recreate it.
        }
      }
      const created = await graph<{ id: string }>("POST", `/users/${encodeURIComponent(email)}/events`, taskEventBody(task));
      await pool.query(
        `INSERT INTO task_assignee_events (task_id, user_email, event_id, synced_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (task_id, user_email) DO UPDATE SET event_id = EXCLUDED.event_id, synced_at = NOW()`,
        [taskId, email, created.id]
      );
    }
  } catch (err) {
    console.error(`[calendar] Failed to sync task ${taskId}:`, err);
  }
}

// Call before deleting a task (its event rows cascade away with it).
export async function removeTaskFromCalendar(taskId: string): Promise<void> {
  if (!isGraphConfigured()) return;
  try {
    const links = (await pool.query(`SELECT user_email, event_id FROM task_assignee_events WHERE task_id = $1`, [taskId])).rows;
    for (const l of links) await dropEvent(taskId, l.user_email, l.event_id);
  } catch (err) {
    console.error(`[calendar] Failed to remove task ${taskId} from calendar:`, err);
  }
}
