import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireProjectAccess, sessionUserName, techMayAccessProject } from "../lib/roles";
import { logProjectAudit } from "../lib/audit";
import { signFileUrl } from "../lib/uploads";
import { day, CONSTRAINT_SELECT, CONSTRAINT_STATUS_LABEL, NEEDED_FROM, NEEDED_FROM_LABEL, mapConstraint, noticeIfNewlyShown, type NeededFrom } from "../lib/constraints";

// Constraints, "Needs from client" (INT-13), for staff: on the project page and on Installation.
// Admins and techs raise and resolve them; only an admin can show one to the client (a tech's is
// internal until an admin shows it). Mounted at /api.
const router = Router();
const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

async function oneConstraint(id: string) {
  return (await pool.query(`${CONSTRAINT_SELECT} WHERE c.id::text = $1`, [id])).rows[0] || null;
}
async function withFiles(rows: any[]) {
  const ids = rows.map((r) => r.id);
  const files = ids.length ? (await pool.query(`SELECT id, constraint_id, filename, file_url, uploaded_by, created_at FROM documents WHERE constraint_id = ANY($1::uuid[]) ORDER BY created_at`, [ids])).rows : [];
  return rows.map((r) => ({ ...mapConstraint(r), files: files.filter((f) => f.constraint_id === r.id).map((f) => ({ id: f.id, filename: f.filename, url: signFileUrl(f.file_url, f.filename), uploadedBy: f.uploaded_by, createdAt: f.created_at })) }));
}

// Checks and cleans the fields of a new or changed constraint against its project.
async function cleanInput(body: any, project: { id: string; client_id: string | null }, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || body.title !== undefined) {
    const t = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
    if (!t) throw new Error("Give the constraint a title");
    out.title = t;
  }
  if (body.details !== undefined) out.details = typeof body.details === "string" ? body.details.trim().slice(0, 4000) || null : null;
  if (!partial || body.neededFrom !== undefined) {
    const nf = body.neededFrom ?? "client";
    if (!(NEEDED_FROM as readonly string[]).includes(nf)) throw new Error("Needed from must be Client, E-Tech or Contractor");
    out.needed_from = nf;
  }
  if (body.siteId !== undefined) {
    if (body.siteId === null || body.siteId === "") out.site_id = null;
    else {
      if (typeof body.siteId !== "string" || !UUID.test(body.siteId)) throw new Error("Unknown site");
      const ok = (await pool.query(`SELECT 1 FROM client_sites WHERE id = $1 AND client_id IS NOT DISTINCT FROM $2`, [body.siteId, project.client_id])).rowCount;
      if (!ok) throw new Error("That site isn't one of this client's sites");
      out.site_id = body.siteId;
    }
  }
  if (body.neededBy !== undefined) {
    if (body.neededBy === null || body.neededBy === "") out.needed_by = null;
    else if (typeof body.neededBy !== "string" || !DATE.test(body.neededBy)) throw new Error("Needed by must be a date");
    else out.needed_by = body.neededBy;
  }
  if (body.blocksSite !== undefined) out.blocks_site = body.blocksSite === true;
  if (body.deviceIds !== undefined) {
    const ids = Array.isArray(body.deviceIds) ? [...new Set(body.deviceIds.filter((x: unknown) => typeof x === "string" && UUID.test(x)))] as string[] : [];
    if (ids.length) {
      const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = $1 AND d.id = ANY($2::uuid[])`, [project.id, ids])).rows[0].n;
      if (n !== ids.length) throw new Error("Some of those devices aren't on this project");
    }
    out.blocked_device_ids = ids;
  }
  return out;
}

// GET /api/projects/:projectId/constraints — every constraint on the project, newest open first.
router.get("/projects/:projectId/constraints", requireProjectAccess(), async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(`${CONSTRAINT_SELECT} WHERE c.project_id::text = $1 ORDER BY (c.status = 'resolved'), c.needed_by NULLS LAST, c.created_at DESC`, [req.params.projectId])).rows;
    res.json(await withFiles(rows));
  } catch (err) {
    console.error("GET /projects/:id/constraints error:", err);
    res.status(500).json({ error: "Failed to load constraints" });
  }
});

// GET /api/constraints/active — open and arranged constraints on every project this person can see,
// with the devices each blocks (Installation's "Blocked" tags and filter).
router.get("/constraints/active", async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `${CONSTRAINT_SELECT} JOIN projects p ON p.id = c.project_id
       WHERE c.status <> 'resolved' AND p.deleted_at IS NULL AND ($1 = FALSE OR p.pipeline_type = 'project')
       ORDER BY c.needed_by NULLS LAST, c.created_at`, [isTech(req)])).rows;
    res.json(rows.map(mapConstraint));
  } catch (err) {
    console.error("GET /constraints/active error:", err);
    res.status(500).json({ error: "Failed to load constraints" });
  }
});

// POST /api/projects/:projectId/constraints — raise one. "Show to client" is on by default for a
// client constraint raised by an admin; a tech's is always internal.
router.post("/projects/:projectId/constraints", requireProjectAccess(), async (req: Request, res: Response) => {
  try {
    const p = (await pool.query(`SELECT id, client_id, is_demo FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [req.params.projectId])).rows[0];
    if (!p) return res.status(404).json({ error: "Project not found" });
    let f: Record<string, unknown>;
    try { f = await cleanInput(req.body || {}, p, false); } catch (e) { return res.status(400).json({ error: (e as Error).message }); }
    const show = isTech(req) ? false : typeof req.body?.showToClient === "boolean" ? req.body.showToClient : f.needed_from === "client";
    const row = (await pool.query(
      `INSERT INTO project_constraints (project_id, title, details, needed_from, site_id, needed_by, blocks_site, blocked_device_ids, show_to_client, created_by, created_by_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [p.id, f.title, f.details ?? null, f.needed_from, f.site_id ?? null, f.needed_by ?? null, f.blocks_site ?? false, f.blocked_device_ids ?? [], show, sessionUserName(req), (req as any).user?.email || null])).rows[0];
    const c = await oneConstraint(row.id);
    await logProjectAudit(req, p.id, "Constraint", `Raised "${c.title}": needed from ${NEEDED_FROM_LABEL[c.needed_from as NeededFrom]}${c.site_name ? ` at ${c.site_name}` : ""}${c.needed_by ? ` by ${fmtDate(day(c.needed_by)!)}` : ""}; ${show ? "shown to the client" : "internal"}.`);
    if (show) await noticeIfNewlyShown(c.id, sessionUserName(req));
    res.status(201).json((await withFiles([await oneConstraint(row.id)]))[0]);
  } catch (err) {
    console.error("POST /projects/:id/constraints error:", err);
    res.status(500).json({ error: "Failed to add the constraint" });
  }
});

// PATCH /api/constraints/:id — change it, resolve or reopen it, or (admins) show it to the client.
router.patch("/constraints/:id", async (req: Request, res: Response) => {
  try {
    const before = await oneConstraint(req.params.id);
    if (!before) return res.status(404).json({ error: "Constraint not found" });
    if (isTech(req) && !(await techMayAccessProject(before.project_id))) return res.status(403).json({ error: "Forbidden for this role" });
    const body = req.body || {};
    if (body.showToClient !== undefined && typeof body.showToClient !== "boolean") return res.status(400).json({ error: "showToClient must be true or false" });
    if (body.showToClient !== undefined && body.showToClient !== before.show_to_client && isTech(req)) return res.status(403).json({ error: "Only an admin can show a constraint to the client" });
    if (body.status !== undefined && body.status !== "open" && body.status !== "resolved") return res.status(400).json({ error: "Staff can set a constraint to Open or Resolved" });
    const p = (await pool.query(`SELECT id, client_id FROM projects WHERE id = $1`, [before.project_id])).rows[0];
    let f: Record<string, unknown>;
    try { f = await cleanInput(body, p, true); } catch (e) { return res.status(400).json({ error: (e as Error).message }); }
    if (body.showToClient !== undefined) f.show_to_client = body.showToClient;
    const sets: string[] = [], params: unknown[] = [];
    for (const [k, v] of Object.entries(f)) { params.push(v); sets.push(`${k} = $${params.length}`); }
    if (body.status === "resolved" && before.status !== "resolved") { params.push(sessionUserName(req)); sets.push(`status = 'resolved', resolved_by = $${params.length}, resolved_at = NOW()`); }
    if (body.status === "open" && before.status !== "open") sets.push(`status = 'open', resolved_by = NULL, resolved_at = NULL`);
    if (!sets.length) return res.json((await withFiles([before]))[0]);
    params.push(before.id);
    await pool.query(`UPDATE project_constraints SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${params.length}`, params);
    const after = await oneConstraint(before.id);
    const what: string[] = [];
    if (after.status !== before.status) what.push(after.status === "resolved" ? "resolved it" : "reopened it");
    if (after.show_to_client !== before.show_to_client) what.push(after.show_to_client ? "showed it to the client" : "made it internal");
    if (after.title !== before.title) what.push(`renamed it from "${before.title}"`);
    if (after.needed_from !== before.needed_from) what.push(`set needed from ${NEEDED_FROM_LABEL[after.needed_from as NeededFrom]}`);
    if (day(after.needed_by) !== day(before.needed_by)) what.push(after.needed_by ? `set needed by ${fmtDate(day(after.needed_by)!)}` : "cleared the needed-by date");
    if (after.site_id !== before.site_id) what.push(after.site_name ? `set the site to ${after.site_name}` : "cleared the site");
    if ((after.details || "") !== (before.details || "")) what.push("changed the details");
    if (after.blocks_site !== before.blocks_site || String(after.blocked_device_ids) !== String(before.blocked_device_ids)) what.push("changed what it blocks");
    if (what.length) await logProjectAudit(req, before.project_id, "Constraint", `"${after.title}": ${what.join(", ")} (${CONSTRAINT_STATUS_LABEL[after.status as "open"]}).`);
    if (after.show_to_client) await noticeIfNewlyShown(after.id, sessionUserName(req));
    res.json((await withFiles([after]))[0]);
  } catch (err) {
    console.error("PATCH /constraints/:id error:", err);
    res.status(500).json({ error: "Failed to update the constraint" });
  }
});

export default router;
