import type { Request } from "express";
import pool from "../db";

// Demo data (F24) was removed in INT-25 with its switch and seed script. The is_demo columns and these
// filters stay (harmless: no row is demo any more); a read with demo=0 still leaves demo rows out.
export const hideDemo = (req: Request) => req.query.demo === "0";

// " AND NOT <col>" when demo rows are hidden, otherwise "". col is a trusted column reference.
export const demoClause = (req: Request, col: string) => (hideDemo(req) ? ` AND NOT ${col}` : "");

export async function isDemoProject(projectId: string): Promise<boolean> {
  const r = await pool.query(`SELECT is_demo FROM projects WHERE id::text = $1`, [projectId]);
  return r.rows[0]?.is_demo === true;
}
