import pool from "../db";
import { NOT_SUPPORT } from "./clientProjects";

// What CAMS's monthly client report shows from EEST (INT-6), for one client and one month
// (YYYY-MM, Jamaica time). Client-facing: no prices, costs, suppliers or internal notes.
// - projects: each active project with its stage, % of devices installed and the change orders
//   waiting on the client; projects completed in the month.
// - maintenance: visits completed in the month (devices serviced) and visits booked up to the end
//   of the next month (from INT-3).
// - service: CAMS service request tasks completed in the month, with when each was started and
//   completed here, so CAMS can time them from its own request times. No SLA response or resolve
//   targets exist yet, so targets is null.

const STAGE_LABELS: Record<string, string> = {
  planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning", complete: "Complete",
};
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const hours = (from: Date, to: Date) => Math.max(0, (to.getTime() - from.getTime()) / 3600000);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

export async function clientSummary(clientId: string, month: string) {
  // The month's bounds in Jamaica time, and the end of the next month for bookings.
  const b = (await pool.query(
    `SELECT (($1::text || '-01')::timestamp AT TIME ZONE 'America/Jamaica') AS start,
            ((($1::text || '-01')::timestamp + INTERVAL '1 month') AT TIME ZONE 'America/Jamaica') AS "end",
            ((($1::text || '-01')::timestamp + INTERVAL '2 months') AT TIME ZONE 'America/Jamaica') AS next_end`, [month])).rows[0];

  const active = (await pool.query(
    `SELECT p.id, p.name, p.project_stage, COALESCE(s.name, p.location, '') AS site,
            (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id) AS devices,
            (SELECT COUNT(*) FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.status = 'complete') AS installed
     FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
     WHERE p.client_id = $1 AND p.pipeline_type = 'project' AND p.deleted_at IS NULL AND NOT COALESCE(p.is_demo, FALSE) AND ${NOT_SUPPORT}
       AND COALESCE(p.project_stage, 'planning') NOT IN ('complete', 'support') AND NOT COALESCE(p.is_sla_item, FALSE)
     ORDER BY p.name`, [clientId])).rows;
  const waiting = active.length ? (await pool.query(
    `SELECT project_id, title, COALESCE(submitted_at, updated_at) AS sent FROM change_orders
     WHERE project_id = ANY($1::uuid[]) AND status = 'submitted' ORDER BY sent`, [active.map((p) => p.id)])).rows : [];
  const completed = (await pool.query(
    `SELECT p.name, COALESCE(s.name, p.location, '') AS site, p.completed_at FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
     WHERE p.client_id = $1 AND p.pipeline_type = 'project' AND p.deleted_at IS NULL AND NOT COALESCE(p.is_demo, FALSE) AND ${NOT_SUPPORT}
       AND p.project_stage = 'complete' AND p.completed_at >= $2 AND p.completed_at < $3 ORDER BY p.completed_at`, [clientId, b.start, b.end])).rows;

  const visitsDone = (await pool.query(
    `SELECT t.title, t.completed_at, t.assignee,
            (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = t.id AND mi.serviced_at IS NOT NULL) AS serviced
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.client_id = $1 AND t.maintenance_key IS NOT NULL AND t.status = 'complete' AND t.completed_at >= $2 AND t.completed_at < $3
     ORDER BY t.completed_at`, [clientId, b.start, b.end])).rows;
  const servicedInMonth = Number((await pool.query(
    `SELECT COUNT(*) AS n FROM maintenance_items mi JOIN tasks t ON t.id = mi.task_id JOIN projects p ON p.id = t.project_id
     WHERE p.client_id = $1 AND mi.serviced_at >= $2 AND mi.serviced_at < $3`, [clientId, b.start, b.end])).rows[0].n);
  const visitsBooked = (await pool.query(
    `SELECT t.title, t.due_date, t.assignee,
            (SELECT COUNT(*) FROM maintenance_items mi WHERE mi.task_id = t.id AND mi.serviced_at IS NULL) AS devices
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.client_id = $1 AND t.maintenance_key IS NOT NULL AND t.status <> 'complete' AND t.due_date < $2
     ORDER BY t.due_date`, [clientId, b.next_end])).rows;

  const srs = (await pool.query(
    `SELECT t.cams_request_id, t.cams_sr_code, t.created_at, t.started_at, t.completed_at FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.client_id = $1 AND t.cams_request_id IS NOT NULL AND t.status = 'complete' AND t.completed_at >= $2 AND t.completed_at < $3
     ORDER BY t.completed_at`, [clientId, b.start, b.end])).rows;
  // Timed from when EEST got the request; CAMS re-times them from its own request times.
  const respond = srs.map((r) => hours(new Date(r.created_at), new Date(r.started_at || r.completed_at)));
  const resolve = srs.map((r) => hours(new Date(r.created_at), new Date(r.completed_at)));

  return {
    month,
    projects: {
      active: active.map((p) => {
        const devices = Number(p.devices), installed = Number(p.installed);
        return {
          name: p.name, site: p.site, stage: STAGE_LABELS[p.project_stage || "planning"] || p.project_stage,
          devices, installed, installedPct: devices ? Math.round((installed / devices) * 100) : null,
          waitingOnClient: waiting.filter((w) => w.project_id === p.id).map((w) => ({ title: w.title, sentAt: iso(w.sent) })),
        };
      }),
      completed: completed.map((p) => ({ name: p.name, site: p.site, completedAt: iso(p.completed_at) })),
    },
    maintenance: {
      devicesServiced: servicedInMonth,
      done: visitsDone.map((v) => ({ title: v.title, completedAt: iso(v.completed_at), technician: v.assignee || null, devicesServiced: Number(v.serviced) })),
      booked: visitsBooked.map((v) => ({ title: v.title, dueDate: iso(v.due_date), technician: v.assignee || null, devices: Number(v.devices) })),
    },
    service: {
      requests: srs.map((r) => ({ camsRequestId: r.cams_request_id, srCode: r.cams_sr_code || null, receivedAt: iso(r.created_at), startedAt: iso(r.started_at), completedAt: iso(r.completed_at) })),
      avgRespondHours: avg(respond), avgResolveHours: avg(resolve),
      targets: null as null | { respondHours: number; resolveHours: number },
    },
  };
}
