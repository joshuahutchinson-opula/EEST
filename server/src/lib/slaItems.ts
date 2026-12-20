import pool from "../db";
import { SLA_RUNNING_SQL, ymd } from "./sla";
import { syncTaskToCalendar } from "./calendarSync";

// Client SLA items (is_sla_item, made in the "sla" stage, Pipeline › Projects › Client SLA). A
// real project dragged into that column stays a normal client project. A client on a
// running maintenance SLA has one "<Client code> – SLA" item; CAMS Service Due maintenance visits
// are booked on it (service requests stay on the Support item). Like Support items they aren't
// client projects: the CAMS client portal and the client's Projects list leave them out and they
// don't count as active projects. Projects can be dragged into or out of the column. The item is made
// when the SLA starts, and when the SLA ends it stays until its open tasks are done, then moves to
// Complete. Nothing is deleted.

// The client's SLA item (is_sla_item), wherever it sits on the board until it's Complete. Real
// projects dragged into the Client SLA column are never used for visits or auto-completed.
const LIVE_SLA = `is_sla_item AND pipeline_type = 'project' AND COALESCE(project_stage, '') <> 'complete' AND deleted_at IS NULL AND NOT is_demo`;

// The client's SLA item: its latest live one, or a new "<code> – SLA".
export async function slaProjectFor(clientId: string): Promise<string> {
  const found = (await pool.query(`SELECT id FROM projects WHERE client_id = $1 AND ${LIVE_SLA} ORDER BY updated_at DESC LIMIT 1`, [clientId])).rows[0];
  if (found) return found.id;
  const client = (await pool.query(`SELECT name, code FROM clients WHERE id = $1`, [clientId])).rows[0];
  const label = String(client.code || "").trim() || client.name;
  const created = (await pool.query(
    `INSERT INTO projects (name, client, client_id, stage, risk, pipeline_type, project_stage, is_sla_item, summary, stage_history)
     VALUES ($1, $2, $3, 'win', 'low', 'project', 'sla', TRUE, 'Maintenance visits under the client''s SLA.', $4) RETURNING id`,
    [`${label} – SLA`, client.name, clientId, JSON.stringify([{ stage: "sla", date: new Date().toISOString().slice(0, 10) }])]
  )).rows[0];
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'SLA item', $2, 'System')`,
    [created.id, `Created for ${client.name}'s maintenance SLA.`]);
  return created.id;
}

// Open maintenance visits still on the client's Support items move to its SLA item (their device
// ticks go with them). Returns how many moved.
async function moveOpenMaintenance(clientId: string, slaId: string): Promise<number> {
  const moved = (await pool.query(
    `UPDATE tasks t SET project_id = $2, updated_at = NOW() FROM projects p
     WHERE p.id = t.project_id AND p.client_id = $1 AND p.project_stage = 'support' AND p.deleted_at IS NULL
       AND t.maintenance_key IS NOT NULL AND t.status <> 'complete'
     RETURNING t.id`, [clientId, slaId])).rows;
  if (moved.length) {
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Maintenance visit', $2, 'System')`,
      [slaId, `Moved ${moved.length} open maintenance visit${moved.length === 1 ? "" : "s"} here from the Support item.`]);
    for (const r of moved) void syncTaskToCalendar(r.id);
  }
  return moved.length;
}

// Brings SLA items in step with the clients' SLAs (one client, or all): a running SLA gets its item
// (and any open maintenance visits on Support move to it); an item whose SLA has ended moves to
// Complete once it has no open tasks. Returns the visits moved per client name.
export async function keepSlaItemsInStep(clientId?: string): Promise<Record<string, number>> {
  const moved: Record<string, number> = {};
  const one = clientId ? `AND c.id::text = $1` : "";
  const args = clientId ? [clientId] : [];
  const running = (await pool.query(
    `SELECT c.id, c.name, c.code FROM clients c WHERE NOT c.is_demo AND NOT c.archived AND ${SLA_RUNNING_SQL("c")} ${one}`, args)).rows;
  for (const c of running) {
    const slaId = await slaProjectFor(c.id);
    const n = await moveOpenMaintenance(c.id, slaId);
    if (n) moved[String(c.code || "").trim() || c.name] = n;
  }
  const ended = (await pool.query(
    `SELECT p.id, p.stage_history FROM projects p JOIN clients c ON c.id = p.client_id
     WHERE p.is_sla_item AND p.pipeline_type = 'project' AND COALESCE(p.project_stage, '') <> 'complete' AND p.deleted_at IS NULL AND NOT p.is_demo AND NOT (${SLA_RUNNING_SQL("c")} AND NOT c.archived) ${one}
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.status <> 'complete')`, args)).rows;
  for (const p of ended) {
    const history = [...(Array.isArray(p.stage_history) ? p.stage_history : []), { stage: "complete", date: new Date().toISOString().slice(0, 10) }];
    await pool.query(`UPDATE projects SET project_stage = 'complete', stage_history = $2, updated_at = NOW() WHERE id = $1`,
      [p.id, JSON.stringify(history)]);
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Project Stage Change', $2, 'System')`,
      [p.id, "The maintenance SLA has ended and its visits are done: moved to Complete."]);
  }
  return moved;
}

// What the Client SLA card shows (no money): the client's code, SLA dates and visits per year, the
// next maintenance visit due and the open maintenance visits.
export async function slaCardDetails(projectIds: string[]) {
  const out = new Map<string, { code: string; start: string | null; end: string | null; visitsPerYear: number; nextVisit: string | null; openVisits: number }>();
  if (!projectIds.length) return out;
  const rows = (await pool.query(
    `SELECT p.id, c.code, c.name, c.sla_start, c.sla_end, c.sla_visits_per_year,
            (SELECT MIN(t.due_date) FROM tasks t WHERE t.project_id = p.id AND t.maintenance_key IS NOT NULL AND t.status <> 'complete') AS next_visit,
            (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.maintenance_key IS NOT NULL AND t.status <> 'complete')::int AS open_visits
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id = ANY($1::uuid[])`, [projectIds])).rows;
  for (const r of rows) {
    out.set(r.id, {
      code: String(r.code || "").trim() || r.name || "", start: ymd(r.sla_start), end: ymd(r.sla_end), visitsPerYear: Number(r.sla_visits_per_year) || 4,
      nextVisit: ymd(r.next_visit), openVisits: r.open_visits,
    });
  }
  return out;
}

export function startSlaItems(): void {
  const run = async () => {
    try {
      const moved = await keepSlaItemsInStep();
      if (Object.keys(moved).length) console.log("[sla] Maintenance visits moved to SLA items:", moved);
    } catch (err) {
      console.error("[sla] SLA items failed:", err);
    }
  };
  setTimeout(() => { void run(); }, 30_000);
  setInterval(() => { void run(); }, 60 * 60 * 1000);
}
