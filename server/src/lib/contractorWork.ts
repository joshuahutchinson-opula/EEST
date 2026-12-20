import type { PoolClient } from "pg";
import pool from "../db";
import { PortalError } from "./portal";
import { bucketsFor } from "./taskPlan";
import { siteLabel } from "./installSites";

// EEST-028: "Add to a project" for a contractor company. For each project: the whole zones and
// device types it is doing (devices already with another contractor are left alone), a few tasks,
// and the dates it is on site. Saving links the company as a subcontractor and assigns it all at
// once, so its portal shows its real work from the first sign-in. No money anywhere.

export type WorkTask = { title: string; dueDate: string | null; assignee: string | null };
export type ProjectWork = { projectId: string; zoneIds: string[]; types: string[]; tasks: WorkTask[]; onSiteStart: string | null; onSiteFinish: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const day = (v: unknown, what: string): string | null => {
  const s = str(v, 10);
  if (!s) return null;
  if (!DAY.test(s) || Number.isNaN(Date.parse(s))) throw new PortalError(`${what} isn't a date`);
  return s;
};
const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()))] : []);

export function parseWork(v: unknown): ProjectWork[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new PortalError("projects must be a list");
  if (v.length > 30) throw new PortalError("Up to 30 projects at once");
  const out: ProjectWork[] = [];
  for (const raw of v as any[]) {
    const projectId = str(raw?.projectId, 64);
    if (!projectId) throw new PortalError("Choose a project");
    if (out.some((w) => w.projectId === projectId)) throw new PortalError("A project is listed twice");
    const tasks: WorkTask[] = [];
    for (const t of Array.isArray(raw?.tasks) ? raw.tasks : []) {
      const title = str(t?.title, 300);
      if (!title) continue;
      tasks.push({ title, dueDate: day(t?.dueDate, `The due date for "${title}"`), assignee: str(t?.assignee, 120) || null });
    }
    if (tasks.length > 50) throw new PortalError("Up to 50 tasks per project");
    const onSiteStart = day(raw?.onSiteStart, "The on-site start");
    const onSiteFinish = day(raw?.onSiteFinish, "The on-site finish");
    if (onSiteStart && onSiteFinish && onSiteFinish < onSiteStart) throw new PortalError("The on-site finish is before the start");
    out.push({ projectId, zoneIds: ids(raw?.zoneIds), types: ids(raw?.types), tasks, onSiteStart, onSiteFinish });
  }
  return out;
}

const ACTIVE_PROJECT = `deleted_at IS NULL AND pipeline_type = 'project' AND COALESCE(project_stage, 'planning') NOT IN ('complete', 'support') AND NOT is_sla_item AND NOT is_demo`;

// The projects named, checked as active (no demo or support items, as the old tick list).
export async function activeProjects(work: ProjectWork[]): Promise<Map<string, { id: string; name: string }>> {
  if (!work.length) return new Map();
  const rows = (await pool.query(`SELECT id, name FROM projects WHERE id::text = ANY($1) AND ${ACTIVE_PROJECT}`, [work.map((w) => w.projectId)])).rows;
  if (rows.length !== work.length) throw new PortalError("One of the projects isn't an active project");
  return new Map(rows.map((r) => [String(r.id), r]));
}

// GET helper: a project's Install Tracker zones and, per zone, its device types with how many are
// free, already this company's, or with another contractor.
export async function projectWorkOptions(projectId: string, companyId: string | null) {
  const p = (await pool.query(`SELECT id, name FROM projects WHERE id::text = $1 AND ${ACTIVE_PROJECT}`, [projectId])).rows[0];
  if (!p) throw new PortalError("That isn't an active project", 404);
  const rows = (await pool.query(
    `SELECT z.id, ${siteLabel("z")} AS name, d.type,
            COUNT(d.id)::int AS total,
            COUNT(d.id) FILTER (WHERE d.subcontractor_id IS NULL)::int AS free,
            COUNT(d.id) FILTER (WHERE d.subcontractor_id IS NOT NULL AND s.contractor_company_id::text IS NOT DISTINCT FROM $2::text AND $2::text IS NOT NULL)::int AS mine
     FROM install_zones z
     LEFT JOIN install_devices d ON d.zone_id = z.id
     LEFT JOIN subcontractors s ON s.id = d.subcontractor_id
     WHERE z.project_id = $1 AND NOT COALESCE(z.is_quick_support, FALSE)
     GROUP BY z.id, z.name, z.sort_order, d.type
     ORDER BY z.sort_order NULLS LAST, z.name, d.type`, [p.id, companyId]
  )).rows;
  const zones: { id: string; name: string; types: { type: string; total: number; free: number; mine: number; other: number }[] }[] = [];
  for (const r of rows) {
    let z = zones.find((x) => x.id === r.id);
    if (!z) { z = { id: r.id, name: r.name, types: [] }; zones.push(z); }
    if (r.type !== null && r.total > 0) z.types.push({ type: r.type, total: r.total, free: r.free, mine: r.mine, other: r.total - r.free - r.mine });
  }
  const sub = companyId ? (await pool.query(
    `SELECT to_char(MIN(on_site_start), 'YYYY-MM-DD') AS start, to_char(MAX(on_site_finish), 'YYYY-MM-DD') AS finish, COUNT(*)::int AS n FROM subcontractors WHERE project_id = $1 AND contractor_company_id::text = $2`, [p.id, companyId]
  )).rows[0] : null;
  return { projectId: p.id, projectName: p.name, linked: !!sub?.n, onSiteStart: sub?.start ?? null, onSiteFinish: sub?.finish ?? null, zones };
}

export type WorkResult = { projectId: string; projectName: string; subcontractorId: string; linked: boolean; devices: number; skipped: number; taskIds: string[]; taskAssignees: string[][] };

// Inside the caller's transaction: link the company to each project (its existing subcontractor
// row if it has one) and assign the devices and tasks. Buckets are looked up first, outside it.
export async function applyWork(
  db: PoolClient, company: { id: string; name: string; trade: string | null; email: string | null }, work: ProjectWork[],
  projects: Map<string, { id: string; name: string }>, buckets: Map<string, string>, by: string,
): Promise<WorkResult[]> {
  const out: WorkResult[] = [];
  for (const w of work) {
    const p = projects.get(w.projectId)!;
    let sub = (await db.query(`SELECT id FROM subcontractors WHERE project_id = $1 AND contractor_company_id = $2 ORDER BY created_at LIMIT 1`, [p.id, company.id])).rows[0];
    const linked = !sub;
    if (!sub) sub = (await db.query(`INSERT INTO subcontractors (project_id, name, trade, email, contractor_company_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [p.id, company.name, company.trade, company.email, company.id])).rows[0];
    if (w.onSiteStart || w.onSiteFinish) await db.query(`UPDATE subcontractors SET on_site_start = COALESCE($2::date, on_site_start), on_site_finish = COALESCE($3::date, on_site_finish) WHERE id = $1`, [sub.id, w.onSiteStart, w.onSiteFinish]);
    let devices = 0, skipped = 0;
    if (w.zoneIds.length && w.types.length) {
      devices = (await db.query(
        `UPDATE install_devices d SET subcontractor_id = $2, updated_at = NOW() FROM install_zones z
         WHERE z.id = d.zone_id AND z.project_id = $1 AND z.id::text = ANY($3) AND d.type = ANY($4) AND d.subcontractor_id IS NULL RETURNING d.id`,
        [p.id, sub.id, w.zoneIds, w.types]
      )).rowCount ?? 0;
      skipped = Number((await db.query(
        `SELECT COUNT(*)::int AS n FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN subcontractors s ON s.id = d.subcontractor_id
         WHERE z.project_id = $1 AND z.id::text = ANY($2) AND d.type = ANY($3) AND d.subcontractor_id IS NOT NULL AND s.contractor_company_id IS DISTINCT FROM $4`,
        [p.id, w.zoneIds, w.types, company.id]
      )).rows[0].n);
    }
    const taskIds: string[] = [];
    const taskAssignees: string[][] = [];
    const bucket = buckets.get(p.id)!;
    for (const t of w.tasks) {
      const top = (await db.query(`SELECT COALESCE(MIN(sort_order), 1) - 1 AS n FROM tasks WHERE bucket_id = $1`, [bucket])).rows[0].n;
      const assignees = t.assignee ? [t.assignee] : [];
      const row = (await db.query(
        `INSERT INTO tasks (project_id, title, assignee, assignees, subcontractor_id, status, priority, due_date, bucket_id, sort_order, created_by)
         VALUES ($1, $2, $3, $4, $5, 'todo', 'medium', $6, $7, $8, $9) RETURNING id`,
        [p.id, t.title, assignees[0] ?? null, assignees, sub.id, t.dueDate, bucket, top, by]
      )).rows[0];
      taskIds.push(row.id);
      taskAssignees.push(assignees);
    }
    out.push({ projectId: p.id, projectName: p.name, subcontractorId: sub.id, linked, devices, skipped, taskIds, taskAssignees });
  }
  return out;
}

export async function bucketsForWork(work: ProjectWork[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const w of work) if (w.tasks.length) m.set(w.projectId, (await bucketsFor(w.projectId))[0].id);
  return m;
}

export function describeWork(r: WorkResult): string {
  const parts = [`${r.devices} device${r.devices === 1 ? "" : "s"}`, `${r.taskIds.length} task${r.taskIds.length === 1 ? "" : "s"}`];
  return parts.join(", ") + (r.skipped ? ` (${r.skipped} already with another contractor left as they were)` : "");
}
