import type { Request } from "express";
import pool from "../db";
import { sessionUserName } from "./roles";

// One entry in a project's audit trail, recorded as the signed-in user.
export async function logProjectAudit(req: Request, projectId: string, event: string, details: string, db: { query: typeof pool.query } = pool): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, $2, $3, $4, $5)`,
    [projectId, event, details, sessionUserName(req), (req as any).user?.email || null]
  );
}
