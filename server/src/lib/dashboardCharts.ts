import type { Request } from "express";
import pool from "../db";
import { isTech } from "./roles";
import { demoClause } from "./demo";
import { loadForecast } from "./forecast";
import { forecastSummary, monthlyForecast, weightedForecast } from "./forecastMath";
import { PoStage, isLate } from "./procurementMath";

// The dashboards (F33): Sales (admins only), Projects and Support, each cut down to "how are we
// doing and what needs me". Amounts are USD. Technicians get Projects and Support, which carry no
// money.

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
const isoDay = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const STALE_DAYS = 30;

async function salesData(req: Request) {
  const year = new Date().getFullYear();
  const rows = await loadForecast(year, demoClause(req, "p.is_demo"));
  const summary = forecastSummary(rows);
  const { monthly, cumulative } = monthlyForecast(rows.filter((r) => r.closeYear === year || r.closeYear === null));

  // Weighted forecast by system type: the top four, the rest folded into Other.
  const bySystem = new Map<string, number>();
  for (const r of rows) { const w = weightedForecast(r); if (w) bySystem.set(r.systemType || "", (bySystem.get(r.systemType || "") ?? 0) + w); }
  const ranked = [...bySystem.entries()].map(([name, weighted]) => ({ name, weighted, other: false })).sort((a, b) => b.weighted - a.weighted);
  const other = ranked.slice(4).reduce((s, x) => s + x.weighted, 0);
  const systems = [...ranked.slice(0, 4), ...(other > 0 ? [{ name: "Other", weighted: other, other: true }] : [])];

  // Proposal and Negotiation, summarised per stage.
  const deals = (await pool.query(
    `SELECT p.id, p.client, p.stage, p.value, p.chance_of_sale, p.stage_history, p.created_at
     FROM projects p WHERE COALESCE(p.pipeline_type, 'sales') = 'sales' AND p.deleted_at IS NULL
       AND p.stage IN ('proposal', 'negotiation')${demoClause(req, "p.is_demo")}`
  )).rows;
  const now = today();
  const inStageSince = (d: any) => {
    const hist = Array.isArray(d.stage_history) ? d.stage_history : [];
    const last = [...hist].reverse().find((h: any) => h?.stage === d.stage && h?.date);
    return isoDay(last?.date ?? d.created_at) ?? now;
  };
  const stages = (["proposal", "negotiation"] as const).map((stage) => {
    const ds = deals.filter((d) => d.stage === stage).map((d) => ({
      id: d.id as string, client: d.client as string, value: d.value == null ? null : Number(d.value),
      chance: d.chance_of_sale == null ? null : Number(d.chance_of_sale), days: Math.max(0, daysBetween(inStageSince(d), now)),
    }));
    const valued = ds.filter((d) => d.value != null);
    const biggest = valued.reduce<typeof ds[number] | null>((b, d) => (!b || d.value! > b.value! ? d : b), null);
    return {
      stage, count: ds.length,
      value: valued.reduce((s, d) => s + d.value!, 0), withoutValue: ds.length - valued.length,
      weighted: ds.filter((d) => d.value != null && d.chance != null).reduce((s, d) => s + d.value! * d.chance!, 0),
      avgDays: ds.length ? Math.round(ds.reduce((s, d) => s + d.days, 0) / ds.length) : null,
      stale: ds.filter((d) => d.days > STALE_DAYS).map((d) => d.id),
      biggest: biggest ? { id: biggest.id, client: biggest.client, value: biggest.value! } : null,
    };
  });
  return { year, summary, monthly, cumulative, stages, systems };
}

async function projectsData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const now = today();
  // Active: Projects pipeline, not Support and not Complete.
  const active = (await pool.query(
    `SELECT p.id, p.name, p.client, p.project_stage AS stage, p.due_date,
       COUNT(d.id)::int AS devices,
       COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
       COUNT(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM commissioning_checklists c WHERE c.device_id = d.id::text AND c.status = 'pass'))::int AS commissioned
     FROM projects p LEFT JOIN install_zones z ON z.project_id = p.id LEFT JOIN install_devices d ON d.zone_id = z.id
     WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL AND COALESCE(p.project_stage, 'planning') NOT IN ('complete', 'support')${demo}
     GROUP BY p.id ORDER BY p.due_date NULLS LAST, p.name`
  )).rows.map((p) => ({ id: p.id, name: p.name, client: p.client || "", stage: p.stage || "planning", due: isoDay(p.due_date), devices: p.devices, installed: p.installed, commissioned: p.commissioned }));
  const devices = active.reduce((s, p) => s + p.devices, 0);
  const installed = active.reduce((s, p) => s + p.installed, 0);

  // Needs attention: overdue tasks (Support items are on the Support tab), late orders, and orders
  // arriving in the next 7 days. Most urgent first: the latest first, then the soonest arrival.
  const overdue = (await pool.query(
    `SELECT t.id, t.title, t.due_date, p.id AS project_id, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL AND COALESCE(p.project_stage, 'planning') <> 'support'${demo}
       AND t.status <> 'complete' AND t.due_date IS NOT NULL AND (t.due_date AT TIME ZONE 'America/Jamaica')::date < $1::date`, [now]
  )).rows.map((t) => ({ kind: "task" as const, id: t.id as string, label: t.title as string, projectId: t.project_id as string, project: t.project as string, days: daysBetween(isoDay(t.due_date)!, now) }));
  const orders = (await pool.query(
    `SELECT po.id, po.po_number, po.stage, po.expected_arrival, p.id AS project_id, p.name AS project,
       COALESCE((SELECT string_agg(i.description, ', ' ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '') AS items
     FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE p.deleted_at IS NULL${demo} AND po.expected_arrival IS NOT NULL`
  )).rows.map((o) => ({ id: o.id as string, label: `${o.po_number || "Order"}${o.items ? `: ${o.items}` : ""}`, stage: o.stage as PoStage, expected: isoDay(o.expected_arrival)!, projectId: o.project_id as string, project: o.project as string }));
  const late = orders.filter((o) => isLate({ stage: o.stage, expectedArrival: o.expected }, now));
  const in7 = new Date(Date.parse(now) + 7 * 864e5).toISOString().slice(0, 10);
  const arriving = orders.filter((o) => !late.includes(o) && !["received", "on_site"].includes(o.stage) && o.expected >= now && o.expected <= in7);
  const attention = [
    ...overdue,
    ...late.map((o) => ({ kind: "late-order" as const, id: o.id, label: o.label, projectId: o.projectId, project: o.project, days: daysBetween(o.expected, now) })),
    ...arriving.map((o) => ({ kind: "arriving" as const, id: o.id, label: o.label, projectId: o.projectId, project: o.project, days: -daysBetween(now, o.expected) })),
  ].sort((a, b) => b.days - a.days);

  return {
    activeCount: active.length, active: active.slice(0, 5),
    installedPct: devices ? installed / devices : null,
    overdueCount: overdue.length, lateOrders: late.length,
    attention,
  };
}

async function supportData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const support = `p.pipeline_type = 'project' AND p.project_stage = 'support' AND p.deleted_at IS NULL${demo}`;
  const now = today();
  const open = (await pool.query(
    `SELECT t.id, t.title, t.assignee, t.due_date, t.created_at, p.id AS project_id, p.client FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${support} AND t.status <> 'complete' ORDER BY t.created_at`
  )).rows.map((t) => {
    const due = isoDay(t.due_date);
    return { id: t.id as string, title: t.title as string, client: (t.client || "No client") as string, assignee: (t.assignee || "") as string, age: Math.max(0, daysBetween(isoDay(t.created_at)!, now)), due, overdue: !!due && due < now, projectId: t.project_id as string };
  });
  // Needs attention: overdue first (longest overdue first), then the oldest open.
  const attention = [...open].sort((a, b) => (a.overdue !== b.overdue ? (a.overdue ? -1 : 1) : a.overdue ? a.due!.localeCompare(b.due!) : b.age - a.age));
  const weeks = (await pool.query(
    `WITH w AS (SELECT generate_series(date_trunc('week', NOW() AT TIME ZONE 'America/Jamaica') - INTERVAL '11 weeks', date_trunc('week', NOW() AT TIME ZONE 'America/Jamaica'), INTERVAL '1 week')::date AS wk)
     SELECT w.wk,
       (SELECT COUNT(*)::int FROM tasks t JOIN projects p ON p.id = t.project_id WHERE ${support} AND date_trunc('week', t.created_at AT TIME ZONE 'America/Jamaica')::date = w.wk) AS opened,
       (SELECT COUNT(*)::int FROM tasks t JOIN projects p ON p.id = t.project_id WHERE ${support} AND t.completed_at IS NOT NULL AND date_trunc('week', t.completed_at AT TIME ZONE 'America/Jamaica')::date = w.wk) AS closed
     FROM w ORDER BY w.wk`
  )).rows.map((r) => ({ week: isoDay(r.wk), opened: r.opened, closed: r.closed }));
  const median = (await pool.query(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM t.completed_at - t.created_at) / 86400) AS days, COUNT(*)::int AS n
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${support} AND t.completed_at IS NOT NULL AND date_trunc('month', t.completed_at AT TIME ZONE 'America/Jamaica') = date_trunc('month', NOW() AT TIME ZONE 'America/Jamaica')`
  )).rows[0];
  const camsProblems = (await pool.query(
    `SELECT t.id, t.title, p.id AS project_id, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.deleted_at IS NULL${demo} AND (t.cams_sync_status = 'failed' OR (t.cams_sync_status = 'pending' AND t.cams_sync_at < NOW() - INTERVAL '10 minutes'))
     ORDER BY t.cams_sync_at`
  )).rows.map((t) => ({ id: t.id as string, title: t.title as string, projectId: t.project_id as string, project: t.project as string }));
  return {
    openCount: open.length, overdueCount: open.filter((t) => t.overdue).length,
    closedThisMonth: median?.n ?? 0, medianDaysToClose: median?.days == null ? null : Number(median.days),
    weekly: weeks, attention, camsProblems,
  };
}

export async function dashboardCharts(req: Request) {
  const [sales, projects, support] = await Promise.all([isTech(req) ? Promise.resolve(null) : salesData(req), projectsData(req), supportData(req)]);
  return { sales, projects, support };
}
