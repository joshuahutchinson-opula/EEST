import type { Request } from "express";
import pool from "../db";
import { isTech } from "./roles";
import { demoClause } from "./demo";
import { loadForecast } from "./forecast";
import { forecastSummary, isWon, monthlyForecast, weightedForecast } from "./forecastMath";

// The dashboards (F36): Sales (admins only), Projects and Support as dense "bento" grids. Every
// figure comes from here, aggregated in SQL, with the previous period and a 12-point series for
// each KPI. The Sales figures that the Forecast tab also shows (projected, weighted, conservative,
// won, by system type) use the same forecast maths so the two always agree. Technicians get
// Projects and Support only, which carry no money. Amounts are USD.

const TZ = "America/Jamaica";
const LOCAL_TODAY = `(NOW() AT TIME ZONE '${TZ}')::date`;
const localDate = (col: string) => `(${col} AT TIME ZONE '${TZ}')::date`;
// EEST-026: a deal is stale after this many days in Proposal / Negotiation. One shared setting
// (app_settings 'sales.stale_days'), sent to the widget with the figures; admins change it there.
export type StaleDays = { proposal: number; negotiation: number };
export const STALE_DEFAULT: StaleDays = { proposal: 90, negotiation: 90 };
export async function loadStaleDays(): Promise<StaleDays> {
  const v = (await pool.query(`SELECT value FROM app_settings WHERE key = 'sales.stale_days'`)).rows[0]?.value ?? {};
  const pick = (n: unknown, d: number) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : d);
  return { proposal: pick(v.proposal, STALE_DEFAULT.proposal), negotiation: pick(v.negotiation, STALE_DEFAULT.negotiation) };
}
const num = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);

// A KPI: its value now, the previous period's, and 12 points ending with the current period.
export interface Kpi { value: number | null; prev: number | null; spark: (number | null)[] }
const kpi = (value: number | null, spark: (number | null)[]): Kpi => ({ value, prev: spark.length > 1 ? spark[spark.length - 2] : null, spark });

// Stage history entries (jsonb [{stage, date}]) as rows, in order, for the projects matching `where`.
const histCte = (where: string) => `hist AS (
  SELECT p.id, h.e->>'stage' AS stage, left(h.e->>'date', 10)::date AS d, h.n
  FROM projects p, jsonb_array_elements(CASE WHEN jsonb_typeof(p.stage_history) = 'array' THEN p.stage_history ELSE '[]'::jsonb END) WITH ORDINALITY h(e, n)
  WHERE ${where} AND h.e->>'date' ~ '^\\d{4}-\\d{2}-\\d{2}')`;

// Month starts for the last 12 months, and Monday week starts for the last 12 weeks (Jamaica time).
const MONTHS_CTE = `ms AS (SELECT generate_series(date_trunc('month', ${LOCAL_TODAY}) - INTERVAL '11 months', date_trunc('month', ${LOCAL_TODAY}), INTERVAL '1 month')::date AS m)`;
// x: the day each week is measured on (its Sunday, or today for this week).
const WEEKS_CTE = `wk AS (SELECT w::date AS w, LEAST(w::date + 6, ${LOCAL_TODAY}) AS x FROM generate_series(date_trunc('week', ${LOCAL_TODAY}) - INTERVAL '11 weeks', date_trunc('week', ${LOCAL_TODAY}), INTERVAL '1 week') w)`;

// ---- Sales ------------------------------------------------------------------------------------

const OPEN_STAGES = ["lead", "opportunity", "assessment-scheduled", "assessment-completed", "proposal", "negotiation"];
const FUNNEL_PATH = [...OPEN_STAGES, "win"];

async function salesData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const SALES = `COALESCE(p.pipeline_type, 'sales') = 'sales' AND p.deleted_at IS NULL${demo}`;
  const year = new Date().getFullYear();
  const rows = await loadForecast(year, demo);
  const summary = forecastSummary(rows);
  const { monthly, cumulative } = monthlyForecast(rows.filter((r) => r.closeYear === year || r.closeYear === null));

  // Month-end pipeline: each deal's stage at the end of each month (from its stage history), with
  // today's value and chance. The last point is today.
  const series = (await pool.query(
    `WITH ${MONTHS_CTE}, ${histCte(SALES)},
     deal_at AS (
       SELECT ms.m, p.value, p.chance_of_sale AS chance,
         (p.forecast_close_month IS NULL OR p.forecast_close_year IS NULL OR p.forecast_close_year = $1) AS in_year,
         COALESCE((SELECT h.stage FROM hist h WHERE h.id = p.id AND h.d < (ms.m + INTERVAL '1 month')::date ORDER BY h.d DESC, h.n DESC LIMIT 1),
                  (SELECT h.stage FROM hist h WHERE h.id = p.id ORDER BY h.d, h.n LIMIT 1), p.stage) AS stage
       FROM ms CROSS JOIN projects p WHERE ${SALES} AND ${localDate("p.created_at")} < (ms.m + INTERVAL '1 month')::date),
     closed AS (
       SELECT p.stage, p.value, COALESCE((SELECT max(h.d) FROM hist h WHERE h.id = p.id AND h.stage = p.stage), ${localDate("p.updated_at")}) AS d
       FROM projects p WHERE ${SALES} AND p.stage IN ('win', 'lose'))
     SELECT ms.m,
       (SELECT COUNT(*) FROM deal_at a WHERE a.m = ms.m AND a.stage NOT IN ('win', 'lose'))::int AS open_count,
       (SELECT COALESCE(SUM(a.value), 0) FROM deal_at a WHERE a.m = ms.m AND a.stage <> 'lose' AND a.in_year) AS projected,
       (SELECT COALESCE(SUM(COALESCE(a.value, 0) * CASE WHEN a.stage = 'win' THEN 1 ELSE a.chance END), 0) FROM deal_at a WHERE a.m = ms.m AND a.stage <> 'lose' AND a.in_year AND (a.chance IS NOT NULL OR a.stage = 'win')) AS weighted,
       (SELECT COUNT(*) FROM closed c WHERE c.stage = 'win' AND c.d >= ms.m AND c.d < (ms.m + INTERVAL '1 month')::date)::int AS won_count,
       (SELECT COALESCE(SUM(c.value), 0) FROM closed c WHERE c.stage = 'win' AND c.d >= ms.m AND c.d < (ms.m + INTERVAL '1 month')::date) AS won_value,
       (SELECT COUNT(*) FROM closed c WHERE c.stage = 'lose' AND c.d >= ms.m AND c.d < (ms.m + INTERVAL '1 month')::date)::int AS lost_count,
       (SELECT COALESCE(SUM(c.value), 0) FROM closed c WHERE c.stage = 'lose' AND c.d >= ms.m AND c.d < (ms.m + INTERVAL '1 month')::date) AS lost_value,
       (SELECT COALESCE(SUM(c.value), 0) FROM closed c WHERE c.stage = 'win' AND c.d >= date_trunc('year', ms.m)::date AND c.d < (ms.m + INTERVAL '1 month')::date) AS won_ytd,
       (SELECT COUNT(*) FILTER (WHERE c.stage = 'win')::float / NULLIF(COUNT(*), 0) FROM closed c WHERE c.d >= (ms.m - INTERVAL '11 months')::date AND c.d < (ms.m + INTERVAL '1 month')::date) AS win_rate
     FROM ms ORDER BY ms.m`, [year]
  )).rows.map((r) => ({
    month: iso(r.m)!, openCount: r.open_count, projected: Number(r.projected), weighted: Number(r.weighted),
    wonCount: r.won_count, wonValue: Number(r.won_value), lostCount: r.lost_count, lostValue: Number(r.lost_value), wonYtd: Number(r.won_ytd), winRate: num(r.win_rate),
  }));

  // Won value by close month this year, for the Forecast by month chart.
  const wonByMonth = Array(12).fill(0) as number[];
  for (const r of (await pool.query(
    `WITH ${histCte(SALES)}
     SELECT EXTRACT(MONTH FROM d)::int AS mo, SUM(value) AS v FROM (
       SELECT p.value, COALESCE((SELECT max(h.d) FROM hist h WHERE h.id = p.id AND h.stage = 'win'), ${localDate("p.updated_at")}) AS d
       FROM projects p WHERE ${SALES} AND p.stage = 'win') w
     WHERE EXTRACT(YEAR FROM d) = $1 GROUP BY 1`, [year]
  )).rows) wonByMonth[r.mo - 1] = Number(r.v) || 0;

  // Funnel: deals in each open stage now, and stage-to-stage conversion over the last 12 months
  // (of the deals created in that time, how many reached each stage, from their stage history).
  const now = (await pool.query(
    `SELECT p.stage, COUNT(*)::int AS n, SUM(p.value) AS value FROM projects p WHERE ${SALES} AND p.stage = ANY($1) GROUP BY p.stage`, [OPEN_STAGES]
  )).rows;
  const reached = (await pool.query(
    `WITH ${histCte(SALES)}, idx AS (SELECT * FROM unnest($1::text[]) WITH ORDINALITY AS v(stage, i)),
     reach AS (SELECT p.id, GREATEST(COALESCE((SELECT i FROM idx WHERE idx.stage = p.stage), 0), COALESCE((SELECT max(idx.i) FROM hist h JOIN idx ON idx.stage = h.stage WHERE h.id = p.id), 0)) AS r
               FROM projects p WHERE ${SALES} AND p.created_at >= NOW() - INTERVAL '12 months')
     SELECT idx.stage, (SELECT COUNT(*) FROM reach WHERE reach.r >= idx.i)::int AS n FROM idx ORDER BY idx.i`, [FUNNEL_PATH]
  )).rows as { stage: string; n: number }[];
  const funnel = OPEN_STAGES.map((stage, i) => {
    const r = now.find((x) => x.stage === stage);
    const from = reached[i]?.n ?? 0, to = reached[i + 1]?.n ?? 0;
    return { stage, count: r?.n ?? 0, value: num(r?.value), conversion: i < OPEN_STAGES.length - 1 && from ? to / from : null };
  });

  // Proposal and Negotiation: every deal, with its days in the stage.
  const deals = (await pool.query(
    `WITH ${histCte(SALES)}
     SELECT p.id, p.name, p.client, p.stage, p.value, p.chance_of_sale AS chance,
       ${LOCAL_TODAY} - COALESCE((SELECT h.d FROM hist h WHERE h.id = p.id AND h.stage = p.stage ORDER BY h.d DESC, h.n DESC LIMIT 1), ${localDate("p.created_at")}) AS days
     FROM projects p WHERE ${SALES} AND p.stage IN ('proposal', 'negotiation') ORDER BY p.value DESC NULLS LAST`
  )).rows.map((d) => ({ id: d.id as string, name: d.name as string, client: (d.client || "") as string, stage: d.stage as string, value: num(d.value), chance: num(d.chance), days: Math.max(0, Number(d.days)) }));
  const staleDays = await loadStaleDays();
  const stages = (["proposal", "negotiation"] as const).map((stage) => {
    const ds = deals.filter((d) => d.stage === stage);
    const valued = ds.filter((d) => d.value != null);
    return {
      stage, count: ds.length, value: valued.reduce((s, d) => s + d.value!, 0), withoutValue: ds.length - valued.length,
      weighted: ds.reduce((s, d) => s + (d.chance == null ? 0 : (d.value ?? 0) * d.chance), 0),
      avgDays: ds.length ? Math.round(ds.reduce((s, d) => s + d.days, 0) / ds.length) : null,
      staleDays: staleDays[stage],
      stale: ds.filter((d) => d.days > staleDays[stage]).map((d) => d.id),
      deals: ds.map(({ id, client, name, value, days }) => ({ id, client, name, value, days })),
    };
  });
  const topDeals = deals.filter((d) => d.value != null).slice(0, 3);

  // Weighted forecast by system type (top four and Other) and by lead owner (with won).
  const bySystem = new Map<string, number>();
  const byOwner = new Map<string, { weighted: number; won: number }>();
  for (const r of rows) {
    const w = weightedForecast(r);
    if (!w) continue;
    bySystem.set(r.systemType || "", (bySystem.get(r.systemType || "") ?? 0) + w);
    const o = byOwner.get(r.leadOwner || "") ?? { weighted: 0, won: 0 };
    o.weighted += w;
    if (isWon(r)) o.won += w;
    byOwner.set(r.leadOwner || "", o);
  }
  const ranked = [...bySystem.entries()].map(([name, weighted]) => ({ name, weighted, other: false })).sort((a, b) => b.weighted - a.weighted);
  const otherSystems = ranked.slice(4).reduce((s, x) => s + x.weighted, 0);
  const systems = [...ranked.slice(0, 4), ...(otherSystems > 0 ? [{ name: "Other", weighted: otherSystems, other: true }] : [])];
  const owners = [...byOwner.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.weighted - a.weighted);

  // Open deals expected to close in the next 60 days (their close month overlaps the window).
  const closing = (await pool.query(
    `SELECT p.id, p.client, p.name, p.value, p.chance_of_sale AS chance, p.forecast_close_month AS mo, p.forecast_close_year AS yr,
       p.assignee_name, p.assignee_initials, p.assignee_color
     FROM projects p WHERE ${SALES} AND p.stage = ANY($1) AND p.forecast_close_month IS NOT NULL AND p.forecast_close_year IS NOT NULL
       AND make_date(p.forecast_close_year, p.forecast_close_month, 1) <= ${LOCAL_TODAY} + 60
       AND (make_date(p.forecast_close_year, p.forecast_close_month, 1) + INTERVAL '1 month')::date > ${LOCAL_TODAY}
     ORDER BY p.forecast_close_year, p.forecast_close_month, p.value DESC NULLS LAST`, [OPEN_STAGES]
  )).rows.map((d) => ({ id: d.id as string, client: (d.client || "") as string, name: d.name as string, value: num(d.value), chance: num(d.chance), month: d.mo as number, year: d.yr as number, owner: (d.assignee_name || "") as string, initials: (d.assignee_initials || "") as string, color: (d.assignee_color || "") as string }));

  const last = series[series.length - 1];
  const openValue = (await pool.query(`SELECT COALESCE(SUM(p.value), 0) AS v FROM projects p WHERE ${SALES} AND p.stage = ANY($1)`, [OPEN_STAGES])).rows[0].v;
  return {
    year, summary,
    kpis: {
      projected: kpi(summary.totalProjected, series.map((s, i) => (i === series.length - 1 ? summary.totalProjected : s.projected))),
      weighted: kpi(summary.weighted, series.map((s, i) => (i === series.length - 1 ? summary.weighted : s.weighted))),
      conservative: kpi(summary.conservative, series.map((s, i) => (i === series.length - 1 ? summary.conservative : s.weighted * 0.3))),
      won: kpi(summary.totalWon, series.map((s, i) => (i === series.length - 1 ? summary.totalWon : s.wonYtd))),
      openDeals: kpi(last?.openCount ?? 0, series.map((s) => s.openCount)),
      winRate: kpi(last?.winRate ?? null, series.map((s) => s.winRate)),
    },
    openValue: Number(openValue),
    monthly, cumulative, wonByMonth,
    funnel, stages, topDeals, systems, owners,
    closing: { count: closing.length, value: closing.reduce((s, d) => s + (d.value ?? 0), 0), rows: closing.slice(0, 5) },
    wonLost: series.map(({ month, wonCount, wonValue, lostCount, lostValue }) => ({ month, wonCount, wonValue, lostCount, lostValue })),
  };
}

// ---- Projects ---------------------------------------------------------------------------------

const PROJECT_STAGES = ["support", "planning", "procurement", "installation", "commissioning", "complete"];

async function projectsData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const PROJ = `p.pipeline_type = 'project' AND p.deleted_at IS NULL${demo}`;
  const ACTIVE = `${PROJ} AND COALESCE(p.project_stage, 'planning') NOT IN ('complete', 'support')`;
  // Overdue tasks and the team's workload leave out Support items (they're on the Support tab).
  const WORK = `${PROJ} AND COALESCE(p.project_stage, 'planning') <> 'support'`;

  const active = (await pool.query(
    `SELECT p.id, p.name, p.client, COALESCE(p.project_stage, 'planning') AS stage, p.due_date,
       ${LOCAL_TODAY} - p.due_date AS overdue_days,
       COUNT(d.id)::int AS devices,
       COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
       COUNT(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM commissioning_checklists c WHERE c.device_id = d.id::text AND c.status = 'pass'))::int AS commissioned
     FROM projects p LEFT JOIN install_zones z ON z.project_id = p.id LEFT JOIN install_devices d ON d.zone_id = z.id
     WHERE ${ACTIVE} GROUP BY p.id ORDER BY p.due_date NULLS LAST, p.name`
  )).rows.map((p) => ({ id: p.id as string, name: p.name as string, client: (p.client || "") as string, stage: p.stage as string, due: iso(p.due_date), devices: p.devices as number, installed: p.installed as number, commissioned: p.commissioned as number }));
  const byStage = PROJECT_STAGES.filter((s) => s !== "support" && s !== "complete").map((stage) => ({ stage, count: active.filter((p) => p.stage === stage).length }));

  // Weekly series. Active projects use each project's stage history; device and commissioning
  // progress are over today's active projects; tasks and orders use their own dates.
  const weekly = (await pool.query(
    `WITH ${WEEKS_CTE}, ${histCte(PROJ)},
     devs AS (SELECT d.status, ${localDate("d.completed_at")} AS done,
                (SELECT min(${localDate("c.updated_at")}) FROM commissioning_checklists c WHERE c.device_id = d.id::text AND c.status = 'pass') AS comm
              FROM projects p JOIN install_zones z ON z.project_id = p.id JOIN install_devices d ON d.zone_id = z.id WHERE ${ACTIVE}),
     tk AS (SELECT t.status, ${localDate("t.created_at")} AS created, ${localDate("t.completed_at")} AS done, ${localDate("t.due_date")} AS due
            FROM tasks t JOIN projects p ON p.id = t.project_id WHERE ${WORK}),
     po AS (SELECT po.stage, po.expected_arrival AS eta, ${localDate("po.created_at")} AS created, ${localDate("po.received_at")} AS received
            FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE p.deleted_at IS NULL${demo})
     SELECT wk.w, wk.x,
       (SELECT COUNT(*) FROM projects p WHERE ${PROJ} AND ${localDate("p.created_at")} <= wk.x AND
          COALESCE((SELECT h.stage FROM hist h WHERE h.id = p.id AND h.stage = ANY($1) AND h.d <= wk.x ORDER BY h.d DESC, h.n DESC LIMIT 1),
                   (SELECT h.stage FROM hist h WHERE h.id = p.id AND h.stage = ANY($1) ORDER BY h.d, h.n LIMIT 1), p.project_stage, 'planning') NOT IN ('complete', 'support'))::int AS active,
       (SELECT COUNT(*) FROM devs)::int AS devices,
       (SELECT COUNT(*) FROM devs WHERE status = 'complete' AND (done IS NULL OR done <= wk.x))::int AS installed,
       (SELECT COUNT(*) FROM devs WHERE comm <= wk.x)::int AS commissioned,
       (SELECT COUNT(*) FROM tk WHERE created <= wk.x AND (status <> 'complete' OR done > wk.x) AND due < wk.x)::int AS overdue,
       (SELECT COUNT(*) FROM po WHERE created <= wk.x AND eta < wk.x AND (stage NOT IN ('received', 'on_site') OR received > wk.x))::int AS late,
       (SELECT COUNT(*) FROM po WHERE created <= wk.x AND eta >= wk.x AND eta <= wk.x + 7 AND (stage NOT IN ('received', 'on_site') OR received > wk.x))::int AS arriving
     FROM wk ORDER BY wk.w`, [PROJECT_STAGES]
  )).rows.map((r) => ({ week: iso(r.w)!, active: r.active as number, devices: r.devices as number, installed: r.installed as number, commissioned: r.commissioned as number, overdue: r.overdue as number, late: r.late as number, arriving: r.arriving as number }));
  const pct = (n: number, d: number) => (d ? n / d : null);
  const devices = active.reduce((s, p) => s + p.devices, 0);
  const installed = active.reduce((s, p) => s + p.installed, 0);
  const commissioned = active.reduce((s, p) => s + p.commissioned, 0);

  // Needs attention: overdue tasks, late orders, low stock reserved for an active project, and
  // orders arriving in the next 7 days.
  const tasks = (await pool.query(
    `SELECT t.id, t.title, t.assignee, p.id AS project_id, p.name AS project, ${LOCAL_TODAY} - ${localDate("t.due_date")} AS days
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${WORK} AND t.status <> 'complete' AND t.due_date IS NOT NULL AND ${localDate("t.due_date")} < ${LOCAL_TODAY}`
  )).rows.map((t) => ({ kind: "task" as const, id: t.id as string, label: t.title as string, assignee: (t.assignee || "") as string, projectId: t.project_id as string, project: t.project as string, days: Number(t.days) }));
  const orders = (await pool.query(
    `SELECT po.id, po.po_number, po.stage, po.expected_arrival, ${LOCAL_TODAY} - po.expected_arrival AS days, p.id AS project_id, p.name AS project,
       COALESCE((SELECT string_agg(i.description, ', ' ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '') AS items
     FROM purchase_orders po JOIN projects p ON p.id = po.project_id
     WHERE p.deleted_at IS NULL${demo} AND po.expected_arrival IS NOT NULL AND po.stage NOT IN ('received', 'on_site')
       AND po.expected_arrival <= ${LOCAL_TODAY} + 7 ORDER BY po.expected_arrival`
  )).rows.map((o) => ({ id: o.id as string, label: `${o.po_number || "Order"}${o.items ? `: ${o.items}` : ""}`, projectId: o.project_id as string, project: o.project as string, days: Number(o.days) }));
  const lowStock = (await pool.query(
    `SELECT DISTINCT ON (ii.id) ii.id, ii.name, ii.quantity_on_hand, ii.low_stock_level, p.id AS project_id, p.name AS project
     FROM inventory_items ii JOIN inventory_transactions it ON it.item_id = ii.id AND it.action = 'reserve' JOIN projects p ON p.id = it.project_id
     WHERE ${ACTIVE} AND ii.kind = 'bulk' AND ii.low_stock_level IS NOT NULL AND ii.quantity_on_hand <= ii.low_stock_level
     ORDER BY ii.id, it.created_at DESC`
  )).rows.map((i) => ({ kind: "low-stock" as const, id: i.id as string, label: `${i.name} (${i.quantity_on_hand} left)`, assignee: "", projectId: i.project_id as string, project: i.project as string, days: 0 }));
  const late = orders.filter((o) => o.days > 0).map((o) => ({ kind: "late-order" as const, ...o, assignee: "" }));
  const arriving = orders.filter((o) => o.days <= 0).map((o) => ({ kind: "arriving" as const, ...o, assignee: "" }));

  // Procurement: orders on projects that aren't complete, by stage.
  const proc = (await pool.query(
    `SELECT po.stage, COUNT(*)::int AS n,
       COUNT(*) FILTER (WHERE po.expected_arrival < ${LOCAL_TODAY} AND po.stage NOT IN ('received', 'on_site'))::int AS late,
       MIN(po.expected_arrival) FILTER (WHERE po.expected_arrival >= ${LOCAL_TODAY} AND po.stage NOT IN ('received', 'on_site')) AS next
     FROM purchase_orders po JOIN projects p ON p.id = po.project_id
     WHERE ${PROJ} AND COALESCE(p.project_stage, 'planning') <> 'complete' GROUP BY po.stage`
  )).rows;
  const nextArrival = proc.map((r) => iso(r.next)).filter(Boolean).sort()[0] ?? null;

  // Deadlines (EEST-002): active projects due in the next 30 days, plus any past due and not
  // complete, soonest first. On track when the share of devices installed is at least the share of
  // time used (from the first move into Installation, or creation, to the due date); behind when more
  // than 15 points under; overdue once past due. Only overdue and behind projects are kept: they join
  // Needs attention (EEST-014).
  const deadlines = (await pool.query(
    `WITH ${histCte(ACTIVE)}
     SELECT p.id, p.name, p.client, p.due_date, ${LOCAL_TODAY} - p.due_date AS overdue_days,
       COALESCE((SELECT MIN(h.d) FROM hist h WHERE h.id = p.id AND h.stage = 'installation'), ${localDate("p.created_at")}) AS start_date,
       p.assignee_name,
       COALESCE((SELECT jsonb_agg(c->>'name') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.collaborators) = 'array' THEN p.collaborators ELSE '[]'::jsonb END) c WHERE c->>'name' IS NOT NULL), '[]'::jsonb) AS collaborators,
       (SELECT COUNT(*) FROM install_zones z JOIN install_devices d ON d.zone_id = z.id WHERE z.project_id = p.id)::int AS devices,
       (SELECT COUNT(*) FROM install_zones z JOIN install_devices d ON d.zone_id = z.id WHERE z.project_id = p.id AND d.status = 'complete')::int AS installed
     FROM projects p
     WHERE ${ACTIVE} AND p.due_date IS NOT NULL AND p.due_date <= ${LOCAL_TODAY} + 30
     ORDER BY p.due_date, p.name`
  )).rows.map((r) => {
    const due = iso(r.due_date)!;
    const start = iso(r.start_date) ?? due;
    const overdueDays = Number(r.overdue_days);
    const span = Math.max(1, (Date.parse(due) - Date.parse(start)) / 86_400_000);
    const used = Math.min(1, Math.max(0, (span - Math.max(0, -overdueDays)) / span));
    const installedShare = r.devices ? r.installed / r.devices : null;
    const status: "on-track" | "behind" | "overdue" = overdueDays > 0 ? "overdue" : installedShare !== null && installedShare * 100 < used * 100 - 15 ? "behind" : "on-track";
    return {
      id: r.id as string, name: r.name as string, client: (r.client || "") as string, due, daysLeft: -overdueDays,
      devices: r.devices as number, installed: r.installed as number, installedPct: installedShare === null ? null : Math.round(installedShare * 100),
      timeUsedPct: Math.round(used * 100), status, team: [r.assignee_name, ...(r.collaborators || [])].filter(Boolean) as string[],
    };
  });

  // Needs attention (EEST-014), each item once: overdue projects, then behind projects (soonest due
  // first), each with its overdue tasks and late orders folded in; then other overdue tasks and late
  // orders (most late first), low stock reserved for an active project, and orders arriving in the
  // next 7 days. Project rows carry their team, so a tech's dashboard can show only their own.
  const flagged = deadlines.filter((d) => d.status !== "on-track");
  const flaggedIds = new Set(flagged.map((d) => d.id));
  const projectRows = [...flagged.filter((d) => d.status === "overdue"), ...flagged.filter((d) => d.status === "behind")].map((d) => ({
    kind: "project" as const, id: d.id, label: d.name, assignee: "", projectId: d.id, project: d.client, days: -d.daysLeft,
    status: d.status as "overdue" | "behind", due: d.due, installedPct: d.installedPct, team: d.team,
    overdueTasks: tasks.filter((t) => t.projectId === d.id).length, lateOrders: late.filter((o) => o.projectId === d.id).length,
  }));
  const attention = [
    ...projectRows,
    ...[...tasks, ...late].filter((x) => !flaggedIds.has(x.projectId)).sort((a, b) => b.days - a.days),
    ...lowStock,
    ...arriving.sort((a, b) => b.days - a.days),
  ];

  // Waiting on the client (EEST-007): change orders sent to the client and not yet approved or
  // declined, longest waiting first. No prices. Each row carries its team, as project rows do.
  const waiting = (await pool.query(
    `SELECT co.id, co.title, p.id AS project_id, p.name, p.client, COALESCE(co.submitted_at, co.updated_at) AS sent_at,
       FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(co.submitted_at, co.updated_at))) / 86400)::int AS days, p.assignee_name,
       COALESCE((SELECT jsonb_agg(c->>'name') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.collaborators) = 'array' THEN p.collaborators ELSE '[]'::jsonb END) c WHERE c->>'name' IS NOT NULL), '[]'::jsonb) AS collaborators
     FROM change_orders co JOIN projects p ON p.id = co.project_id
     WHERE co.status = 'submitted' AND p.deleted_at IS NULL${demo}
     ORDER BY sent_at, p.name`
  )).rows.map((r) => ({
    id: r.id as string, projectId: r.project_id as string, project: r.name as string, client: (r.client || "") as string,
    what: `Change order: ${r.title}`, kind: "change-order" as const, sentAt: (r.sent_at as Date).toISOString(), daysWaiting: Number(r.days),
    team: [r.assignee_name, ...(r.collaborators || [])].filter(Boolean) as string[],
  }));

  // Team workload: open and overdue tasks per person, top 6.
  const workload = (await pool.query(
    `SELECT t.assignee AS name, COUNT(*)::int AS open,
       COUNT(*) FILTER (WHERE t.due_date IS NOT NULL AND ${localDate("t.due_date")} < ${LOCAL_TODAY})::int AS overdue
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${WORK} AND t.status <> 'complete' AND COALESCE(t.assignee, '') <> ''
     GROUP BY t.assignee ORDER BY open DESC, overdue DESC, t.assignee LIMIT 6`
  )).rows as { name: string; open: number; overdue: number }[];

  return {
    kpis: {
      active: kpi(active.length, weekly.map((w) => w.active)),
      installed: kpi(pct(installed, devices), weekly.map((w) => pct(w.installed, w.devices))),
      commissioned: kpi(pct(commissioned, devices), weekly.map((w) => pct(w.commissioned, w.devices))),
      overdue: kpi(tasks.length, weekly.map((w) => w.overdue)),
      late: kpi(late.length, weekly.map((w) => w.late)),
      arriving: kpi(arriving.length, weekly.map((w) => w.arriving)),
    },
    devices, installedDevices: installed, commissionedDevices: commissioned,
    byStage, active: active.slice(0, 6), activeCount: active.length,
    attention, attentionCount: attention.length,
    procurement: { stages: ["ordered", "shipped", "arrived_jamaica", "received", "on_site"].map((stage) => ({ stage, count: proc.find((r) => r.stage === stage)?.n ?? 0 })), late: late.length, nextArrival },
    waiting,
    workload,
  };
}

// ---- Support ----------------------------------------------------------------------------------

async function supportData(req: Request) {
  const demo = demoClause(req, "p.is_demo");
  const SUPPORT = `p.pipeline_type = 'project' AND p.project_stage = 'support' AND p.deleted_at IS NULL${demo}`;
  const TK = `tk AS (SELECT t.id, t.status, t.assignee, p.client, ${localDate("t.created_at")} AS created, ${localDate("t.completed_at")} AS done, ${localDate("t.due_date")} AS due,
                       EXTRACT(EPOCH FROM t.completed_at - t.created_at) / 86400 AS took
                     FROM tasks t JOIN projects p ON p.id = t.project_id WHERE ${SUPPORT})`;
  const OPEN_AT = (x: string) => `created <= ${x} AND (status <> 'complete' OR done > ${x})`;

  const weekly = (await pool.query(
    `WITH ${WEEKS_CTE}, ${TK}
     SELECT wk.w,
       (SELECT COUNT(*) FROM tk WHERE created >= wk.w AND created < wk.w + 7)::int AS opened,
       (SELECT COUNT(*) FROM tk WHERE done >= wk.w AND done < wk.w + 7)::int AS closed,
       (SELECT COUNT(*) FROM tk WHERE ${OPEN_AT("wk.x")})::int AS backlog,
       (SELECT COUNT(*) FROM tk WHERE ${OPEN_AT("wk.x")} AND due < wk.x)::int AS overdue,
       (SELECT MAX(wk.x - created) FROM tk WHERE ${OPEN_AT("wk.x")})::int AS oldest
     FROM wk ORDER BY wk.w`
  )).rows.map((r) => ({ week: iso(r.w)!, opened: r.opened as number, closed: r.closed as number, backlog: r.backlog as number, overdue: r.overdue as number, oldest: r.oldest as number | null }));
  const monthly = (await pool.query(
    `WITH ${MONTHS_CTE}, ${TK}
     SELECT ms.m,
       (SELECT COUNT(*) FROM tk WHERE done >= ms.m AND done < (ms.m + INTERVAL '1 month')::date)::int AS closed,
       (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY took) FROM tk WHERE done >= ms.m AND done < (ms.m + INTERVAL '1 month')::date) AS median
     FROM ms ORDER BY ms.m`
  )).rows.map((r) => ({ month: iso(r.m)!, closed: r.closed as number, median: num(r.median) }));

  const open = (await pool.query(
    `SELECT t.id, t.title, t.assignee, p.id AS project_id, COALESCE(NULLIF(p.client, ''), 'No client') AS client,
       ${LOCAL_TODAY} - ${localDate("t.created_at")} AS age, ${localDate("t.due_date")} AS due,
       (t.due_date IS NOT NULL AND ${localDate("t.due_date")} < ${LOCAL_TODAY}) AS overdue
     FROM tasks t JOIN projects p ON p.id = t.project_id WHERE ${SUPPORT} AND t.status <> 'complete'
     ORDER BY overdue DESC, (CASE WHEN t.due_date IS NOT NULL AND ${localDate("t.due_date")} < ${LOCAL_TODAY} THEN t.due_date END) NULLS LAST, t.created_at`
  )).rows.map((t) => ({ id: t.id as string, title: t.title as string, client: t.client as string, assignee: (t.assignee || "") as string, age: Math.max(0, Number(t.age)), due: iso(t.due), overdue: !!t.overdue, projectId: t.project_id as string }));
  const ages = [[0, 2], [3, 7], [8, 14], [15, Infinity]].map(([lo, hi]) => ({ label: hi === Infinity ? `${lo}+ days` : `${lo}–${hi} days`, count: open.filter((t) => t.age >= lo && t.age <= hi).length }));
  const group = (key: "client" | "assignee") => {
    const m = new Map<string, { name: string; open: number; overdue: number }>();
    for (const t of open) { const name = t[key] || "Unassigned"; const g = m.get(name) ?? { name, open: 0, overdue: 0 }; g.open++; if (t.overdue) g.overdue++; m.set(name, g); }
    return [...m.values()].sort((a, b) => b.open - a.open || b.overdue - a.overdue || a.name.localeCompare(b.name)).slice(0, 6);
  };
  const camsProblems = (await pool.query(
    `SELECT t.id, t.title, p.id AS project_id, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE p.deleted_at IS NULL${demo} AND (t.cams_sync_status = 'failed' OR (t.cams_sync_status = 'pending' AND t.cams_sync_at < NOW() - INTERVAL '10 minutes'))
     ORDER BY t.cams_sync_at`
  )).rows.map((t) => ({ id: t.id as string, title: t.title as string, projectId: t.project_id as string, project: t.project as string }));

  const thisMonth = monthly[monthly.length - 1];
  return {
    kpis: {
      open: kpi(open.length, weekly.map((w) => w.backlog)),
      overdue: kpi(open.filter((t) => t.overdue).length, weekly.map((w) => w.overdue)),
      closed: kpi(thisMonth?.closed ?? 0, monthly.map((m) => m.closed)),
      median: kpi(thisMonth?.median ?? null, monthly.map((m) => m.median)),
      oldest: kpi(open.length ? Math.max(...open.map((t) => t.age)) : null, weekly.map((w) => w.oldest)),
      cams: kpi(camsProblems.length, []),
    },
    weekly: weekly.map(({ week, opened, closed, backlog }) => ({ week, opened, closed, backlog })),
    ages, byClient: group("client"), byTech: group("assignee"),
    attention: open.slice(0, 5), openCount: open.length,
    camsProblems,
  };
}

// ---- Endpoint ---------------------------------------------------------------------------------

// Cached per role (and demo setting) for 60 seconds.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; data: Promise<unknown> }>();
export const clearDashboardCache = () => cache.clear();

export async function dashboardCharts(req: Request) {
  const tech = isTech(req);
  const key = `${tech ? "tech" : "admin"}|${demoClause(req, "p.is_demo")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const data = Promise.all([tech ? Promise.resolve(null) : salesData(req), projectsData(req), supportData(req)])
    .then(([sales, projects, support]) => ({ generatedAt: new Date().toISOString(), sales, projects, support }));
  cache.set(key, { at: Date.now(), data });
  data.catch(() => cache.delete(key));
  return data;
}
