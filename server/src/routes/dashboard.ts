import { Router, Request, Response } from "express";
import pool from "../db";
import { dashboardCharts } from "../lib/dashboardCharts";
import { demoClause } from "../lib/demo";
import { requireAdmin } from "../lib/roles";

// GET /api/dashboard/ops — the Project pipeline's "Support tasks closed (30 days)". No money, so
// it's the same for both roles.
const router = Router();

router.get("/ops", async (req: Request, res: Response) => {
  try {
    const closed = await pool.query(
      `SELECT COUNT(*)::int AS n FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL${demoClause(req, "p.is_demo")} AND (p.project_stage = 'support' OR p.is_sla_item)
         AND t.status = 'complete' AND t.completed_at >= NOW() - INTERVAL '30 days'`
    );
    res.json({ supportTasksClosed30d: closed.rows[0].n });
  } catch (err) {
    console.error("GET /dashboard/ops error:", err);
    res.status(500).json({ error: "Failed to load the dashboard" });
  }
});

// GET /api/dashboard/charts — the dashboard's Sales, Projects and Support charts (F31). The
// Dashboard is admins only (EEST-030: technicians land on My Tasks).
router.get("/charts", requireAdmin, async (req: Request, res: Response) => {
  try { res.json(await dashboardCharts(req)); }
  catch (err) { console.error("GET /dashboard/charts error:", err); res.status(500).json({ error: "Failed to load the dashboard" }); }
});

export default router;
