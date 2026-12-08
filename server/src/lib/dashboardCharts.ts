import type { Request } from "express";
import pool from "../db";
import { isTech } from "./roles";
import { demoClause } from "./demo";
import { loadForecast } from "./forecast";
import { forecastSummary, monthlyForecast, weightedForecast } from "./forecastMath";
import { PO_STAGES, PoStage, isLate } from "./procurementMath";

// The admin dashboard's charts (F31): Sales (admins only), Projects and Support. Amounts are USD;
// the frontend converts them (F32). Technicians get Projects and Support with no money.

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
const isoDay = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

async function salesData(req: Request) {
  const year = new Date().getFullYear();
  const rows = await loadForecast(year, demoClause(req, "p.is_demo"));
  const summary = forecastSummary(rows);
  const { monthly, cumulative } = monthlyForecast(rows.filter((r) => r.closeYear === year || r.closeYear === null));
  const group = (key: (r: typeof rows[number]) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) { const w = weightedForecast(r); if (w) m.set(key(r) || "Not set", (m.get(key(r) || "Not set") ?? 0) + w); }
    return [...m.entries()].map(([name, weighted]) => ({ name, weighted })).sort((a, b) => b.weighted - a.weighted);
  };
  // Every live sales deal, for the funnel and the Proposal & Negotiation list.
  const deals = (await pool.query(
    `SELECT p.id, p.name, p.client, p.stage, p.assignee_name, p.value, p.chance_of_sale, p.forecast_close_month, p.forecast_close_year, p.stage_history, p.updated_at, p.created_at
     FROM projects p WHERE COALESCE(p.pipeline_type, 'sales') = 'sales' AND p.deleted_at IS NULL${demoClause(req, "p.is_demo")}`
  )).rows;
  const stages = ["lead", "opportunity", "assessment-scheduled", "assessment-completed", "proposal", "negotiation", "win"];
  const funnel = stages.map((stage) => {
    const ds = deals.filter((d) => d.stage === stage);
    const valued = ds.filter((d) => d.value != null);
    return { stage, count: ds.length, value: valued.reduce((s, d) => s + Number(d.value), 0), withoutValue: ds.length - valued.length };
  });
  const now = today();
  const inStageSince = (d: any) => {
    const hist = Array.isArray(d.stage_history) ? d.stage_history : [];
    const last = [...hist].reverse().find((h: any) => h?.stage === d.stage && h?.date);
    return isoDay(last?.date ?? d.created_at) ?? now;
  };
  const late = deals.filter((d) => d.stage === "proposal" || d.stage === "negotiation").map((d) => ({
    id: d.id, client: d.client, name: d.name, stage: d.stage, owner: d.assignee_name || "", value: d.value == null ? null : Number(d.value),
    chance: d.chance_of_sale == null ? null : Number(d.chance_of_sale), closeMonth: d.forecast_close_month ?? null, closeYear: d.forecast_close_year ?? null,
    daysInStage: Math.max(0, daysBetween(inStageSince(d), now)),
  })).sort((a, b) => b.daysInStage - a.daysInStage);
  return { year, summary, monthly, cumulative, byOwner: group((r) => r.leadOwner), bySystem: group((r) => r.systemType), funnel, lateStage: late };
}

async function projectsData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const live = `p.pipeline_type = 'project' AND p.deleted_at IS NULL${demo}`;
  const byStage = (await pool.query(`SELECT p.project_stage AS stage, COUNT(*)::int AS count FROM projects p WHERE ${live} GROUP BY 1`)).rows;
  const progress = (await pool.query(
    `SELECT p.id, p.name, p.project_stage AS stage, COUNT(d.id)::int AS devices,
       COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
       COUNT(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM commissioning_checklists c WHERE c.device_id = d.id::text AND c.status = 'pass'))::int AS commissioned
     FROM projects p JOIN install_zones z ON z.project_id = p.id JOIN install_devices d ON d.zone_id = z.id
     WHERE ${live} AND p.project_stage IN ('planning', 'procurement', 'installation', 'commissioning')
     GROUP BY p.id, p.name, p.project_stage HAVING COUNT(d.id) > 0 ORDER BY p.name`
  )).rows;
  const tasks = (await pool.query(
    `SELECT t.id, t.title, t.assignee, t.due_date, p.id AS project_id, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${live} AND t.status <> 'complete' AND t.due_date IS NOT NULL AND (t.due_date AT TIME ZONE 'America/Jamaica')::date <= CURRENT_DATE + 7
     ORDER BY t.due_date`
  )).rows.map((t) => ({ id: t.id, title: t.title, assignee: t.assignee || "", due: isoDay(t.due_date), projectId: t.project_id, project: t.project }));
  const now = today();
  const orders = (await pool.query(
    `SELECT po.id, po.po_number, po.stage, po.expected_arrival, p.id AS project_id, p.name AS project,
       COALESCE((SELECT string_agg(i.description, ', ' ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '') AS items
     FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE p.deleted_at IS NULL${demo}`
  )).rows.map((o) => ({ id: o.id, poNumber: o.po_number || "", stage: o.stage as PoStage, expected: isoDay(o.expected_arrival), projectId: o.project_id, project: o.project, items: o.items }));
  const in14 = new Date(Date.parse(now) + 14 * 864e5).toISOString().slice(0, 10);
  const reserved = (await pool.query(
    `SELECT p.id, p.name, COUNT(*)::int AS units FROM inventory_items i JOIN projects p ON p.id = i.project_id
     WHERE i.kind = 'unit' AND i.status = 'reserved'${demoClause(req, "i.is_demo")} GROUP BY p.id, p.name ORDER BY units DESC`
  )).rows;
  const lowStock = (await pool.query(
    `SELECT i.id, i.name, i.quantity_on_hand AS qty, i.low_stock_level AS low FROM inventory_items i
     WHERE i.kind <> 'unit' AND i.low_stock_level IS NOT NULL AND i.quantity_on_hand <= i.low_stock_level${demoClause(req, "i.is_demo")} ORDER BY i.quantity_on_hand, i.name`
  )).rows;
  return {
    byStage, progress,
    overdue: tasks.filter((t) => t.due! < now), dueThisWeek: tasks.filter((t) => t.due! >= now),
    procurement: {
      byStage: PO_STAGES.map((s) => ({ stage: s, count: orders.filter((o) => o.stage === s).length })),
      late: orders.filter((o) => isLate({ stage: o.stage, expectedArrival: o.expected }, now)),
      arriving: orders.filter((o) => o.expected && o.expected >= now && o.expected <= in14 && !isLate({ stage: o.stage, expectedArrival: o.expected }, now) && !["received", "on_site"].includes(o.stage)).sort((a, b) => a.expected!.localeCompare(b.expected!)),
    },
    reserved, lowStock,
  };
}

async function supportData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const support = `p.pipeline_type = 'project' AND p.project_stage = 'support' AND p.deleted_at IS NULL${demo}`;
  const now = today();
  const open = (await pool.query(
    `SELECT t.id, t.title, t.assignee, t.due_date, t.created_at, p.id AS project_id, p.client, p.client_id FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${support} AND t.status <> 'complete' ORDER BY t.created_at`
  )).rows.map((t) => ({ ...t, age: Math.max(0, daysBetween(isoDay(t.created_at)!, now)), due: isoDay(t.due_date) }));
  const bands = [{ band: "0–2 days", min: 0, max: 2 }, { band: "3–7 days", min: 3, max: 7 }, { band: "8–14 days", min: 8, max: 14 }, { band: "15+ days", min: 15, max: Infinity }]
    .map((b) => ({ band: b.band, count: open.filter((t) => t.age >= b.min && t.age <= b.max).length }));
  const tally = (key: (t: typeof open[number]) => string) => {
    const m = new Map<string, number>();
    for (const t of open) m.set(key(t), (m.get(key(t)) ?? 0) + 1);
    return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  };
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
    `SELECT t.id, t.title, t.cams_sr_code, t.cams_sync_status, t.cams_sync_error, t.cams_sync_attempts, p.id AS project_id FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.deleted_at IS NULL${demo} AND (t.cams_sync_status = 'failed' OR (t.cams_sync_status = 'pending' AND t.cams_sync_at < NOW() - INTERVAL '10 minutes'))
     ORDER BY t.cams_sync_at`
  )).rows.map((t) => ({ id: t.id, title: t.title, srCode: t.cams_sr_code, status: t.cams_sync_status, error: t.cams_sync_error, attempts: t.cams_sync_attempts, projectId: t.project_id }));
  const unmatched = isTech(req) ? 0 : (await pool.query(`SELECT COUNT(*)::int AS n FROM cams_unmatched_requests`)).rows[0].n;
  const clientIds = new Map(open.map((t) => [t.client || "No client", t.client_id]));
  return {
    openCount: open.length,
    open: open.map((t) => ({ id: t.id, title: t.title, assignee: t.assignee || "Unassigned", client: t.client || "No client", age: t.age, due: t.due, projectId: t.project_id })),
    byClient: tally((t) => t.client || "No client").map((c) => ({ ...c, clientId: clientIds.get(c.name) ?? null })),
    byAge: bands,
    overdue: open.filter((t) => t.due && t.due < now).map((t) => ({ id: t.id, title: t.title, assignee: t.assignee || "", due: t.due, client: t.client, projectId: t.project_id })),
    weekly: weeks,
    medianDaysToClose: median?.days == null ? null : Number(median.days), closedThisMonth: median?.n ?? 0,
    byTech: tally((t) => t.assignee || "Unassigned"),
    camsProblems, unmatchedCams: unmatched,
  };
}

export async function dashboardCharts(req: Request) {
  const [sales, projects, support] = await Promise.all([isTech(req) ? Promise.resolve(null) : salesData(req), projectsData(req), supportData(req)]);
  return { sales, projects, support };
}
