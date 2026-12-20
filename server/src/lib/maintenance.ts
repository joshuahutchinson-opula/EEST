import pool from "../db";
import { cams } from "./cams";
import { Permanent, logCamsLink, queueCams, registerCamsSender } from "./camsSync";
import { slaProjectFor } from "./slaItems";
import { syncTaskToCalendar } from "./calendarSync";
import { notifyTeamMembers } from "./notify";
import { taskLink } from "./links";
import { slaRunning } from "./sla";

// Service Due becomes booked maintenance visits (INT-3). Each day CAMS sends the assets due for
// service in the next 21 days (and any overdue), grouped by client and zone.
// - Clients on a maintenance SLA that is running (clients.maintenance_sla, not past sla_end,
//   EEST-015): one maintenance task per client site on
//   the client's SLA item (Client SLA column; service requests stay on its Support item), listing the devices, due on the earliest device date, assigned to
//   the client's usual technician (the person who completed most of its support tasks in the last
//   year; unassigned when there's none). A site with an open maintenance task gets the new devices
//   added to it. The task is on the Calendar like any task with a due date.
// - Clients without an SLA: one SLA sales lead per client per quarter.
// Ticking a device off (here or in the CAMS field app) resets its Next Service Due in CAMS (today
// + the client's maintenance interval, 3 months or its SLA's); completing the task ticks off the rest.

export interface DueAsset { type: string; id: number; name: string; next_service_due: string | null; eest_device_id?: string | null }
export interface DueZone { zone_id?: number | null; zone: string; assets: DueAsset[] }
export interface DueClient { cams_client_id: number; name?: string; zones: DueZone[] }

const ASSET_TYPES = new Set(["cameras", "doors", "servers", "switches", "storage", "intrusion", "stations", "monitors"]);
const quarterOf = (d = new Date()) => {
  const j = new Date(d.toLocaleString("en-US", { timeZone: "America/Jamaica" }));
  return `${j.getFullYear()}-Q${Math.floor(j.getMonth() / 3) + 1}`;
};
const dateText = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

async function usualTechnician(clientId: string): Promise<string | null> {
  const r = (await pool.query(
    `SELECT t.assignee, COUNT(*) AS n FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.client_id = $1 AND (p.project_stage = 'support' OR p.is_sla_item) AND t.status = 'complete' AND COALESCE(t.assignee, '') <> ''
       AND t.completed_at > NOW() - INTERVAL '365 days'
     GROUP BY t.assignee ORDER BY n DESC, MAX(t.completed_at) DESC LIMIT 1`, [clientId])).rows[0];
  return r?.assignee ?? null;
}

const describe = (items: { name: string; zone: string | null; due_date: string | null }[]) =>
  "Devices due for service (from CAMS):\n" + items.map((i) => `• ${i.name}${i.due_date ? ` (due ${dateText(i.due_date)})` : ""}`).join("\n");

export async function ingestServiceDue(clients: DueClient[]): Promise<{ tasksCreated: number; tasksUpdated: number; devicesAdded: number; leads: number; unlinked: number }> {
  const out = { tasksCreated: 0, tasksUpdated: 0, devicesAdded: 0, leads: 0, unlinked: 0 };
  for (const dc of clients) {
    const client = (await pool.query(`SELECT id, name, maintenance_sla, sla_end, is_demo, archived FROM clients WHERE cams_client_id = $1`, [dc.cams_client_id])).rows[0];
    if (!client || client.is_demo || client.archived) { out.unlinked++; continue; }
    const zones = (dc.zones || []).map((z) => ({ ...z, assets: (z.assets || []).filter((a) => ASSET_TYPES.has(a.type) && Number.isInteger(Number(a.id))) })).filter((z) => z.assets.length);
    const total = zones.reduce((n, z) => n + z.assets.length, 0);
    if (!total) continue;

    if (!slaRunning(client)) {
      // One SLA lead per client per quarter.
      const quarter = quarterOf();
      if ((await pool.query(`SELECT 1 FROM cams_sla_leads WHERE client_id = $1 AND quarter = $2`, [client.id, quarter])).rows.length) continue;
      const name = `${client.name}: ${total} device${total === 1 ? "" : "s"} due for maintenance, no SLA`;
      const lines = zones.flatMap((z) => z.assets.map((a) => `• ${z.zone ? `${z.zone} / ` : ""}${a.name}${a.next_service_due ? ` (due ${dateText(a.next_service_due)})` : ""}`));
      const project = (await pool.query(
        `INSERT INTO projects (name, client, client_id, stage, risk, pipeline_type, lead_source, summary, notes, stage_history)
         VALUES ($1, $2, $3, 'lead', 'low', 'sales', 'CAMS maintenance', $4, $5, $6) RETURNING id`,
        [name, client.name, client.id, `${total} devices in CAMS are due for service and ${client.name} has no maintenance SLA.`, lines.join("\n").slice(0, 8000), JSON.stringify([{ stage: "lead", date: new Date().toISOString() }])]
      )).rows[0];
      await pool.query(`INSERT INTO cams_sla_leads (client_id, quarter, project_id, devices) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [client.id, quarter, project.id, total]);
      await logCamsLink("SLA lead", `Lead "${name}" created from CAMS service due dates.`, "CAMS (via CAMS)");
      out.leads++;
      continue;
    }

    let slaId: string | null = null;
    for (const z of zones) {
      // The site: linked to the CAMS zone, else of the same name; otherwise keyed by the zone name.
      const site = (await pool.query(
        `SELECT id, name FROM client_sites WHERE client_id = $1 AND NOT archived AND (cams_zone_id = $2 OR lower(trim(name)) = lower(trim($3)))
         ORDER BY (cams_zone_id = $2) DESC NULLS LAST LIMIT 1`, [client.id, z.zone_id ?? -1, z.zone || ""])).rows[0];
      const key = site ? `site:${site.id}` : `zone:${dc.cams_client_id}:${(z.zone || "").trim().toLowerCase()}`;
      const label = site?.name || z.zone || "No site";
      // Assets already on an open maintenance task aren't added again.
      const onOpen = new Set((await pool.query(
        `SELECT mi.cams_asset_type || ':' || mi.cams_asset_id AS k FROM maintenance_items mi JOIN tasks t ON t.id = mi.task_id
         WHERE t.status <> 'complete' AND mi.serviced_at IS NULL AND mi.cams_asset_type || ':' || mi.cams_asset_id = ANY($1::text[])`,
        [z.assets.map((a) => `${a.type}:${a.id}`)])).rows.map((r) => r.k));
      const fresh = z.assets.filter((a) => !onOpen.has(`${a.type}:${a.id}`));
      if (!fresh.length) continue;
      slaId ??= await slaProjectFor(client.id);
      let task = (await pool.query(`SELECT id, assignee FROM tasks WHERE project_id = $1 AND maintenance_key = $2 AND status <> 'complete' ORDER BY created_at LIMIT 1`, [slaId, key])).rows[0];
      const earliest = fresh.map((a) => a.next_service_due).filter(Boolean).sort()[0] || null;
      let created = false;
      if (!task) {
        const assignee = await usualTechnician(client.id);
        task = (await pool.query(
          `INSERT INTO tasks (project_id, title, description, assignee, status, priority, due_date, maintenance_key) VALUES ($1, $2, '', $3, 'todo', 'medium', $4, $5) RETURNING id, assignee`,
          [slaId, `Maintenance visit: ${label}`, assignee, earliest, key])).rows[0];
        created = true;
        out.tasksCreated++;
      }
      for (const a of fresh) {
        const r = await pool.query(
          `INSERT INTO maintenance_items (task_id, cams_asset_type, cams_asset_id, name, zone, due_date, eest_device_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (task_id, cams_asset_type, cams_asset_id) DO NOTHING`,
          [task.id, a.type, Number(a.id), String(a.name || `${a.type} ${a.id}`).slice(0, 200), z.zone || null, a.next_service_due || null, a.eest_device_id || null]);
        out.devicesAdded += r.rowCount ?? 0;
      }
      // The description lists the devices; the due date is the earliest one still waiting.
      const items = (await pool.query(`SELECT name, zone, to_char(due_date, 'YYYY-MM-DD') AS due_date FROM maintenance_items WHERE task_id = $1 ORDER BY due_date NULLS LAST, name`, [task.id])).rows;
      await pool.query(
        `UPDATE tasks SET description = $2, due_date = (SELECT MIN(due_date) FROM maintenance_items WHERE task_id = $1 AND serviced_at IS NULL), updated_at = NOW() WHERE id = $1`,
        [task.id, describe(items).slice(0, 8000)]);
      if (!created) out.tasksUpdated++;
      void syncTaskToCalendar(task.id);
      if (created && task.assignee) {
        void notifyTeamMembers([task.assignee], { type: "task-assigned", title: "Maintenance visit assigned to you", details: `Maintenance visit for ${client.name}, ${label}: ${fresh.length} device${fresh.length === 1 ? "" : "s"} due.`, projectId: slaId, link: taskLink(slaId, task.id) });
      }
      await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Maintenance visit', $2, 'CAMS (via CAMS)')`,
        [slaId, `${created ? "Booked" : "Added to"} maintenance visit for ${label}: ${fresh.length} device${fresh.length === 1 ? "" : "s"} due for service.`]);
    }
  }
  return out;
}

export const mapMaintenanceItem = (r: any) => ({
  id: r.id, name: r.name, zone: r.zone || "", type: r.cams_asset_type, dueDate: r.due_date ? new Date(r.due_date).toISOString().slice(0, 10) : null,
  servicedAt: r.serviced_at || null, servicedBy: r.serviced_by || null, syncedToCams: !!r.cams_synced_at,
});

export async function maintenanceItems(taskId: string) {
  return (await pool.query(`SELECT * FROM maintenance_items WHERE task_id::text = $1 ORDER BY serviced_at NULLS FIRST, due_date NULLS LAST, name`, [taskId])).rows.map(mapMaintenanceItem);
}

// Ticks items off (or back on). A tick resets the asset's Next Service Due in CAMS; unticking only
// changes it here (CAMS keeps the date it was given).
export async function setServiced(taskId: string, itemIds: string[] | "all-remaining", serviced: boolean, by: string): Promise<number> {
  const rows = serviced
    ? (await pool.query(
        `UPDATE maintenance_items SET serviced_at = NOW(), serviced_by = $3 WHERE task_id::text = $1 AND serviced_at IS NULL ${itemIds === "all-remaining" ? "" : "AND id::text = ANY($2::text[])"} RETURNING id`,
        [taskId, itemIds === "all-remaining" ? [] : itemIds, by])).rows
    : (await pool.query(`UPDATE maintenance_items SET serviced_at = NULL, serviced_by = NULL, cams_synced_at = NULL WHERE task_id::text = $1 AND id::text = ANY($2::text[]) RETURNING id`, [taskId, itemIds === "all-remaining" ? [] : itemIds])).rows;
  if (serviced) for (const r of rows) queueCams("serviced", r.id, by);
  if (rows.length) {
    const t = (await pool.query(`SELECT project_id FROM tasks WHERE id::text = $1`, [taskId])).rows[0];
    const names = (await pool.query(`SELECT name FROM maintenance_items WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.id)])).rows.map((r) => r.name);
    if (t) await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Maintenance visit', $2, $3)`,
      [t.project_id, `${serviced ? "Serviced" : "Unticked"}: ${names.join(", ")}`.slice(0, 2000), by]);
    // The task's due date follows the earliest device still waiting.
    await pool.query(`UPDATE tasks SET due_date = COALESCE((SELECT MIN(due_date) FROM maintenance_items WHERE task_id = tasks.id AND serviced_at IS NULL), due_date) WHERE id::text = $1`, [taskId]);
  }
  return rows.length;
}

registerCamsSender("serviced", async (ref, actor) => {
  const item = (await pool.query(`SELECT * FROM maintenance_items WHERE id::text = $1`, [ref])).rows[0];
  if (!item || !item.serviced_at) return;
  if (item.cams_synced_at) return;
  try {
    await cams("POST", "/assets/serviced", { items: [{ type: item.cams_asset_type, id: item.cams_asset_id }], task_id: item.task_id, by: item.serviced_by || actor || "" }, item.serviced_by || actor);
  } catch (err: any) {
    if (err?.status === 404) throw new Permanent("The asset no longer exists in CAMS");
    throw err;
  }
  await pool.query(`UPDATE maintenance_items SET cams_synced_at = NOW() WHERE id = $1`, [item.id]);
});
