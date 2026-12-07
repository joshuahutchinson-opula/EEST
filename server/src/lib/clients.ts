import pool from "../db";
import { isPlaceholderClient } from "./clientNames";

// Links a project to the client record matching its client name (case-insensitive), creating
// the record if it's a new client. Called after a project is created or its client changes.
export async function linkProjectClient(projectId: string): Promise<void> {
  const project = (await pool.query(`SELECT client FROM projects WHERE id = $1`, [projectId])).rows[0];
  const name = String(project?.client || "").trim();
  if (!name || isPlaceholderClient(name)) {
    await pool.query(`UPDATE projects SET client_id = NULL WHERE id = $1`, [projectId]);
    return;
  }
  const found = await pool.query(
    `INSERT INTO clients (name) VALUES ($1)
     ON CONFLICT ((lower(trim(name)))) DO UPDATE SET updated_at = clients.updated_at
     RETURNING id`,
    [name]
  );
  await pool.query(`UPDATE projects SET client_id = $2 WHERE id = $1`, [projectId, found.rows[0].id]);
}

// Keeps a project's site (F22) in step with its client and location. A picked site (siteId) that
// belongs to the project's client sets both site_id and location (the site's name); otherwise the
// project is linked to its client's site whose name matches the location, or to none.
export async function linkProjectSite(projectId: string, siteId?: unknown): Promise<void> {
  if (typeof siteId === "string" && siteId) {
    const picked = await pool.query(
      `UPDATE projects p SET site_id = s.id, location = s.name FROM client_sites s
       WHERE p.id = $1 AND s.id::text = $2 AND s.client_id = p.client_id RETURNING p.id`,
      [projectId, siteId]
    );
    if (picked.rows.length) return;
  }
  await pool.query(
    `UPDATE projects p SET site_id = (
       SELECT s.id FROM client_sites s WHERE s.client_id = p.client_id AND lower(trim(s.name)) = lower(trim(p.location)) LIMIT 1)
     WHERE p.id = $1`,
    [projectId]
  );
}
