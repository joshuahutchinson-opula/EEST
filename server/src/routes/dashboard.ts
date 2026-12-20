import { Router, Request, Response } from "express";
import pool from "../db";
import { dashboardCharts } from "../lib/dashboardCharts";
import { demoClause } from "../lib/demo";
import { requireAdmin } from "../lib/roles";
import { cams, isCamsConfigured } from "../lib/cams";
import { camsPublicUrl } from "../lib/camsPublicUrl";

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
// GET /api/dashboard/cams-offline — Dashboard › Support: each linked client's devices that CAMS
// shows as Offline, by site (read from CAMS's site-assets on each load). 502 "Couldn't load from
// CAMS" when any client can't be read, so no wrong number is shown.
router.get("/cams-offline", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (!isCamsConfigured()) return res.status(502).json({ error: "Couldn't load from CAMS" });
    const clients = (await pool.query(
      `SELECT id, name, code, cams_client_id FROM clients WHERE cams_client_id IS NOT NULL AND NOT archived${demoClause(req, "is_demo")} ORDER BY lower(COALESCE(NULLIF(code, ''), name))`)).rows;
    const sites = (await pool.query(`SELECT client_id, name, cams_zone_id FROM client_sites WHERE cams_zone_id IS NOT NULL AND NOT archived`)).rows;
    type Asset = { type: string; name: string; status?: string | null; zone?: string | null; zone_id: number | null };
    let lists: Asset[][];
    try { lists = await Promise.all(clients.map((c) => cams<Asset[]>("GET", `/site-assets?client_id=${encodeURIComponent(c.cams_client_id)}`))); }
    catch { return res.status(502).json({ error: "Couldn't load from CAMS" }); }
    if (lists.some((l) => !Array.isArray(l))) return res.status(502).json({ error: "Couldn't load from CAMS" });
    const out = clients.map((c, i) => {
      const offline = lists[i].filter((a) => String(a.status || "").trim().toLowerCase() === "offline");
      const bySite = new Map<string, { name: string; type: string }[]>();
      for (const a of offline) {
        const site = sites.find((s) => s.client_id === c.id && s.cams_zone_id === a.zone_id)?.name || a.zone || "No site";
        bySite.set(site, [...(bySite.get(site) || []), { name: a.name, type: a.type }]);
      }
      return { id: c.id, code: c.code || c.name, name: c.name, offline: offline.length,
        sites: [...bySite.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([name, devices]) => ({ name, devices: devices.sort((x, y) => x.name.localeCompare(y.name)) })) };
    });
    res.json({ camsUrl: camsPublicUrl(), total: out.reduce((n, c) => n + c.offline, 0), clients: out.filter((c) => c.offline > 0) });
  } catch (err) {
    console.error("GET /dashboard/cams-offline error:", err);
    res.status(502).json({ error: "Couldn't load from CAMS" });
  }
});

router.get("/charts", requireAdmin, async (req: Request, res: Response) => {
  try { res.json(await dashboardCharts(req)); }
  catch (err) { console.error("GET /dashboard/charts error:", err); res.status(500).json({ error: "Failed to load the dashboard" }); }
});

export default router;
