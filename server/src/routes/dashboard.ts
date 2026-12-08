import { Router, Request, Response } from "express";
import pool from "../db";
import { dashboardCharts } from "../lib/dashboardCharts";
import { demoClause } from "../lib/demo";

// GET /api/dashboard/ops — everything the Ops Dashboard's Now, Pulse and Next panels need, plus
// the Pipeline's "Support tasks closed (30 days)", in one request (it used to be one request per
// project for tasks and another for commissioning). Projects pipeline only; no dollar values, so
// it's the same for both roles.
const router = Router();

export const STALLED_DAYS = 7;
export const PENDING_DAYS = 5;
export const LOOKAHEAD_DAYS = 14;

// "Today" is the calendar day in Jamaica.
const TODAY = `(NOW() AT TIME ZONE 'America/Jamaica')::date`;

const daysSince = (d: unknown) => (d ? (Date.now() - new Date(String(d)).getTime()) / 86_400_000 : 0);

router.get("/ops", async (req: Request, res: Response) => {
  const demo = demoClause(req, "is_demo");
  const ACTIVE_PROJECTS = `SELECT id FROM projects WHERE pipeline_type = 'project' AND deleted_at IS NULL${demo}`;
  try {
    const [projects, overdue, commissioning, next, supportClosed] = await Promise.all([
      // Each project's last activity: the latest of its own update, task changes, install device
      // changes, change orders and documents.
      pool.query(
        `SELECT p.id, p.name, p.project_stage, p.stage_history, p.created_at,
                GREATEST(
                  p.updated_at,
                  (SELECT MAX(t.updated_at) FROM tasks t WHERE t.project_id = p.id),
                  (SELECT MAX(d.updated_at) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id),
                  (SELECT MAX(co.updated_at) FROM change_orders co WHERE co.project_id = p.id),
                  (SELECT MAX(doc.created_at) FROM documents doc WHERE doc.project_id = p.id)
                ) AS last_activity
         FROM projects p WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL${demo}`
      ),
      pool.query(
        `SELECT COUNT(*)::int AS tasks, COUNT(*) FILTER (WHERE subcontractor_id IS NOT NULL)::int AS sub_tasks
         FROM tasks WHERE project_id IN (${ACTIVE_PROJECTS}) AND status <> 'complete' AND due_date IS NOT NULL AND due_date::date < ${TODAY}`
      ),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM commissioning_checklists
         WHERE project_id IN (${ACTIVE_PROJECTS}) AND status = 'pending' AND created_at <= NOW() - make_interval(days => $1)`,
        [PENDING_DAYS]
      ),
      pool.query(
        `SELECT name AS label, 'Project due' AS sublabel, to_char(due_date, 'YYYY-MM-DD') AS date FROM projects
         WHERE pipeline_type = 'project' AND deleted_at IS NULL${demo} AND due_date BETWEEN ${TODAY} AND ${TODAY} + $1::int
         UNION ALL
         SELECT title, 'Task due', to_char(due_date::date, 'YYYY-MM-DD') FROM tasks
         WHERE project_id IN (${ACTIVE_PROJECTS}) AND status <> 'complete' AND due_date::date BETWEEN ${TODAY} AND ${TODAY} + $1::int
         ORDER BY date, label`,
        [LOOKAHEAD_DAYS]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL${demo} AND p.project_stage = 'support'
           AND t.status = 'complete' AND t.completed_at >= NOW() - INTERVAL '30 days'`
      ),
    ]);

    const rows = projects.rows;
    const history = (p: any): { stage: string; date: string }[] => (Array.isArray(p.stage_history) ? p.stage_history : []);
    const stalled = rows.filter((p) => p.project_stage !== "complete" && daysSince(p.last_activity) >= STALLED_DAYS);
    const stageCounts: Record<string, number> = {};
    for (const p of rows) if (p.project_stage) stageCounts[p.project_stage] = (stageCounts[p.project_stage] || 0) + 1;
    const avgDaysInStage = rows.length
      ? Math.round(rows.reduce((sum, p) => {
          const current = [...history(p)].reverse().find((h) => h.stage === p.project_stage);
          return sum + daysSince(current?.date || p.created_at);
        }, 0) / rows.length)
      : 0;
    const closedThisWeek = rows.filter((p) => {
      const last = history(p)[history(p).length - 1];
      return p.project_stage === "complete" && last?.stage === "complete" && daysSince(last.date) <= 7;
    }).length;

    res.json({
      thresholds: { stalledDays: STALLED_DAYS, pendingDays: PENDING_DAYS, lookaheadDays: LOOKAHEAD_DAYS },
      now: {
        overdueTasks: overdue.rows[0].tasks,
        overdueSubcontractorTasks: overdue.rows[0].sub_tasks,
        stalledProjects: stalled.length,
        pendingCommissioning: commissioning.rows[0].n,
      },
      pulse: {
        stageCounts,
        avgDaysInStage,
        newThisWeek: rows.filter((p) => daysSince(p.created_at) <= 7).length,
        closedThisWeek,
      },
      next: next.rows,
      supportTasksClosed30d: supportClosed.rows[0].n,
    });
  } catch (err) {
    console.error("GET /dashboard/ops error:", err);
    res.status(500).json({ error: "Failed to load the dashboard" });
  }
});

// GET /api/dashboard/charts — the dashboard's Sales (admins only), Projects and Support charts (F31).
router.get("/charts", async (req: Request, res: Response) => {
  try { res.json(await dashboardCharts(req)); }
  catch (err) { console.error("GET /dashboard/charts error:", err); res.status(500).json({ error: "Failed to load the dashboard" }); }
});

export default router;
