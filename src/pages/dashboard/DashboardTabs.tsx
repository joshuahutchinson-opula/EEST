import { useEffect, useState, type ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CheckSquare, LifeBuoy, Truck } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { CHART, ChartCard, StatTile, axisProps, tooltipProps } from "../../components/charts";
import { G, PROJECT_COLUMNS } from "../../lib/constants";
import { useCurrency } from "../../lib/contexts";
import { FORECAST_FILTER_KEY, PIPELINE_FILTER_KEY } from "../../lib/utils";
import { COLUMNS } from "../pipeline/shared";
import { CalendarSection } from "./CalendarSection";
import type { DashAttention, DashboardCharts, DashSupportTask, Page } from "../../types";

// The dashboards (F33): each tab answers "how are we doing and what needs me". One row of tiles,
// then at most three blocks. Lists show five rows and a View all; every figure opens its list.

export type DashTab = "sales" | "projects" | "support";
type Nav = (p: Page) => void;

const SALES_COLOR = Object.fromEntries(COLUMNS.map((c) => [c.id, c.color]));
const SALES_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]));
const PROJECT_COLOR = Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.color]));
const PROJECT_LABEL = Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.label]));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Categorical slots 1–4 (validated for colour-blind separation on the dark surface) and a neutral Other.
const SYSTEM_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05"];
const OTHER_COLOR = "#6e7681";
const LIST_ROWS = 5;
const fmtDay = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");

export function useDashboardCharts() {
  const [data, setData] = useState<DashboardCharts | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let alive = true; API.dashboard.charts().then((d) => alive && setData(d)).catch(() => alive && setFailed(true)); return () => { alive = false; }; }, []);
  return { data, failed };
}

// ---- Where things open ----------------------------------------------------------------------

const openProject = (navigate: Nav, id: string, tab?: string) => { localStorage.setItem("active_project_id", id); if (tab) localStorage.setItem("pd_tab", tab); navigate("project-detail"); };
const openPipeline = (navigate: Nav, type: "sales" | "project") => { localStorage.setItem("pipeline_type", type); localStorage.setItem("pipeline_forecast", "0"); navigate("pipeline"); };
const openSalesStage = (navigate: Nav, stage: string, ids?: string[], label?: string) => {
  localStorage.setItem(PIPELINE_FILTER_KEY, JSON.stringify({ stage, ids, label }));
  openPipeline(navigate, "sales");
};
const openForecast = (navigate: Nav, year: number, systemType?: string) => {
  localStorage.setItem("pipeline_type", "sales");
  localStorage.setItem("pipeline_forecast", "1");
  localStorage.setItem("forecast_year", String(year));
  if (systemType) localStorage.setItem(FORECAST_FILTER_KEY, JSON.stringify({ systemType }));
  navigate("pipeline");
};
const openProcurement = (navigate: Nav, filter: { late?: boolean } = {}) => { localStorage.setItem("inventory_view_once", "procurement"); localStorage.setItem("procurement_filter_once", JSON.stringify(filter)); navigate("inventory"); };

// ---- Small pieces ---------------------------------------------------------------------------

function ViewAll({ count, open, onClick }: { count: number; open?: boolean; onClick: () => void }) {
  return <button onClick={onClick} className="mt-2 text-[#58a6ff] text-[13px] font-bold hover:underline cursor-pointer">{open ? "Show fewer" : `View all (${count})`}</button>;
}

function Row({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <li><button onClick={onClick} className="w-full text-left flex items-center gap-2.5 py-2 px-1 hover:bg-white/[0.03] rounded-lg cursor-pointer min-w-0">{children}</button></li>;
}

const Empty = ({ text }: { text: string }) => <p className="text-[#8b949e] text-[13px] py-3 text-center">{text}</p>;

// ---- Sales ----------------------------------------------------------------------------------

export function SalesTab({ data, navigate }: { data: DashboardCharts | null; navigate: Nav }) {
  const { fmt } = useCurrency();
  const s = data?.sales;
  const loading = !data;
  const money = (n: number) => fmt(n, true);
  const year = s?.year ?? new Date().getFullYear();
  const forecast = () => openForecast(navigate, year);
  const months = (s?.monthly ?? []).map((m, i) => ({ month: MONTHS[i], weighted: m, cumulative: s!.cumulative[i] }));
  const systemsTotal = (s?.systems ?? []).reduce((t, x) => t + x.weighted, 0);
  const systems = (s?.systems ?? []).map((x, i) => ({ ...x, color: x.other ? OTHER_COLOR : SYSTEM_COLORS[i], label: x.other ? "Other" : x.name || "Not set", pct: systemsTotal ? x.weighted / systemsTotal : 0 }));
  const pickSystem = (x: typeof systems[number]) => openForecast(navigate, year, x.other || !x.name ? undefined : x.name);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 md:gap-3">
        <StatTile label="Weighted Forecast" value={money(s?.summary.weighted ?? 0)} hint={s ? `of ${money(s.summary.totalProjected)} projected` : undefined} loading={loading} onClick={forecast} />
        <StatTile label="Conservative" value={money(s?.summary.conservative ?? 0)} hint={s ? `${money(s.summary.conservativeProfit)} profit` : undefined} loading={loading} onClick={forecast} />
        <StatTile label="Won" value={money(s?.summary.totalWon ?? 0)} hint={s ? `${money(s.summary.wonProfit)} est. profit` : undefined} loading={loading} onClick={forecast} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <ChartCard title="Forecast by month" loading={loading} empty={!months.some((m) => m.weighted > 0)} emptyText="No deals with a close month this year." onTitle={forecast}>
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={months} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART.grid} />
              <XAxis dataKey="month" {...axisProps} interval="preserveStartEnd" />
              <YAxis {...axisProps} width={52} tickFormatter={(n) => money(Number(n))} />
              <Tooltip {...tooltipProps} formatter={(v, n) => [fmt(Number(v)), n === "weighted" ? "Weighted" : "Cumulative"]} />
              <Legend formatter={(v) => <span style={{ color: CHART.axis, fontSize: 12 }}>{v === "weighted" ? "Weighted" : "Cumulative"}</span>} />
              <Bar dataKey="weighted" fill={CHART.series1} radius={[4, 4, 0, 0]} maxBarSize={18} cursor="pointer" onClick={forecast} />
              <Line dataKey="cumulative" stroke={CHART.series2} strokeWidth={2} dot={{ r: 3, fill: CHART.series2, strokeWidth: 0 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Proposal & Negotiation" loading={loading}>
          <div className="grid grid-cols-2 gap-2">
            {(s?.stages ?? []).map((x) => (
              <div key={x.stage} role="button" tabIndex={0} onClick={() => openSalesStage(navigate, x.stage)} onKeyDown={(e) => { if (e.key === "Enter") openSalesStage(navigate, x.stage); }}
                className="rounded-xl p-3 min-w-0 cursor-pointer hover:bg-white/[0.05] space-y-1" style={G.subtle}>
                <p className="text-[12px] font-extrabold uppercase tracking-wide flex items-center gap-1.5 text-[#8b949e]"><span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: SALES_COLOR[x.stage] }} />{SALES_LABEL[x.stage]}</p>
                {x.count === 0 ? <p className="text-[#8b949e] text-[13px]">No deals</p> : <>
                  <p className="text-white text-[15px] font-black leading-snug">{x.count} deal{x.count === 1 ? "" : "s"} · {money(x.value)}{x.withoutValue > 0 && <span className="text-[#8b949e] text-[12px] font-bold"> · {x.withoutValue} without value</span>}</p>
                  <p className="text-[#e6edf3] text-[13px]">{money(x.weighted)} weighted</p>
                  <p className="text-[#8b949e] text-[12px]">{x.avgDays} days in stage, avg.</p>
                  {x.stale.length > 0 && (
                    <button onClick={(e) => { e.stopPropagation(); openSalesStage(navigate, x.stage, x.stale, `${x.stale.length} stale in ${SALES_LABEL[x.stage]}`); }}
                      className="h-6 px-2 rounded-full text-[12px] font-bold text-amber-300 cursor-pointer hover:brightness-125" style={{ background: "rgba(245,158,11,0.16)" }} title="In this stage over 30 days">{x.stale.length} stale</button>
                  )}
                  {x.biggest && <p className="text-[#8b949e] text-[12px] truncate" title={`Biggest: ${x.biggest.client}`}>Biggest: <span className="text-[#e6edf3]">{x.biggest.client}</span> · {money(x.biggest.value)}</p>}
                </>}
              </div>
            ))}
          </div>
        </ChartCard>

        <ChartCard title="Forecast by system type" loading={loading} empty={!systems.length} emptyText="No weighted forecast yet." onTitle={forecast}>
          <div className="flex h-5 gap-[2px] rounded-md overflow-hidden" role="img" aria-label="Weighted forecast by system type">
            {systems.map((x) => (
              <button key={x.label} onClick={() => pickSystem(x)} title={`${x.label}: ${fmt(x.weighted)} (${Math.round(x.pct * 100)}%)`}
                className="h-full cursor-pointer hover:brightness-125 first:rounded-l-md last:rounded-r-md" style={{ width: `${x.pct * 100}%`, background: x.color, minWidth: 4 }} />
            ))}
          </div>
          <ul className="mt-3 space-y-0.5">
            {systems.map((x) => (
              <Row key={x.label} onClick={() => pickSystem(x)}>
                <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: x.color }} />
                <span className="text-[#e6edf3] text-[13px] font-bold truncate flex-1 min-w-0">{x.label}</span>
                <span className="text-[#e6edf3] text-[13px] whitespace-nowrap">{money(x.weighted)}</span>
                <span className="text-[#8b949e] text-[12px] w-10 text-right whitespace-nowrap">{Math.round(x.pct * 100)}%</span>
              </Row>
            ))}
          </ul>
        </ChartCard>
      </div>
    </div>
  );
}

// ---- Projects -------------------------------------------------------------------------------

function attentionWhen(a: DashAttention) {
  if (a.kind === "arriving") return a.days === 0 ? "Today" : `In ${-a.days}d`;
  return `${a.days}d ${a.kind === "task" ? "overdue" : "late"}`;
}

export function ProjectsTab({ data, navigate, calendar }: { data: DashboardCharts | null; navigate: Nav; calendar?: boolean }) {
  const p = data?.projects;
  const loading = !data;
  const [showAll, setShowAll] = useState<null | "all" | "task">(null);
  const attention = (p?.attention ?? []).filter((a) => showAll !== "task" || a.kind === "task");
  const shown = showAll ? attention : attention.slice(0, LIST_ROWS);
  const pipeline = () => openPipeline(navigate, "project");
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatTile label="Active projects" value={String(p?.activeCount ?? 0)} loading={loading} onClick={pipeline} />
        <StatTile label="Devices installed" value={p?.installedPct == null ? "—" : `${Math.round(p.installedPct * 100)}%`} loading={loading} />
        <StatTile label="Overdue tasks" value={String(p?.overdueCount ?? 0)} loading={loading} onClick={p?.overdueCount ? () => setShowAll(showAll === "task" ? null : "task") : undefined} />
        <StatTile label="Late orders" value={String(p?.lateOrders ?? 0)} loading={loading} onClick={() => openProcurement(navigate, { late: true })} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <ChartCard title="Active projects" loading={loading} empty={!p?.active.length} emptyText="No active projects." onTitle={pipeline}>
          <ul>
            {(p?.active ?? []).map((x) => {
              const pct = x.devices ? (x.installed + x.commissioned) / (2 * x.devices) : null;
              return (
                <Row key={x.id} onClick={() => openProject(navigate, x.id)}>
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: PROJECT_COLOR[x.stage] }} title={PROJECT_LABEL[x.stage]} />
                  <span className="min-w-0 flex-1 truncate text-[13px]"><span className="text-white font-bold">{x.name}</span> <span className="text-[#8b949e]">· {x.client}</span></span>
                  {pct == null ? <span className="text-[#8b949e] text-[12px] whitespace-nowrap">No devices</span> : <>
                    <span className="w-14 sm:w-24 h-1.5 rounded-full overflow-hidden relative flex-shrink-0" style={{ background: "rgba(255,255,255,0.08)" }} title={`${x.installed}/${x.devices} installed · ${x.commissioned} commissioned`}>
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(x.installed / x.devices) * 100}%`, background: PROJECT_COLOR.installation }} />
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(x.commissioned / x.devices) * 100}%`, background: PROJECT_COLOR.commissioning }} />
                    </span>
                    <span className="text-[#e6edf3] text-[12px] font-bold w-9 text-right">{Math.round(pct * 100)}%</span>
                  </>}
                </Row>
              );
            })}
          </ul>
          {(p?.activeCount ?? 0) > 0 && <ViewAll count={p!.activeCount} onClick={pipeline} />}
        </ChartCard>

        <ChartCard title={showAll === "task" ? "Overdue tasks" : "Needs attention"} loading={loading}>
          {attention.length === 0 ? <Empty text="Nothing overdue or late." /> : (
            <ul>
              {shown.map((a) => (
                <Row key={`${a.kind}-${a.id}`} onClick={() => openProject(navigate, a.projectId, a.kind === "task" ? "tasks" : "procurement")}>
                  {a.kind === "task" ? <CheckSquare className="w-4 h-4 text-rose-400 flex-shrink-0" /> : <Truck className={clsx("w-4 h-4 flex-shrink-0", a.kind === "late-order" ? "text-rose-400" : "text-sky-400")} />}
                  <span className="min-w-0 flex-1 truncate text-[13px]"><span className="text-white font-bold">{a.label}</span> <span className="text-[#8b949e]">· {a.project}</span></span>
                  <span className={clsx("text-[12px] font-bold whitespace-nowrap", a.kind === "arriving" ? "text-[#8b949e]" : "text-rose-400")}>{attentionWhen(a)}</span>
                </Row>
              ))}
            </ul>
          )}
          {attention.length > LIST_ROWS && <ViewAll count={attention.length} open={!!showAll} onClick={() => setShowAll(showAll ? null : "all")} />}
          {showAll === "task" && attention.length <= LIST_ROWS && <ViewAll count={0} open onClick={() => setShowAll(null)} />}
        </ChartCard>
      </div>
      {calendar && <CalendarSection />}
    </div>
  );
}

// ---- Support --------------------------------------------------------------------------------

export function SupportTab({ data, navigate }: { data: DashboardCharts | null; navigate: Nav }) {
  const s = data?.support;
  const loading = !data;
  const [filter, setFilter] = useState<null | "all" | "overdue">(null);
  const [camsOpen, setCamsOpen] = useState(false);
  const list = (s?.attention ?? []).filter((t) => filter !== "overdue" || t.overdue);
  const shown = filter ? list : list.slice(0, LIST_ROWS);
  const weekly = (s?.weekly ?? []).map((w) => ({ ...w, label: fmtDay(w.week) }));
  const cams = s?.camsProblems ?? [];
  const median = s?.medianDaysToClose;
  const toggle = (f: "all" | "overdue") => setFilter(filter === f ? null : f);
  return (
    <div className="space-y-3">
      {cams.length > 0 && (
        <div className="rounded-xl text-[13px]" style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.3)" }}>
          <button onClick={() => (cams.length === 1 ? openProject(navigate, cams[0].projectId, "tasks") : setCamsOpen(!camsOpen))} className="w-full text-left px-3 py-2 flex items-center gap-2 text-amber-300 font-bold cursor-pointer hover:underline">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />{cams.length} support task{cams.length === 1 ? "" : "s"} didn't close in CAMS
          </button>
          {camsOpen && <ul className="px-2 pb-2">{cams.map((t) => (
            <Row key={t.id} onClick={() => openProject(navigate, t.projectId, "tasks")}>
              <LifeBuoy className="w-3.5 h-3.5 text-amber-300 flex-shrink-0" /><span className="min-w-0 flex-1 truncate"><span className="text-white font-bold">{t.title}</span> <span className="text-[#8b949e]">· {t.project}</span></span>
            </Row>
          ))}</ul>}
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatTile label="Open" value={String(s?.openCount ?? 0)} loading={loading} onClick={s?.openCount ? () => toggle("all") : undefined} />
        <StatTile label="Overdue" value={String(s?.overdueCount ?? 0)} loading={loading} onClick={s?.overdueCount ? () => toggle("overdue") : undefined} />
        <StatTile label="Closed this month" value={String(s?.closedThisMonth ?? 0)} loading={loading} />
        <StatTile label="Median days to close" value={median == null ? "—" : median < 1 ? "<1" : median.toFixed(1)} hint="This month" loading={loading} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <ChartCard title="Opened vs closed (12 weeks)" loading={loading} empty={weekly.every((w) => !w.opened && !w.closed)} emptyText="No support tasks in the last 12 weeks.">
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={weekly} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART.grid} />
              <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" />
              <YAxis {...axisProps} width={32} allowDecimals={false} />
              <Tooltip {...tooltipProps} labelFormatter={(l) => `Week of ${l}`} />
              <Legend formatter={(v) => <span style={{ color: CHART.axis, fontSize: 12 }}>{v === "opened" ? "Opened" : "Closed"}</span>} />
              <Line dataKey="opened" name="opened" stroke={CHART.series1} strokeWidth={2} dot={{ r: 4, fill: CHART.series1, strokeWidth: 0 }} />
              <Line dataKey="closed" name="closed" stroke={CHART.series2} strokeWidth={2} strokeDasharray="5 3" dot={{ r: 4, fill: CHART.series2, strokeWidth: 0 }} />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title={filter === "overdue" ? "Overdue" : "Needs attention"} loading={loading}>
          {list.length === 0 ? <Empty text="No open support tasks." /> : (
            <ul>{shown.map((t: DashSupportTask) => (
              <Row key={t.id} onClick={() => openProject(navigate, t.projectId, "tasks")}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]"><span className="text-white font-bold">{t.client}</span> <span className="text-[#8b949e]">· {t.title}</span></span>
                  <span className="block truncate text-[#8b949e] text-[12px]">{t.assignee || "Unassigned"}</span>
                </span>
                <span className={clsx("text-[12px] font-bold whitespace-nowrap", t.overdue ? "text-rose-400" : "text-[#8b949e]")}>{t.overdue ? `Overdue · ${t.age}d` : `${t.age}d old`}</span>
              </Row>
            ))}</ul>
          )}
          {(list.length > LIST_ROWS || filter) && <ViewAll count={list.length} open={!!filter} onClick={() => setFilter(filter ? null : "all")} />}
        </ChartCard>
      </div>
    </div>
  );
}

export function DashTabs({ tabs, value, onChange }: { tabs: DashTab[]; value: DashTab; onChange: (t: DashTab) => void }) {
  return (
    <div className="flex h-9 rounded-xl overflow-hidden w-fit" style={G.btn} role="tablist">
      {tabs.map((t) => <button key={t} role="tab" aria-selected={value === t} onClick={() => onChange(t)} className={clsx("px-4 text-[13px] font-bold cursor-pointer", value === t ? "text-white bg-white/[0.12]" : "text-[#8b949e]")}>{t === "sales" ? "Sales" : t === "projects" ? "Projects" : "Support"}</button>)}
    </div>
  );
}
