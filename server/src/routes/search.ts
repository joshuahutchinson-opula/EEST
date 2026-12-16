import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech } from "../lib/roles";
import { demoClause } from "../lib/demo";

// GET /api/search?q= — top-bar search across projects, clients, catalog devices and as-built
// serial/MAC numbers, and inventory units by serial/MAC. Tech results leave out Sales projects (and clients they only have Sales
// work with); no prices or contacts are returned.
const router = Router();
const LIMIT = 8;

router.get("/", async (req: Request, res: Response) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) return res.json({ projects: [], clients: [], devices: [], serials: [], units: [] });
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const tech = isTech(req);
  const projectScope = (tech ? "AND p.pipeline_type = 'project'" : "") + demoClause(req, "p.is_demo");
  try {
    const [projects, clients, devices, serials, units] = await Promise.all([
      pool.query(
        `SELECT p.id, p.name, p.client, p.pipeline_type, p.project_stage, p.stage FROM projects p
         WHERE p.deleted_at IS NULL ${projectScope} AND (p.name ILIKE $1 OR p.client ILIKE $1 OR p.location ILIKE $1 OR EXISTS (SELECT 1 FROM clients c WHERE c.id = p.client_id AND c.code ILIKE $1))
         ORDER BY p.updated_at DESC LIMIT ${LIMIT}`,
        [like]
      ),
      pool.query(
        `SELECT c.id, c.name, c.code, (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id AND p.deleted_at IS NULL ${projectScope})::int AS project_count
         FROM clients c WHERE (c.name ILIKE $1 OR c.code ILIKE $1)${demoClause(req, "c.is_demo")} ORDER BY COALESCE(lower(c.code) = lower($2), FALSE) DESC, lower(c.name) LIMIT ${LIMIT * 2}`,
        [like, q]
      ),
      pool.query(
        `SELECT id, manufacturer, model, sku, category FROM devices
         WHERE discontinued = FALSE AND (model ILIKE $1 OR manufacturer ILIKE $1 OR sku ILIKE $1 OR (manufacturer || ' ' || model) ILIKE $1)
         ORDER BY manufacturer, model LIMIT ${LIMIT}`,
        [like]
      ),
      pool.query(
        `SELECT d.id, d.name, d.serial_number, d.mac_address, p.id AS project_id, p.name AS project_name FROM install_devices d
         JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
         WHERE p.deleted_at IS NULL ${projectScope} AND (d.serial_number ILIKE $1 OR d.mac_address ILIKE $1)
         ORDER BY d.serial_number LIMIT ${LIMIT}`,
        [like]
      ),
      pool.query(
        `SELECT id, name, serial_number, mac_address, status FROM inventory_items
         WHERE kind = 'unit' AND (serial_number ILIKE $1 OR mac_address ILIKE $1)${demoClause(req, "is_demo")}
         ORDER BY serial_number LIMIT ${LIMIT}`,
        [like]
      ),
    ]);
    res.json({
      projects: projects.rows.map((p) => ({ id: p.id, name: p.name, client: p.client, pipelineType: p.pipeline_type, stage: p.pipeline_type === "project" ? p.project_stage : p.stage })),
      // EEST-030: the Clients tab is admins only, so techs get no client results.
      clients: clients.rows.filter(() => !tech).slice(0, LIMIT).map((c) => ({ id: c.id, name: c.name, code: c.code || undefined, projectCount: c.project_count })),
      devices: devices.rows.map((d) => ({ id: d.id, name: `${d.manufacturer || ""} ${d.model}`.trim(), sku: d.sku || undefined, category: d.category })),
      units: units.rows.map((u) => ({ id: u.id, name: u.name, serialNumber: u.serial_number || undefined, macAddress: u.mac_address || undefined, status: u.status })),
      serials: serials.rows.map((s) => ({ id: s.id, deviceName: s.name, serialNumber: s.serial_number || undefined, macAddress: s.mac_address || undefined, projectId: s.project_id, projectName: s.project_name })),
    });
  } catch (err) {
    console.error("GET /search error:", err);
    res.status(500).json({ error: "Search failed" });
  }
});

export default router;
