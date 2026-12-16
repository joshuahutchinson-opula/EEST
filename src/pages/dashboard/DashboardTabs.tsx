import { useEffect, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Line, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CheckSquare, FolderKanban, LifeBuoy, PackageMinus, Settings, Truck } from "lucide-react";
import { toast } from "sonner";
import { clsx } from "clsx";
import { API } from "../../api";
import { ANIMATION_MS, Avatar, BentoGrid, CHART, ChancePill, KpiStrip, KpiTile, LegendDot, ListRow, Widget, axisProps, pct, tooltipProps, usd, usdFull } from "../../components/charts";
import { G, PROJECT_COLUMNS } from "../../lib/constants";
import { FORECAST_FILTER_KEY, PIPELINE_FILTER_KEY } from "../../lib/utils";
import { COLUMNS } from "../pipeline/shared";
import { CalendarSection } from "./CalendarSection";
import { goTo, projectPath } from "../../lib/router";
import type { DashAttention, DashboardCharts, DashLoad, Page } from "../../types";

// The dashboards (F36): dense bento grids. A strip of six KPI tiles, then fixed-height widgets on a
// 12-column grid. Every title and figure opens its list; lists show a fixed number of rows.

export type DashTab = "sales" | "projects" | "support";
type Nav = (p: Page) => void;
type Data = DashboardCharts | null;

const SALES_COLOR = Object.fromEntries(COLUMNS.map((c) => [c.id, c.color]));
const SALES_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]));
const PROJECT_COLOR = Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.color]));
const PROJECT_LABEL = Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.label]));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Categorical slots 1–4 (validated for colour-blind separation on the dark surface) and a neutral Other.
const SYSTEM_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05"];
const OTHER_COLOR = "#6e7681";
const AGE_COLORS = ["#10b981", "#eab308", "#f97316", "#f43f5e"];
const PO_STEPS: [string, string][] = [["ordered", "Ordered"], ["shipped", "Shipped"], ["arrived_jamaica", "In Jamaica"], ["received", "Received"], ["on_site", "On site"]];
// EEST-026: the Proposal & Negotiation dot line runs 0–12 months; time in stage reads in weeks under
// 8 weeks, otherwise months. The stale setting comes from the server with the figures.
const PN_DAYS = 365;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const ageShort = (days: number) => (days < 7 ? "<1 wk" : days < 56 ? `${Math.round(days / 7)} wk` : `${Math.round(days / 30.44)} mo`);
const ageLong = (days: number) => (days < 7 ? "Less than a week" : days < 56 ? plural(Math.round(days / 7), "week") : plural(Math.round(days / 30.44), "month"));

const todayIso = () => new Date().toLocaleDateString("en-CA");
const daysFromToday = (d: string) => Math.round((Date.parse(`${d}T12:00:00`) - Date.parse(`${todayIso()}T12:00:00`)) / 864e5);
const shortDay = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
const monthOf = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1];
const count = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString());

export function useDashboardCharts() {
  const [data, setData] = useState<Data>(null);
  const [failed, setFailed] = useState(false);
  const [animate, setAnimate] = useState(true);
  useEffect(() => {
    let alive = true;
    // Refreshes in the background every minute; the old figures stay up until the new ones arrive.
    const load = () => API.dashboard.charts().then((d) => { if (alive) { setData(d); setFailed(false); } }).catch(() => { if (alive) setFailed(true); });
    load();
    const timer = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  // Charts animate once, on the first load.
  useEffect(() => { if (data && animate) { const t = setTimeout(() => setAnimate(false), ANIMATION_MS + 150); return () => clearTimeout(t); } }, [data, animate]);
  return { data, failed: failed && !data, animate };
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
// The Procurement page (EEST-001), filtered once (e.g. late only).
const openProcurement = (navigate: Nav, filter: { late?: boolean } = {}) => { localStorage.removeItem("procurement_open_order"); localStorage.setItem("procurement_filter_once", JSON.stringify(filter)); navigate("procurement"); };

// Fills the widget body; charts size to it.
const Fill = ({ children }: { children: ReactNode }) => <div className="absolute inset-0">{children}</div>;
const Rows = ({ children }: { children: ReactNode }) => <ul className="flex flex-col gap-0.5">{children}</ul>;

// Horizontal stacked bars: open, with the overdue part in a stronger colour.
function LoadBars({ rows, me, onRow, base = "#338ced", strong = "#f43f5e", strongLabel = "overdue" }: { rows: DashLoad[]; me?: string; onRow?: (name: string) => void; base?: string; strong?: string; strongLabel?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.open));
  return (
    <Rows>
      {rows.map((r) => (
        <ListRow key={r.name} highlight={!!me && r.name === me} onClick={onRow ? () => onRow(r.name) : undefined} className="h-[26px]">
          <span className="w-20 sm:w-24 truncate text-meta text-[#e6edf3] flex-shrink-0" title={r.name}>{r.name}</span>
          <span className="flex-1 h-2.5 rounded-full overflow-hidden flex" style={{ background: "rgba(255,255,255,0.05)" }} title={`${r.open} open · ${r.overdue} ${strongLabel}`}>
            <span className="h-full rounded-l-full" style={{ width: `${(r.overdue / max) * 100}%`, background: strong }} />
            <span className={clsx("h-full", r.overdue ? "" : "rounded-l-full", "rounded-r-full")} style={{ width: `${((r.open - r.overdue) / max) * 100}%`, background: base }} />
          </span>
          <span className="w-14 text-right text-meta tabular-nums text-[#e6edf3] flex-shrink-0">{r.open}{r.overdue > 0 && <span className="text-rose-300"> · {r.overdue}</span>}</span>
        </ListRow>
      ))}
    </Rows>
  );
}

// ---- Sales ----------------------------------------------------------------------------------

export function SalesTab({ data, navigate, animate }: { data: Data; navigate: Nav; animate: boolean }) {
  const s = data?.sales;
  const loading = !data;
  const year = s?.year ?? new Date().getFullYear();
  const forecast = () => openForecast(navigate, year);
  const sales = () => openPipeline(navigate, "sales");
  const k = s?.kpis;
  const anim = { isAnimationActive: animate, animationDuration: ANIMATION_MS };

  const months = (s?.monthly ?? []).map((w, i) => ({ m: MONTHS[i], weighted: w, won: s!.wonByMonth[i], cumulative: s!.cumulative[i] }));
  const yearWeighted = (s?.monthly ?? []).reduce((t, x) => t + x, 0);
  const funnelMax = s?.funnel.length ?? 1;
  const pn = s?.stages ?? [];
  // Stale setting: as the server sent it, or as an admin just saved it (until the next refresh).
  const [staleSaved, setStaleSaved] = useState<Record<string, number> | null>(null);
  const [staleEdit, setStaleEdit] = useState<{ proposal: string; negotiation: string } | null>(null);
  useEffect(() => { setStaleSaved(null); }, [s]);
  const staleDaysOf = (x: { stage: string; staleDays: number }) => staleSaved?.[x.stage] ?? x.staleDays;
  const staleOf = (x: { stage: string; staleDays: number; stale: string[]; deals: { id: string; days: number }[] }) =>
    staleSaved ? x.deals.filter((d) => d.days > staleDaysOf(x)).map((d) => d.id) : x.stale;
  const openStaleEdit = () => {
    const get = (stage: string) => String(pn.find((x) => x.stage === stage) ? staleDaysOf(pn.find((x) => x.stage === stage)!) : 90);
    setStaleEdit((v) => (v ? null : { proposal: get("proposal"), negotiation: get("negotiation") }));
  };
  const saveStale = async () => {
    if (!staleEdit) return;
    const proposal = Number(staleEdit.proposal), negotiation = Number(staleEdit.negotiation);
    if (![proposal, negotiation].every((n) => Number.isInteger(n) && n >= 1 && n <= 730)) { toast.error("Enter a whole number of days from 1 to 730"); return; }
    try { setStaleSaved(await API.dashboard.setStaleDays({ proposal, negotiation })); setStaleEdit(null); toast.success("Stale setting saved"); }
    catch { toast.error("Failed to save"); }
  };
  const pnMaxValue = Math.max(1, ...pn.flatMap((x) => x.deals.map((d) => d.value ?? 0)));
  const systemsTotal = (s?.systems ?? []).reduce((t, x) => t + x.weighted, 0);
  const systems = (s?.systems ?? []).map((x, i) => ({ ...x, color: x.other ? OTHER_COLOR : SYSTEM_COLORS[i], label: x.other ? "Other" : x.name || "Not set", share: systemsTotal ? x.weighted / systemsTotal : 0 }));
  const pickSystem = (x: typeof systems[number]) => openForecast(navigate, year, x.other || !x.name ? undefined : x.name);
  const owners = (s?.owners ?? []).slice(0, 6);
  const ownerMax = Math.max(1, ...owners.map((o) => o.weighted));
  const wonLost = (s?.wonLost ?? []).map((m) => ({ ...m, m: monthOf(m.month) }));
  const won12 = wonLost.reduce((t, m) => t + m.wonCount, 0);

  return (
    <div className="space-y-3">
      <KpiStrip>
        <KpiTile label="Total projected" value={usd(k?.projected.value)} valueTitle={usdFull(k?.projected.value)} sub={`${year} forecast`} kpi={k?.projected} deltaFormat={usd} loading={loading} onClick={forecast} />
        <KpiTile label="Weighted" value={usd(k?.weighted.value)} valueTitle={usdFull(k?.weighted.value)} sub={s && s.summary.totalProjected ? `${pct(s.summary.weighted / s.summary.totalProjected)} of projected` : undefined} kpi={k?.weighted} deltaFormat={usd} loading={loading} onClick={forecast} />
        <KpiTile label="Conservative" value={usd(k?.conservative.value)} valueTitle={usdFull(k?.conservative.value)} sub={s ? `${usd(s.summary.conservativeProfit)} profit` : undefined} kpi={k?.conservative} deltaFormat={usd} loading={loading} onClick={forecast} />
        <KpiTile label="Won this year" value={usd(k?.won.value)} valueTitle={usdFull(k?.won.value)} sub={s ? `${usd(s.summary.wonProfit)} est. profit` : undefined} kpi={k?.won} deltaFormat={usd} loading={loading} onClick={forecast} />
        <KpiTile label="Open deals" value={count(k?.openDeals.value)} sub={s ? `${usd(s.openValue)} entered` : undefined} kpi={k?.openDeals} loading={loading} onClick={sales} />
        <KpiTile label="Win rate" value={pct(k?.winRate.value)} sub="Last 12 months" kpi={k?.winRate} deltaFormat={(n) => `${Math.round(n * 100)} pts`} loading={loading} onClick={sales} />
      </KpiStrip>

      <BentoGrid>
        <Widget span={8} size="medium" title="Forecast by month" onTitle={forecast} figure={usd(yearWeighted)} figureTitle={`${usdFull(yearWeighted)} weighted in ${year}`} loading={loading}
          empty={!months.some((m) => m.weighted || m.won)} emptyText={`No deals closing in ${year}`}
          legend={<><LegendDot color={CHART.series1} label="Weighted" /><LegendDot color={CHART.won} label="Won" /><LegendDot color={CHART.series2} label="Cumulative" line /></>}>
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={months} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="m" {...axisProps} interval="preserveStartEnd" />
                <YAxis {...axisProps} width={44} tickFormatter={(n) => usd(Number(n))} />
                <Tooltip {...tooltipProps} formatter={(v, n) => [usdFull(Number(v)), n === "weighted" ? "Weighted" : n === "won" ? "Won" : "Cumulative"]} />
                {year === new Date().getFullYear() && <ReferenceLine x={MONTHS[new Date().getMonth()]} stroke="#8b949e" strokeDasharray="3 3" label={{ value: "Today", position: "insideTopRight", fill: "#8b949e", fontSize: 10 }} />}
                <Bar dataKey="weighted" fill={CHART.series1} barSize={12} radius={[4, 4, 4, 4]} cursor="pointer" onClick={forecast} {...anim} />
                <Bar dataKey="won" fill={CHART.won} barSize={6} radius={[3, 3, 3, 3]} {...anim} />
                <Line dataKey="cumulative" stroke={CHART.series2} strokeWidth={2} dot={false} {...anim} />
              </ComposedChart>
            </ResponsiveContainer>
          </Fill>
        </Widget>

        <Widget span={4} size="medium" title="Pipeline funnel" onTitle={sales} figure={s ? `${count(k?.openDeals.value)} open` : undefined} loading={loading}>
          <div className="flex flex-col items-center h-full justify-between">
            {(s?.funnel ?? []).map((f, i) => (
              <div key={f.stage} className="w-full flex flex-col items-center">
                <button onClick={() => openSalesStage(navigate, f.stage)} title={`${SALES_LABEL[f.stage]}: ${f.count} deals · ${usdFull(f.value) || "no value"}`}
                  className="h-[22px] rounded-md flex items-center justify-between gap-1 px-2 cursor-pointer hover:brightness-125 min-w-0"
                  style={{ width: `${100 - (i * 50) / Math.max(1, funnelMax - 1)}%`, background: `${SALES_COLOR[f.stage]}33`, boxShadow: `inset 3px 0 0 ${SALES_COLOR[f.stage]}` }}>
                  <span className="text-meta font-bold text-[#e6edf3] truncate">{SALES_LABEL[f.stage]}</span>
                  <span className="text-meta tabular-nums text-white whitespace-nowrap">{f.count}<span className="text-[#8b949e]">{f.value ? ` · ${usd(f.value)}` : ""}</span></span>
                </button>
                {i < funnelMax - 1 && <span className="text-meta leading-[12px] text-[#8b949e] tabular-nums" title="Reached the next stage, deals from the last 12 months">{f.conversion == null ? "" : `↓ ${pct(f.conversion)}`}</span>}
              </div>
            ))}
          </div>
        </Widget>

        <Widget span={6} size="medium" title="Proposal & Negotiation" onTitle={() => openSalesStage(navigate, "proposal")} figure={usd(pn.reduce((t, x) => t + x.value, 0))} figureTitle={usdFull(pn.reduce((t, x) => t + x.value, 0))} loading={loading}
          action={s && <button onClick={openStaleEdit} title="When a deal counts as stale" aria-label="Stale setting" className="text-[#8b949e] hover:text-white cursor-pointer"><Settings className="w-3.5 h-3.5" /></button>}>
          {/* Admins only: the Sales dashboard is only sent to admins, and the server checks the role. */}
          {staleEdit && (
            <div className="absolute inset-0 z-10 rounded-lg p-3 flex flex-col gap-2" style={{ background: "#161b22", border: "1px solid rgba(255,255,255,0.12)" }}>
              <p className="text-white text-body font-bold">Deal is stale after</p>
              {(["proposal", "negotiation"] as const).map((stage) => (
                <label key={stage} className="flex items-center gap-2 text-body text-[#e6edf3]">
                  <input type="number" min={1} max={730} value={staleEdit[stage]} onChange={(e) => setStaleEdit({ ...staleEdit, [stage]: e.target.value })}
                    onKeyDown={(e) => { if (e.key === "Enter") saveStale(); if (e.key === "Escape") setStaleEdit(null); }}
                    className="w-20 h-7 rounded-md px-1.5 text-body text-white outline-none" style={{ ...G.input, background: "#0d1117", colorScheme: "dark" }} />
                  days in {SALES_LABEL[stage]}
                </label>
              ))}
              <div className="flex gap-2 mt-auto">
                <button onClick={saveStale} className="h-7 px-3 rounded-lg text-white text-body font-bold cursor-pointer" style={{ background: "#3b82f6" }}>Save</button>
                <button onClick={() => setStaleEdit(null)} className="h-7 px-3 rounded-lg text-[#e6edf3] text-body font-bold cursor-pointer" style={G.btn}>Cancel</button>
              </div>
            </div>
          )}
          <div className="h-full flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              {pn.map((x) => (
                <div key={x.stage} role="button" tabIndex={0} onClick={() => openSalesStage(navigate, x.stage)} onKeyDown={(e) => { if (e.key === "Enter") openSalesStage(navigate, x.stage); }}
                  className="rounded-lg p-2 min-w-0 cursor-pointer hover:bg-white/[0.05]" style={G.subtle}>
                  <p className="flex items-center gap-1.5 text-label font-extrabold uppercase tracking-wide text-[#8b949e] min-w-0">
                    <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: SALES_COLOR[x.stage] }} /><span className="truncate">{SALES_LABEL[x.stage]}</span>
                    <span className="flex-1" />
                    {staleOf(x).length > 0 && (
                      <button onClick={(e) => { e.stopPropagation(); openSalesStage(navigate, x.stage, staleOf(x), `${staleOf(x).length} stale in ${SALES_LABEL[x.stage]}`); }}
                        className="h-[18px] px-1.5 rounded-full text-meta font-bold normal-case tracking-normal text-amber-300 cursor-pointer hover:brightness-125 whitespace-nowrap" style={{ background: "rgba(245,158,11,0.16)" }} title={`In this stage over ${staleDaysOf(x)} days`}>{staleOf(x).length} stale</button>
                    )}
                  </p>
                  <p className="text-white text-[15px] font-black tabular-nums leading-tight mt-1 truncate" title={usdFull(x.value)}>
                    {x.count} · {usd(x.value) || "$0"}{x.withoutValue > 0 && <span className="text-[#8b949e] text-meta font-bold"> · {x.withoutValue} without value</span>}
                  </p>
                  <p className="text-[#8b949e] text-meta tabular-nums truncate"><span className="text-[#e6edf3]">{usd(x.weighted)}</span> weighted · {ageShort(x.avgDays ?? 0)} avg</p>
                  {/* Aging: one dot per deal by days in the stage, sized by value. */}
                  <div className="relative h-5 mt-1.5" aria-label="Days in stage">
                    <span className="absolute left-0 right-0 top-1/2 h-px" style={{ background: "rgba(255,255,255,0.1)" }} />
                    <span className="absolute top-1/2 h-2 w-px -translate-y-1/2" style={{ left: `${(Math.min(staleDaysOf(x), PN_DAYS) / PN_DAYS) * 100}%`, background: "rgba(245,158,11,0.5)" }} />
                    {x.deals.map((d) => {
                      const size = d.value == null ? 6 : 6 + 8 * Math.sqrt(d.value / pnMaxValue);
                      return <span key={d.id} title={`${d.client} · ${d.name}\n${usdFull(d.value) || "No value"} · ${ageLong(d.days)} in ${SALES_LABEL[x.stage]}`}
                        className="absolute top-1/2 rounded-full ring-1 ring-[#0d1117]" style={{ width: size, height: size, left: `calc(${(Math.min(d.days, PN_DAYS) / PN_DAYS) * 100}% - ${size / 2}px)`, transform: "translateY(-50%)", background: SALES_COLOR[x.stage], opacity: 0.85 }} />;
                    })}
                  </div>
                  <div className="flex justify-between text-[9px] text-[#8b949e] tabular-nums -mt-0.5"><span>0</span><span>3 mo</span><span>6 mo</span><span>9 mo</span><span>12 mo+</span></div>
                </div>
              ))}
            </div>
            <Rows>
              {(s?.topDeals ?? []).map((d) => (
                <ListRow key={d.id} onClick={() => openSalesStage(navigate, d.stage, [d.id], d.client)} className="h-[24px]">
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: SALES_COLOR[d.stage] }} />
                  <span className="flex-1 min-w-0 truncate text-meta"><span className="text-white font-bold">{d.client}</span> <span className="text-[#8b949e]">· {d.name}</span></span>
                  <span className="text-meta tabular-nums text-white" title={usdFull(d.value)}>{usd(d.value)}</span>
                  <ChancePill chance={d.chance} />
                  <span className="w-8 text-right text-meta tabular-nums text-[#8b949e]">{d.days}d</span>
                </ListRow>
              ))}
            </Rows>
          </div>
        </Widget>

        <Widget span={3} size="medium" title="By system type" onTitle={forecast} loading={loading} empty={!systems.length} emptyText="No weighted forecast">
          <div className="h-full flex flex-col">
            <div className="relative h-[104px] flex-shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={systems} dataKey="weighted" nameKey="label" innerRadius={36} outerRadius={50} paddingAngle={2} stroke="none" {...anim}
                    onClick={(_, i) => pickSystem(systems[i])} cursor="pointer">
                    {systems.map((x) => <Cell key={x.label} fill={x.color} />)}
                  </Pie>
                  <Tooltip {...tooltipProps} formatter={(v, n) => [`${usdFull(Number(v))} (${pct(systemsTotal ? Number(v) / systemsTotal : 0)})`, String(n)]} />
                </PieChart>
              </ResponsiveContainer>
              <span className="absolute inset-0 flex items-center justify-center pointer-events-none text-white text-body font-black tabular-nums" title={usdFull(systemsTotal)}>{usd(systemsTotal)}</span>
            </div>
            <Rows>
              {systems.map((x) => (
                <ListRow key={x.label} onClick={() => pickSystem(x)} className="h-[20px]">
                  <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ background: x.color }} />
                  <span className="flex-1 min-w-0 truncate text-meta text-[#e6edf3]" title={x.label}>{x.label}</span>
                  <span className="text-meta tabular-nums text-white" title={usdFull(x.weighted)}>{usd(x.weighted)}</span>
                  <span className="w-8 text-right text-meta tabular-nums text-[#8b949e]">{pct(x.share)}</span>
                </ListRow>
              ))}
            </Rows>
          </div>
        </Widget>

        <Widget span={3} size="medium" title="By lead owner" onTitle={forecast} loading={loading} empty={!owners.length} emptyText="No weighted forecast"
          legend={<><LegendDot color={CHART.series1} label="Weighted" /><LegendDot color={CHART.won} label="Won" line /></>}>
          <Rows>
            {owners.map((o) => (
              <ListRow key={o.name} onClick={forecast} className="h-[30px]">
                <Avatar name={o.name} />
                <span className="flex-1 min-w-0 flex flex-col gap-1">
                  <span className="flex justify-between text-meta min-w-0"><span className="truncate text-[#e6edf3]">{o.name || "No owner"}</span><span className="tabular-nums text-white" title={`${usdFull(o.weighted)} weighted · ${usdFull(o.won)} won`}>{usd(o.weighted)}</span></span>
                  <span className="relative h-2 rounded-full" style={{ background: "rgba(255,255,255,0.05)" }}>
                    <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(o.weighted / ownerMax) * 100}%`, background: CHART.series1 }} />
                    {o.won > 0 && <span className="absolute -top-0.5 -bottom-0.5 w-[3px] rounded-full" style={{ left: `calc(${(o.won / ownerMax) * 100}% - 1.5px)`, background: CHART.won }} />}
                  </span>
                </span>
              </ListRow>
            ))}
          </Rows>
        </Widget>

        <Widget span={6} size="small" title="Closing in 60 days" onTitle={sales} figure={s?.closing.value ? usd(s.closing.value) : undefined} figureTitle={usdFull(s?.closing.value)} loading={loading}
          viewAll={s && s.closing.count > s.closing.rows.length ? { count: s.closing.count, onClick: forecast } : undefined}
          empty={!s?.closing.rows.length} emptyText="No deals closing in the next 60 days">
          <Rows>
            {(s?.closing.rows ?? []).map((d) => (
              <ListRow key={d.id} onClick={() => openSalesStage(navigate, "all", [d.id], d.client)} className="h-[30px]">
                <span className="w-8 text-label font-bold uppercase text-[#8b949e] flex-shrink-0">{MONTHS[d.month - 1]}</span>
                <span className="flex-1 min-w-0 truncate text-meta"><span className="text-white font-bold">{d.client}</span> <span className="text-[#8b949e]">· {d.name}</span></span>
                <span className="text-meta tabular-nums text-white" title={usdFull(d.value)}>{usd(d.value)}</span>
                <ChancePill chance={d.chance} />
                <Avatar name={d.owner} initials={d.initials} color={d.color} />
              </ListRow>
            ))}
          </Rows>
        </Widget>

        <Widget span={6} size="small" title="Won vs lost" onTitle={sales} figure={s ? `${won12} won` : undefined} figureTitle="Last 12 months" loading={loading}
          empty={!wonLost.some((m) => m.wonCount || m.lostCount)} emptyText="No deals closed in the last 12 months"
          legend={<><LegendDot color={CHART.won} label="Won" /><LegendDot color={CHART.lost} label="Lost" /></>}>
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={wonLost} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="m" {...axisProps} interval="preserveStartEnd" />
                <YAxis {...axisProps} width={24} allowDecimals={false} />
                <Tooltip {...tooltipProps} formatter={(v, n, item) => { const p = item.payload as typeof wonLost[number]; return n === "wonCount" ? [`${v} · ${usdFull(p.wonValue)}`, "Won"] : [`${v} · ${usdFull(p.lostValue)}`, "Lost"]; }} />
                <Bar dataKey="wonCount" fill={CHART.won} barSize={8} radius={[3, 3, 3, 3]} {...anim} />
                <Bar dataKey="lostCount" fill={CHART.lost} barSize={8} radius={[3, 3, 3, 3]} {...anim} />
              </BarChart>
            </ResponsiveContainer>
          </Fill>
        </Widget>
      </BentoGrid>
    </div>
  );
}

// ---- Projects -------------------------------------------------------------------------------

function attentionChip(a: DashAttention): [string, "red" | "amber"] {
  if (a.kind === "project") return a.status === "overdue" ? [`${a.days}d overdue`, "red"] : ["Behind", "amber"];
  if (a.kind === "low-stock") return ["Low stock", "amber"];
  if (a.kind === "arriving") return [a.days === 0 ? "Today" : `in ${-a.days}d`, "amber"];
  return [`${a.days}d late`, "red"];
}
const chipClass = (tone: "red" | "amber" | "green") => clsx("text-meta font-bold tabular-nums whitespace-nowrap px-1.5 rounded-full",
  tone === "red" ? "text-rose-300 bg-rose-500/15" : tone === "amber" ? "text-amber-300 bg-amber-500/15" : "text-emerald-300 bg-emerald-500/15");

function DueChip({ due }: { due: string | null }) {
  if (!due) return <span className="w-14 flex-shrink-0" />;
  const d = daysFromToday(due);
  const [text, tone] = d < 0 ? [`${-d}d over`, "red" as const] : d <= 14 ? [d === 0 ? "Today" : `in ${d}d`, "amber" as const] : [shortDay(due), "green" as const];
  return <span className={clsx(chipClass(tone), "w-14 text-center flex-shrink-0")} title={`Due ${shortDay(due)}`}>{text}</span>;
}

export function ProjectsTab({ data, navigate, animate, calendar, me }: { data: Data; navigate: Nav; animate: boolean; calendar?: boolean; me?: string }) {
  const p = data?.projects;
  const loading = !data;
  const k = p?.kpis;
  const [allAttention, setAllAttention] = useState(false);
  const pipeline = () => openPipeline(navigate, "project");
  const anim = { isAnimationActive: animate, animationDuration: ANIMATION_MS };
  const pctDelta = (n: number) => `${Math.round(n * 100)} pts`;
  const ribbonTotal = (p?.byStage ?? []).reduce((t, x) => t + x.count, 0);
  // Needs attention (EEST-014): overdue and behind projects first; a tech sees only the project rows
  // for projects they're on.
  const attention = (p?.attention ?? []).filter((a) => a.kind !== "project" || !me || (a.team ?? []).includes(me));
  // Waiting on the client (EEST-007); a tech sees only the projects they're on.
  const [allWaiting, setAllWaiting] = useState(false);
  const waiting = (p?.waiting ?? []).filter((w) => !me || w.team.includes(me));
  const overWeek = waiting.filter((w) => w.daysWaiting >= 7).length;
  return (
    <div className="space-y-3">
      <KpiStrip>
        <KpiTile label="Active projects" value={count(k?.active.value)} kpi={k?.active} period="week" loading={loading} onClick={pipeline} />
        <KpiTile label="Installed" value={pct(k?.installed.value)} sub={p ? `${p.installedDevices}/${p.devices} devices` : undefined} kpi={k?.installed} deltaFormat={pctDelta} period="week" loading={loading} onClick={() => navigate("install-tracker")} />
        <KpiTile label="Commissioned" value={pct(k?.commissioned.value)} sub={p ? `${p.commissionedDevices}/${p.devices} devices` : undefined} kpi={k?.commissioned} deltaFormat={pctDelta} period="week" loading={loading} onClick={pipeline} />
        <KpiTile label="Overdue tasks" value={count(k?.overdue.value)} kpi={k?.overdue} lowerIsBetter period="week" loading={loading} onClick={() => setAllAttention(true)} />
        <KpiTile label="Late orders" value={count(k?.late.value)} kpi={k?.late} lowerIsBetter period="week" loading={loading} onClick={() => openProcurement(navigate, { late: true })} />
        <KpiTile label="Arriving in 7 days" value={count(k?.arriving.value)} kpi={k?.arriving} period="week" loading={loading} onClick={() => openProcurement(navigate)} />
      </KpiStrip>

      {/* Stage ribbon: active projects by stage. */}
      <section className="h-[56px] rounded-xl px-[14px] flex items-center gap-3 min-w-0" style={G.card}>
        <button onClick={pipeline} className="text-[#8b949e] text-label font-extrabold uppercase tracking-wide hover:text-white cursor-pointer whitespace-nowrap hidden sm:block">By stage</button>
        {loading ? <span className="flex-1 h-7 rounded-md animate-pulse" style={{ background: "rgba(255,255,255,0.04)" }} />
          : ribbonTotal === 0 ? <span className="flex-1 text-center text-[#8b949e] text-body">No active projects</span>
          : <div className="flex-1 flex h-7 gap-[2px] min-w-0">
              {p!.byStage.filter((x) => x.count > 0).map((x) => (
                <button key={x.stage} onClick={pipeline} title={`${PROJECT_LABEL[x.stage]}: ${x.count}`} style={{ flexGrow: x.count, flexBasis: 0, background: `${PROJECT_COLOR[x.stage]}38`, boxShadow: `inset 0 -2px 0 ${PROJECT_COLOR[x.stage]}` }}
                  className="h-full min-w-[28px] rounded-md px-2 flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-125 overflow-hidden">
                  <span className="text-white text-body font-black tabular-nums">{x.count}</span>
                  <span className="text-[#e6edf3] text-meta font-bold truncate hidden md:inline">{PROJECT_LABEL[x.stage]}</span>
                </button>
              ))}
            </div>}
        {!loading && <span className="text-white text-body font-bold tabular-nums whitespace-nowrap">{ribbonTotal}</span>}
      </section>

      <BentoGrid>
        <Widget span={7} size="medium" title="Active projects" onTitle={pipeline} viewAll={p && p.activeCount > p.active.length ? { count: p.activeCount, onClick: pipeline } : undefined}
          figure={p && p.activeCount <= p.active.length ? `${p.activeCount}` : undefined} loading={loading} empty={!p?.active.length} emptyText="No active projects"
          legend={<><LegendDot color={PROJECT_COLOR.installation} label="Installed" /><LegendDot color={PROJECT_COLOR.commissioning} label="Commissioned" /></>}>
          <Rows>
            {(p?.active ?? []).map((x) => {
              const done = x.devices ? (x.installed + x.commissioned) / (2 * x.devices) : null;
              return (
                <ListRow key={x.id} onClick={() => openProject(navigate, x.id)} className="h-[34px]">
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: PROJECT_COLOR[x.stage] }} title={PROJECT_LABEL[x.stage]} />
                  <span className="flex-1 min-w-0 truncate text-meta"><span className="text-white font-bold">{x.name}</span> <span className="text-[#8b949e] hidden sm:inline">· {x.client}</span></span>
                  {done == null ? <span className="text-[#8b949e] text-meta w-[5.5rem] sm:w-[8.5rem] text-right flex-shrink-0">No devices</span> : <>
                    <span className="w-12 sm:w-24 h-2 rounded-full relative flex-shrink-0 overflow-hidden" style={{ background: "rgba(255,255,255,0.06)" }} title={`${x.installed}/${x.devices} installed · ${x.commissioned} commissioned`}>
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(x.installed / x.devices) * 100}%`, background: PROJECT_COLOR.installation }} />
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(x.commissioned / x.devices) * 100}%`, background: PROJECT_COLOR.commissioning }} />
                    </span>
                    <span className="w-9 text-right text-meta font-bold tabular-nums text-[#e6edf3] flex-shrink-0">{Math.round(done * 100)}%</span>
                  </>}
                  <DueChip due={x.due} />
                </ListRow>
              );
            })}
          </Rows>
        </Widget>

        <Widget span={5} size={allAttention ? "auto" : "medium"} title="Needs attention" loading={loading} empty={!attention.length} emptyText="Nothing overdue, behind, late or low"
          viewAll={p && attention.length > 6 ? { count: attention.length, open: allAttention, onClick: () => setAllAttention(!allAttention) } : undefined}
          figure={p && attention.length <= 6 && attention.length > 0 ? `${attention.length}` : undefined} className={allAttention ? "min-h-[280px]" : undefined}>
          <AttentionList rows={allAttention ? attention : attention.slice(0, 6)} navigate={navigate} me={me} />
        </Widget>

        <Widget span="half" size="small" title="Procurement" onTitle={() => openProcurement(navigate)} figure={p ? `${p.procurement.stages.reduce((t, x) => t + x.count, 0)} orders` : undefined} loading={loading}>
          <div className="h-full flex flex-col justify-between">
            <div className="relative flex justify-between pt-1">
              <span className="absolute left-4 right-4 top-[21px] h-[2px]" style={{ background: "rgba(255,255,255,0.08)" }} />
              {PO_STEPS.map(([stage, label]) => {
                const n = p?.procurement.stages.find((x) => x.stage === stage)?.count ?? 0;
                return (
                  <button key={stage} onClick={() => openProcurement(navigate)} className="relative flex flex-col items-center gap-1 cursor-pointer group w-12 min-w-0">
                    <span className={clsx("w-9 h-9 rounded-full flex items-center justify-center text-body font-black tabular-nums group-hover:brightness-125", n ? "text-white" : "text-[#8b949e]")}
                      style={{ background: n ? "#1f3a5f" : "#161b22", border: `2px solid ${n ? CHART.series1 : "rgba(255,255,255,0.1)"}` }}>{n}</span>
                    <span className="text-meta text-[#8b949e] text-center leading-tight">{label}</span>
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => openProcurement(navigate, { late: true })} className="rounded-lg px-2.5 py-2 text-left cursor-pointer hover:bg-white/[0.05]" style={G.subtle}>
                <span className="block text-label font-extrabold uppercase tracking-wide text-[#8b949e]">Late</span>
                <span className={clsx("block text-[18px] font-black tabular-nums leading-tight", p?.procurement.late ? "text-rose-400" : "text-[#8b949e]")}>{p?.procurement.late ?? 0}</span>
              </button>
              <div className="rounded-lg px-2.5 py-2" style={G.subtle}>
                <span className="block text-label font-extrabold uppercase tracking-wide text-[#8b949e]">Next arrival</span>
                <span className="block text-[18px] font-black tabular-nums leading-tight text-white">{p?.procurement.nextArrival ? shortDay(p.procurement.nextArrival) : <span className="text-[#8b949e]">None</span>}</span>
              </div>
            </div>
          </div>
        </Widget>

        <Widget span="half" size="small" title="Team workload" figure={p ? `${p.workload.reduce((t, x) => t + x.open, 0)} open` : undefined} loading={loading} empty={!p?.workload.length} emptyText="No open tasks"
          legend={<><LegendDot color={CHART.series1} label="Open" /><LegendDot color={CHART.lost} label="Overdue" /></>}>
          <LoadBars rows={p?.workload ?? []} me={me} />
        </Widget>

        <Widget span={12} size={allWaiting ? "auto" : "small"} title="Waiting on client"
          figure={p ? `${waiting.length} waiting${overWeek ? ` · ${overWeek} over a week` : ""}` : undefined} figureTitle="Sent to the client and not yet approved or declined" loading={loading}
          empty={!waiting.length} emptyText="Nothing is waiting on a client"
          viewAll={waiting.length > 6 ? { count: waiting.length, open: allWaiting, onClick: () => setAllWaiting(!allWaiting) } : undefined}>
          <WaitingList rows={allWaiting ? waiting : waiting.slice(0, 6)} />
        </Widget>
      </BentoGrid>
      {calendar && <CalendarSection />}
    </div>
  );
}

// Amber after 3 days, red after 7 (EEST-007). A row opens the change order itself.
function WaitingList({ rows }: { rows: NonNullable<Data>["projects"]["waiting"] }) {
  return (
    <Rows>
      {rows.map((w) => (
        <ListRow key={w.id} onClick={() => goTo(`${projectPath(w.projectId, "change-orders")}?co=${encodeURIComponent(w.id)}`)} className="h-[34px]">
          <span className="flex-1 min-w-0 truncate text-meta" title={`${w.what} · ${w.project} · ${w.client}`}>
            <span className="text-white font-bold">{w.project}</span> <span className="text-[#8b949e] hidden sm:inline">· {w.client}</span> <span className="text-[#c9d1d9]">· {w.what}</span>
          </span>
          <span className="text-meta text-[#a3acb9] tabular-nums whitespace-nowrap hidden sm:inline">Sent {new Date(w.sentAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
          {w.daysWaiting >= 3
            ? <span className={clsx(chipClass(w.daysWaiting >= 7 ? "red" : "amber"), "w-[72px] text-center")}>{w.daysWaiting} days</span>
            : <span className="text-meta font-bold tabular-nums whitespace-nowrap px-1.5 w-[72px] text-center text-[#c9d1d9]">{w.daysWaiting === 0 ? "Today" : `${w.daysWaiting} day${w.daysWaiting === 1 ? "" : "s"}`}</span>}
        </ListRow>
      ))}
    </Rows>
  );
}

function AttentionList({ rows, navigate, me }: { rows: DashAttention[]; navigate: Nav; me?: string }) {
  return (
    <Rows>
      {rows.map((a) => {
        const [text, tone] = attentionChip(a);
        if (a.kind === "project") {
          const extra = [a.overdueTasks ? `${a.overdueTasks} overdue task${a.overdueTasks === 1 ? "" : "s"}` : "", a.lateOrders ? `${a.lateOrders} late order${a.lateOrders === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
          return (
            <ListRow key={`project-${a.id}`} onClick={() => openProject(navigate, a.projectId)} className="h-[34px]">
              <FolderKanban className={clsx("w-3.5 h-3.5 flex-shrink-0", tone === "red" ? "text-rose-400" : "text-amber-300")} />
              <span className="flex-1 min-w-0 truncate text-meta" title={`${a.label} · ${a.project} · due ${a.due ? shortDay(a.due) : ""}${a.installedPct == null ? " · no devices" : ` · ${a.installedPct}% installed`}${extra ? ` · ${extra}` : ""}`}>
                <span className="text-white font-bold">{a.label}</span> <span className="text-[#8b949e]">· {a.project}</span>{extra && <span className="text-[#c9d1d9]"> · {extra}</span>}
              </span>
              <span className="text-meta text-[#a3acb9] tabular-nums whitespace-nowrap hidden sm:inline">Due {a.due ? shortDay(a.due) : ""}</span>
              <span className="text-meta text-[#c9d1d9] tabular-nums whitespace-nowrap w-[64px] text-right">{a.installedPct == null ? "No devices" : `${a.installedPct}%`}</span>
              <span className={chipClass(tone)}>{text}</span>
            </ListRow>
          );
        }
        const Icon = a.kind === "task" ? CheckSquare : a.kind === "low-stock" ? PackageMinus : Truck;
        return (
          <ListRow key={`${a.kind}-${a.id}-${a.projectId}`} highlight={!!me && a.assignee === me} onClick={() => openProject(navigate, a.projectId, a.kind === "task" ? "tasks" : a.kind === "low-stock" ? "inventory" : "procurement")} className="h-[34px]">
            <Icon className={clsx("w-3.5 h-3.5 flex-shrink-0", tone === "red" ? "text-rose-400" : "text-amber-300")} />
            <span className="flex-1 min-w-0 truncate text-meta" title={`${a.label} · ${a.project}`}><span className="text-white font-bold">{a.label}</span> <span className="text-[#8b949e]">· {a.project}</span></span>
            {me && a.assignee === me && <span className="text-meta font-bold text-[#58a6ff]">You</span>}
            <span className={chipClass(tone)}>{text}</span>
          </ListRow>
        );
      })}
    </Rows>
  );
}

// ---- Support --------------------------------------------------------------------------------

export function SupportTab({ data, navigate, animate, me }: { data: Data; navigate: Nav; animate: boolean; me?: string }) {
  const s = data?.support;
  const loading = !data;
  const k = s?.kpis;
  const [camsOpen, setCamsOpen] = useState(false);
  const anim = { isAnimationActive: animate, animationDuration: ANIMATION_MS };
  const weekly = (s?.weekly ?? []).map((w) => ({ ...w, label: shortDay(w.week) }));
  const ages = (s?.ages ?? []).map((a, i) => ({ ...a, color: AGE_COLORS[i], share: s?.openCount ? a.count / s.openCount : 0 }));
  const cams = s?.camsProblems ?? [];
  const support = () => openPipeline(navigate, "project");
  const openTask = (projectId: string) => openProject(navigate, projectId, "tasks");
  const days = (n: number | null | undefined) => (n == null ? "" : n < 1 ? "<1" : n.toFixed(1));
  return (
    <div className="space-y-3">
      {cams.length > 0 && (
        <div className="rounded-xl text-body" style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.3)" }}>
          <button onClick={() => (cams.length === 1 ? openTask(cams[0].projectId) : setCamsOpen(!camsOpen))} className="w-full text-left px-3 h-9 flex items-center gap-2 text-amber-300 font-bold cursor-pointer hover:underline">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" /><span className="truncate">{cams.length} support task{cams.length === 1 ? "" : "s"} didn't sync with CAMS</span>
          </button>
          {camsOpen && <ul className="px-2 pb-2">{cams.map((t) => (
            <ListRow key={t.id} onClick={() => openTask(t.projectId)} className="h-[28px]">
              <LifeBuoy className="w-3.5 h-3.5 text-amber-300 flex-shrink-0" /><span className="min-w-0 flex-1 truncate text-meta"><span className="text-white font-bold">{t.title}</span> <span className="text-[#8b949e]">· {t.project}</span></span>
            </ListRow>
          ))}</ul>}
        </div>
      )}
      <KpiStrip>
        <KpiTile label="Open" value={count(k?.open.value)} kpi={k?.open} lowerIsBetter period="week" loading={loading} onClick={support} />
        <KpiTile label="Overdue" value={count(k?.overdue.value)} kpi={k?.overdue} lowerIsBetter period="week" loading={loading} onClick={support} />
        <KpiTile label="Closed this month" value={count(k?.closed.value)} kpi={k?.closed} loading={loading} onClick={support} />
        <KpiTile label="Median days to close" value={days(k?.median.value)} sub="This month" kpi={k?.median} deltaFormat={(n) => n.toFixed(1)} lowerIsBetter loading={loading} />
        <KpiTile label="Oldest open" value={k?.oldest.value == null ? "" : `${k.oldest.value}d`} kpi={k?.oldest} deltaFormat={(n) => `${n}d`} lowerIsBetter period="week" loading={loading} onClick={s?.attention[0] ? () => openTask(s.attention[0].projectId) : undefined} />
        <KpiTile label="CAMS sync issues" value={count(k?.cams.value)} muted={!k?.cams.value} loading={loading} onClick={cams.length ? () => setCamsOpen(true) : undefined} />
      </KpiStrip>

      <BentoGrid>
        <Widget span={8} size="medium" title="Opened vs closed" onTitle={support} figure={s ? `${weekly.reduce((t, w) => t + w.closed, 0)} closed` : undefined} figureTitle="Last 12 weeks" loading={loading}
          empty={weekly.every((w) => !w.opened && !w.closed && !w.backlog)} emptyText="No support tasks in the last 12 weeks"
          legend={<><LegendDot color={CHART.series1} label="Opened" /><LegendDot color={CHART.won} label="Closed" /><LegendDot color={CHART.series2} label="Backlog (right)" line /></>}>
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={weekly} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" />
                <YAxis yAxisId="l" {...axisProps} width={24} allowDecimals={false} />
                <YAxis yAxisId="r" orientation="right" {...axisProps} width={28} allowDecimals={false} />
                <Tooltip {...tooltipProps} labelFormatter={(l) => `Week of ${l}`} formatter={(v, n) => [v, n === "opened" ? "Opened" : n === "closed" ? "Closed" : "Open at week end"]} />
                <Bar yAxisId="l" dataKey="opened" fill={CHART.series1} barSize={8} radius={[3, 3, 3, 3]} {...anim} />
                <Bar yAxisId="l" dataKey="closed" fill={CHART.won} barSize={8} radius={[3, 3, 3, 3]} {...anim} />
                <Line yAxisId="r" dataKey="backlog" stroke={CHART.series2} strokeWidth={2} dot={false} {...anim} />
              </ComposedChart>
            </ResponsiveContainer>
          </Fill>
        </Widget>

        <Widget span={4} size="medium" title="Open by age" onTitle={support} figure={s ? `${s.openCount} open` : undefined} loading={loading} empty={!s?.openCount} emptyText="No open support tasks">
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={ages} margin={{ top: 18, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="label" {...axisProps} interval={0} tickFormatter={(l: string) => l.replace(" days", "d")} />
                <YAxis {...axisProps} width={24} allowDecimals={false} />
                <Tooltip {...tooltipProps} formatter={(v, _n, item) => [`${v} (${pct((item.payload as typeof ages[number]).share)})`, "Open"]} />
                <Bar dataKey="count" barSize={14} radius={[4, 4, 4, 4]} {...anim}>
                  {ages.map((a) => <Cell key={a.label} fill={a.color} />)}
                  <LabelList dataKey="share" position="top" formatter={(v: unknown) => pct(Number(v))} style={{ fill: CHART.axis, fontSize: 11 }} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </Fill>
        </Widget>

        <Widget span={4} size="small" title="By client" onTitle={support} loading={loading} empty={!s?.byClient.length} emptyText="No open support tasks"
          legend={<><LegendDot color="#338ced" label="Open" /><LegendDot color="#1d4f8a" label="Overdue" /></>}>
          <LoadBars rows={s?.byClient ?? []} base="#338ced" strong="#1d4f8a" />
        </Widget>

        <Widget span={4} size="small" title="By technician" onTitle={support} loading={loading} empty={!s?.byTech.length} emptyText="No open support tasks"
          legend={<><LegendDot color="#00a888" label="Open" /><LegendDot color="#006b57" label="Overdue" /></>}>
          <LoadBars rows={s?.byTech ?? []} me={me} base="#00a888" strong="#006b57" />
        </Widget>

        <Widget span={4} size="small" title="Needs attention" onTitle={support} loading={loading} empty={!s?.attention.length} emptyText="No open support tasks"
          viewAll={s && s.openCount > s.attention.length ? { count: s.openCount, onClick: support } : undefined}>
          <Rows>
            {(s?.attention ?? []).map((t) => (
              <ListRow key={t.id} highlight={!!me && t.assignee === me} onClick={() => openTask(t.projectId)} className="h-[30px]">
                <span className="flex-1 min-w-0 truncate text-meta" title={`${t.client} · ${t.title}`}><span className="text-white font-bold">{t.client}</span> <span className="text-[#8b949e]">· {t.title}</span></span>
                <span className={chipClass(t.overdue ? "red" : "amber")} title={t.overdue ? `Overdue, opened ${t.age} days ago` : `Opened ${t.age} days ago`}>{t.age}d</span>
                <Avatar name={t.assignee} highlight={!!me && t.assignee === me} />
              </ListRow>
            ))}
          </Rows>
        </Widget>
      </BentoGrid>
    </div>
  );
}

export function DashTabs({ tabs, value, onChange }: { tabs: DashTab[]; value: DashTab; onChange: (t: DashTab) => void }) {
  return (
    <div className="flex h-8 rounded-lg overflow-hidden w-fit" style={G.btn} role="tablist">
      {tabs.map((t) => <button key={t} role="tab" aria-selected={value === t} onClick={() => onChange(t)} className={clsx("px-3.5 text-body font-bold cursor-pointer", value === t ? "text-white bg-white/[0.12]" : "text-[#8b949e]")}>{t === "sales" ? "Sales" : t === "projects" ? "Projects" : "Support"}</button>)}
    </div>
  );
}
