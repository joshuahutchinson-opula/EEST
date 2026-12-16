import { Router, Request, Response } from "express";
import pool from "../db";
import { clearDashboardCache, dashboardCharts, loadStaleDays } from "../lib/dashboardCharts";
import { demoClause } from "../lib/demo";
import { requireAdmin, sessionUserName } from "../lib/roles";

// GET /api/dashboard/ops — the Project pipeline's "Support tasks closed (30 days)". No money, so
// it's the same for both roles.
const router = Router();

router.get("/ops", async (req: Request, res: Response) => {
  try {
    const closed = await pool.query(
      `SELECT COUNT(*)::int AS n FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL${demoClause(req, "p.is_demo")} AND p.project_stage = 'support'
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

// PUT /api/dashboard/stale-days { proposal, negotiation } — EEST-026, admins only: days in the stage
// after which a deal counts as stale on the Proposal & Negotiation widget.
router.put("/stale-days", requireAdmin, async (req: Request, res: Response) => {
  try {
    const current = await loadStaleDays();
    const next = { ...current };
    for (const stage of ["proposal", "negotiation"] as const) {
      const raw = req.body?.[stage];
      if (raw === undefined) continue;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 730) return res.status(400).json({ error: "Enter a whole number of days from 1 to 730" });
      next[stage] = n;
    }
    await pool.query(
      `INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ('sales.stale_days', $1::jsonb, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [JSON.stringify(next), sessionUserName(req)]
    );
    clearDashboardCache();
    res.json(next);
  } catch (err) {
    console.error("PUT /dashboard/stale-days error:", err);
    res.status(500).json({ error: "Failed to save" });
  }
});

export default router;
