import type { Request } from "express";
import pool from "../db";

// Demo data (F24). Rows seeded by scripts/seedDemo.ts carry is_demo. The browser's "Show demo data"
// switch, when off, adds demo=0 to every read; lists, dashboards, counts and search then leave demo
// rows out.
export const hideDemo = (req: Request) => req.query.demo === "0";

// " AND NOT <col>" when demo rows are hidden, otherwise "". col is a trusted column reference.
export const demoClause = (req: Request, col: string) => (hideDemo(req) ? ` AND NOT ${col}` : "");

export async function isDemoProject(projectId: string): Promise<boolean> {
  const r = await pool.query(`SELECT is_demo FROM projects WHERE id::text = $1`, [projectId]);
  return r.rows[0]?.is_demo === true;
}
