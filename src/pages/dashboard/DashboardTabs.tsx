import { useEffect, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, LifeBuoy } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { CHART, ChartCard, HBars, Meter, StatTile, axisProps, tooltipProps } from "../../components/charts";
import { G, PROJECT_COLUMNS } from "../../lib/constants";
import { useCurrency } from "../../lib/contexts";
import { COLUMNS } from "../pipeline/shared";
import { PO_STAGE_LABELS } from "../../../server/src/lib/procurementMath";
import { CalendarSection } from "./CalendarSection";
import type { DashboardCharts, DashTask, Page, PoStage } from "../../types";

// The dashboard rebuilt around charts (F31): Sales (admins), Projects and Support. Every tile and
// chart opens the matching list: a page (set up through one-shot localStorage hand-offs) or the
// filtered rows right under the chart.

export type DashTab = "sales" | "projects" | "support";
type Nav = (p: Page) => void;

const SALES_COLOR = Object.fromEntries(COLUMNS.map((c) => [c.id, c.color]));
const SALES_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]));
const PROJECT_COLOR = Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.color]));
const PROJECT_LABEL: Record<string, string> = { ...Object.fromEntries(PROJECT_COLUMNS.map((c) => [c.id, c.label])), support: "Support" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const today = () => new Date().toLocaleDateString("en-CA");
const fmtDay = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");

export function useDashboardCharts() {
  const [data, setData] = useState<DashboardCharts | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let alive = true; API.dashboard.charts().then((d) => alive && setData(d)).catch(() => alive && setFailed(true)); return () => { alive = false; }; }, []);
  return { data, failed };
}

const openProject = (navigate: Nav, id: string, tab?: string) => { localStorage.setItem("active_project_id", id); if (tab) localStorage.setItem("pd_tab", tab); navigate("project-detail"); };
const openPipeline = (navigate: Nav, type: "sales" | "project", forecast = false) => { localStorage.setItem("pipeline_type", type); localStorage.setItem("pipeline_forecast", forecast ? "1" : "0"); navigate("pipeline"); };
const openProcurement = (navigate: Nav, filter: { stage?: string; late?: boolean } = {}) => { localStorage.setItem("inventory_view_once", "procurement"); localStorage.setItem("procurement_filter_once", JSON.stringify(filter)); navigate("inventory"); };

function TaskRows({ tasks, navigate, empty, showClient }: { tasks: DashTask[]; navigate: Nav; empty: string; showClient?: boolean }) {
  const now = today();
  if (tasks.length === 0) return <p className="text-[#8b949e] text-[13px] py-3 text-center">{empty}</p>;
  return (
    <ul className="divide-y divide-white/[0.05] max-h-72 overflow-y-auto">
      {tasks.map((t) => (
        <li key={t.id}><button onClick={() => openProject(navigate, t.projectId, "tasks")} className="w-full text-left flex items-center justify-between gap-3 py-2 px-1 hover:bg-white/[0.03] rounded-lg cursor-pointer">
          <span className="min-w-0"><span className="block text-white text-[13px] font-bold truncate">{t.title}</span><span className="block text-[#8b949e] text-[12px] truncate">{t.assignee || "Unassigned"} · {showClient ? t.client : t.project}</span></span>
          <span className={clsx("text-[12px] font-bold whitespace-nowrap", t.due && t.due < now ? "text-rose-400" : "text-[#8b949e]")}>{t.age !== undefined && !t.due ? `${t.age}d open` : fmtDay(t.due)}</span>
        </button></li>
      ))}
    </ul>
  );
}

// ---- Sales ----------------------------------------------------------------------------------

export function SalesTab({ data, navigate }: { data: DashboardCharts | null; navigate: Nav }) {
  const { fmt } = useCurrency();
  const s = data?.sales;
  const loading = !data;
  const money = (n: number) => fmt(n, true);
  const forecast = () => openPipeline(navigate, "sales", true);
  const months = (s?.monthly ?? []).map((m, i) => ({ month: MONTHS[i], weighted: m, cumulative: s!.cumulative[i] }));
  const anyMonth = months.some((m) => m.weighted > 0);
  const stageRows = (s?.funnel ?? []).map((f) => ({ ...f, name: SALES_LABEL[f.stage] ?? f.stage }));
  const pn = (["proposal", "negotiation"] as const).map((st) => {
    const f = s?.funnel.find((x) => x.stage === st);
    return { stage: st, count: f?.count ?? 0, value: f?.value ?? 0, without: f?.withoutValue ?? 0 };
  });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2 md:gap-3">
        {([["Total Projected Forecast", s?.summary.totalProjected], ["Weighted Forecast", s?.summary.weighted], ["Conservative", s?.summary.conservative], ["Conservative Profit", s?.summary.conservativeProfit], ["Total Project Won", s?.summary.totalWon], ["Est Profit of Project Won", s?.summary.wonProfit]] as const).map(([label, v]) => (
          <StatTile key={label} label={label} value={money(v ?? 0)} hint={s ? `${s.year} forecast` : undefined} loading={loading} onClick={forecast} />
        ))}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <ChartCard title="Forecast revenue by month" sub={s ? `Weighted forecast per close month in ${s.year}, and the running total` : undefined} loading={loading} empty={!anyMonth} emptyText="No deals with a close month this year yet." onTitle={forecast}>
          <ResponsiveContainer width="100%" height={260}>
            <ComposedChart data={months} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART.grid} />
              <XAxis dataKey="month" {...axisProps} />
              <YAxis {...axisProps} width={56} tickFormatter={(n) => money(Number(n))} />
              <Tooltip {...tooltipProps} formatter={(v, n) => [fmt(Number(v)), n === "weighted" ? "Weighted" : "Cumulative"]} />
              <Legend formatter={(v) => <span style={{ color: CHART.axis, fontSize: 12 }}>{v === "weighted" ? "Weighted, month" : "Cumulative"}</span>} />
              <Bar dataKey="weighted" fill={CHART.series1} radius={[4, 4, 0, 0]} barSize={18} cursor="pointer" onClick={forecast} />
              <Line dataKey="cumulative" stroke={CHART.series2} strokeWidth={2} dot={{ r: 3, fill: CHART.series2, strokeWidth: 0 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Pipeline by stage" sub="Deals per stage; value where entered" loading={loading} empty={stageRows.every((r) => r.count === 0)} emptyText="No open deals yet." onTitle={() => openPipeline(navigate, "sales")}>
          <HBars data={stageRows} value={(r) => r.count} format={(n) => String(n)} color={(r) => SALES_COLOR[r.stage]} onPick={() => openPipeline(navigate, "sales")} />
          <p className="text-[#8b949e] text-[12px] mt-2">{stageRows.filter((r) => r.value > 0).map((r) => `${r.name} ${money(r.value)}${r.withoutValue ? ` (${r.withoutValue} without a value)` : ""}`).join(" · ")}</p>
        </ChartCard>
        <ChartCard title="Weighted forecast by lead owner" loading={loading} empty={!s?.byOwner.length} emptyText="No weighted forecast yet." onTitle={forecast}>
          <HBars data={s?.byOwner ?? []} value={(r) => r.weighted} format={money} onPick={forecast} />
        </ChartCard>
        <ChartCard title="Weighted forecast by system type" loading={loading} empty={!s?.bySystem.length} emptyText="No weighted forecast yet." onTitle={forecast}>
          <HBars data={s?.bySystem ?? []} value={(r) => r.weighted} format={money} onPick={forecast} />
        </ChartCard>
      </div>
      <ChartCard title="Proposal & Negotiation" sub="Most stale first. Deals without a value are left out of the totals." loading={loading} empty={!s?.lateStage.length} emptyText="No deals at Proposal or Negotiation yet.">
        <div className="grid grid-cols-2 gap-2 mb-3">
          {pn.map((x) => (
            <div key={x.stage} className="rounded-xl p-3" style={G.subtle}>
              <p className="text-[12px] font-extrabold uppercase tracking-wide flex items-center gap-1.5 text-[#8b949e]"><span className="w-2 h-2 rounded-full" style={{ background: SALES_COLOR[x.stage] }} />{SALES_LABEL[x.stage]}</p>
              <p className="text-white text-[18px] font-black">{x.count} deal{x.count === 1 ? "" : "s"} · {money(x.value)}</p>
              {x.without > 0 && <p className="text-[#8b949e] text-[12px]">{x.without} without a value</p>}
            </div>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] min-w-[640px]">
            <thead><tr className="text-[#8b949e] text-[11px] uppercase tracking-wide text-left">{["Client", "Deal", "Owner", "Value", "Chance", "Close", "In stage"].map((h) => <th key={h} className={clsx("py-1.5 px-2 font-extrabold", ["Value", "Chance", "In stage"].includes(h) && "text-right")}>{h}</th>)}</tr></thead>
            <tbody>{(s?.lateStage ?? []).map((d) => (
              <tr key={d.id} onClick={() => openProject(navigate, d.id)} className="border-t border-white/[0.05] hover:bg-white/[0.03] cursor-pointer">
                <td className="py-1.5 px-2 text-[#e6edf3] max-w-[180px] truncate">{d.client}</td>
                <td className="py-1.5 px-2 text-white font-bold max-w-[240px] truncate"><span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ background: SALES_COLOR[d.stage] }} title={SALES_LABEL[d.stage]} />{d.name}</td>
                <td className="py-1.5 px-2 text-[#e6edf3]">{d.owner}</td>
                <td className="py-1.5 px-2 text-right text-[#e6edf3]">{d.value == null ? "" : fmt(d.value)}</td>
                <td className="py-1.5 px-2 text-right text-[#e6edf3]">{d.chance == null ? "" : `${Math.round(d.chance * 100)}%`}</td>
                <td className="py-1.5 px-2 text-[#e6edf3]">{d.closeMonth ? `${MONTHS[d.closeMonth - 1]} ${d.closeYear ?? ""}` : ""}</td>
                <td className={clsx("py-1.5 px-2 text-right font-bold", d.daysInStage > 30 ? "text-amber-400" : "text-[#e6edf3]")}>{d.daysInStage}d</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </ChartCard>
    </div>
  );
}

// ---- Projects -------------------------------------------------------------------------------

export function ProjectsTab({ data, navigate, calendar }: { data: DashboardCharts | null; navigate: Nav; calendar?: boolean }) {
  const p = data?.projects;
  const loading = !data;
  const stages = PROJECT_COLUMNS.map((c) => ({ stage: c.id, name: PROJECT_LABEL[c.id], count: p?.byStage.find((s) => s.stage === c.id)?.count ?? 0 }));
  const poStages = (p?.procurement.byStage ?? []).map((s) => ({ ...s, name: PO_STAGE_LABELS[s.stage as PoStage] }));
  const pipeline = () => openPipeline(navigate, "project");
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatTile label="Active projects" value={String(stages.filter((s) => s.stage !== "complete" && s.stage !== "support").reduce((n, s) => n + s.count, 0))} loading={loading} onClick={pipeline} />
        <StatTile label="Overdue tasks" value={String(p?.overdue.length ?? 0)} loading={loading} hint="Open past their due date" />
        <StatTile label="Late orders" value={String(p?.procurement.late.length ?? 0)} loading={loading} onClick={() => openProcurement(navigate, { late: true })} />
        <StatTile label="Low stock items" value={String(p?.lowStock.length ?? 0)} loading={loading} onClick={() => { localStorage.setItem("inventory_view_once", "all"); localStorage.setItem("inventory_attention_once", "low_stock"); navigate("inventory"); }} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <ChartCard title="Projects by stage" loading={loading} empty={stages.every((s) => !s.count)} emptyText="No projects in the Projects pipeline yet." onTitle={pipeline}>
          <HBars data={stages} value={(s) => s.count} format={(n) => String(n)} color={(s) => PROJECT_COLOR[s.stage]} onPick={pipeline} />
        </ChartCard>
        <ChartCard title="Install and commissioning progress" sub="Active projects: installed, then commissioned, out of their devices" loading={loading} empty={!p?.progress.length} emptyText="No active projects with devices yet.">
          <div className="max-h-80 overflow-y-auto space-y-1">
            {(p?.progress ?? []).map((x) => (
              <div key={x.id}>
                <Meter label={x.name} pct={x.installed / x.devices} detail={`${x.installed}/${x.devices} installed`} color={PROJECT_COLOR.installation} onClick={() => openProject(navigate, x.id)} />
                <Meter label="" pct={x.commissioned / x.devices} detail={`${x.commissioned}/${x.devices} commissioned`} color={PROJECT_COLOR.commissioning} onClick={() => openProject(navigate, x.id, "commissioning")} />
              </div>
            ))}
          </div>
        </ChartCard>
        <ChartCard title={`Overdue tasks (${p?.overdue.length ?? 0})`} loading={loading}>
          <TaskRows tasks={p?.overdue ?? []} navigate={navigate} empty="No overdue tasks." />
        </ChartCard>
        <ChartCard title={`Due this week (${p?.dueThisWeek.length ?? 0})`} loading={loading}>
          <TaskRows tasks={p?.dueThisWeek ?? []} navigate={navigate} empty="Nothing due in the next 7 days." />
        </ChartCard>
        <ChartCard title="Procurement: orders by stage" loading={loading} empty={poStages.every((s) => !s.count)} emptyText="No orders yet." onTitle={() => openProcurement(navigate)}>
          <HBars data={poStages} value={(s) => s.count} format={(n) => String(n)} onPick={(s) => openProcurement(navigate, { stage: s.stage })} />
        </ChartCard>
        <ChartCard title="Late orders and arrivals in the next 14 days" loading={loading} empty={!p?.procurement.late.length && !p?.procurement.arriving.length} emptyText="No late orders, and nothing due in the next 14 days.">
          <ul className="divide-y divide-white/[0.05] max-h-72 overflow-y-auto">
            {[...(p?.procurement.late ?? []).map((o) => ({ ...o, late: true })), ...(p?.procurement.arriving ?? []).map((o) => ({ ...o, late: false }))].map((o) => (
              <li key={o.id}><button onClick={() => openProject(navigate, o.projectId, "procurement")} className="w-full text-left flex items-center justify-between gap-3 py-2 px-1 hover:bg-white/[0.03] rounded-lg cursor-pointer">
                <span className="min-w-0"><span className="block text-white text-[13px] font-bold truncate">{o.poNumber || "Order"}: {o.items}</span><span className="block text-[#8b949e] text-[12px] truncate">{o.project} · {PO_STAGE_LABELS[o.stage]}</span></span>
                <span className={clsx("text-[12px] font-bold whitespace-nowrap flex items-center gap-1", o.late ? "text-rose-400" : "text-[#8b949e]")}>{o.late && <AlertTriangle className="w-3 h-3" />}{o.late ? "Late, was " : "Due "}{fmtDay(o.expected)}</span>
              </button></li>
            ))}
          </ul>
        </ChartCard>
        <ChartCard title="Inventory reserved by project" sub="Tracked units set aside for a project" loading={loading} empty={!p?.reserved.length} emptyText="No units reserved for projects.">
          <HBars data={p?.reserved ?? []} value={(r) => r.units} format={(n) => String(n)} onPick={(r) => openProject(navigate, r.id, "inventory")} />
        </ChartCard>
        <ChartCard title="Low stock" loading={loading} empty={!p?.lowStock.length} emptyText="Nothing is below its low-stock level.">
          <ul className="divide-y divide-white/[0.05] max-h-72 overflow-y-auto">{(p?.lowStock ?? []).map((i) => (
            <li key={i.id}><button onClick={() => { localStorage.setItem("active_inventory_item_id", i.id); localStorage.setItem("inventory_view_once", "all"); navigate("inventory"); }} className="w-full text-left flex justify-between gap-3 py-2 px-1 hover:bg-white/[0.03] rounded-lg cursor-pointer">
              <span className="text-white text-[13px] font-bold truncate">{i.name}</span><span className="text-amber-400 text-[12px] font-bold whitespace-nowrap">{i.qty} left · low at {i.low}</span>
            </button></li>
          ))}</ul>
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
  // The open tasks behind a clicked bar, listed under the charts.
  const [pick, setPick] = useState<{ label: string; tasks: DashTask[] } | null>(null);
  const BANDS: Record<string, [number, number]> = { "0–2 days": [0, 2], "3–7 days": [3, 7], "8–14 days": [8, 14], "15+ days": [15, Infinity] };
  const open = s?.open ?? [];
  const weekly = (s?.weekly ?? []).map((w) => ({ ...w, label: fmtDay(w.week) }));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatTile label="Open support tasks" value={String(s?.openCount ?? 0)} loading={loading} onClick={() => setPick({ label: "All open support tasks", tasks: open })} />
        <StatTile label="Overdue" value={String(s?.overdue.length ?? 0)} loading={loading} onClick={() => setPick({ label: "Overdue support tasks", tasks: s?.overdue ?? [] })} />
        <StatTile label="Median time to close" value={s?.medianDaysToClose == null ? "—" : `${s.medianDaysToClose < 1 ? "<1" : s.medianDaysToClose.toFixed(1)} days`} hint={s ? `${s.closedThisMonth} closed this month` : undefined} loading={loading} />
        <StatTile label="CAMS sync problems" value={String((s?.camsProblems.length ?? 0) + (s?.unmatchedCams ?? 0))} hint={s?.unmatchedCams ? `${s.unmatchedCams} unmatched request${s.unmatchedCams === 1 ? "" : "s"}` : undefined} loading={loading}
          onClick={s?.unmatchedCams ? () => { localStorage.setItem("clients_view", "cams"); navigate("clients"); } : undefined} />
      </div>
      {pick && (
        <ChartCard title={`${pick.label} (${pick.tasks.length})`}>
          <TaskRows tasks={pick.tasks} navigate={navigate} empty="None." showClient />
          <button onClick={() => setPick(null)} className="mt-2 text-[#58a6ff] text-[12px] font-bold hover:underline cursor-pointer">Close list</button>
        </ChartCard>
      )}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <ChartCard title="Open support tasks by client" loading={loading} empty={!s?.byClient.length} emptyText="No open support tasks.">
          <HBars data={s?.byClient ?? []} value={(c) => c.count} format={(n) => String(n)} onPick={(c) => setPick({ label: `Open for ${c.name}`, tasks: open.filter((t) => t.client === c.name) })} />
        </ChartCard>
        <ChartCard title="Open support tasks by age" loading={loading} empty={!s?.openCount} emptyText="No open support tasks.">
          <HBars data={(s?.byAge ?? []).map((b) => ({ ...b, name: b.band }))} value={(b) => b.count} format={(n) => String(n)} onPick={(b) => { const [min, max] = BANDS[b.band]; setPick({ label: `Open ${b.band}`, tasks: open.filter((t) => (t.age ?? 0) >= min && (t.age ?? 0) <= max) }); }} />
        </ChartCard>
        <ChartCard title="Opened vs closed per week" sub="Support tasks, last 12 weeks" loading={loading} empty={weekly.every((w) => !w.opened && !w.closed)} emptyText="No support tasks opened or closed in the last 12 weeks.">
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
        <ChartCard title="Open support tasks per technician" loading={loading} empty={!s?.byTech.length} emptyText="No open support tasks.">
          <HBars data={s?.byTech ?? []} value={(t) => t.count} format={(n) => String(n)} onPick={(t) => setPick({ label: `Open for ${t.name}`, tasks: open.filter((x) => x.assignee === t.name) })} />
        </ChartCard>
        <ChartCard title={`Overdue (${s?.overdue.length ?? 0})`} loading={loading}>
          <TaskRows tasks={s?.overdue ?? []} navigate={navigate} empty="No overdue support tasks." showClient />
        </ChartCard>
        <ChartCard title="CAMS sync problems" sub="Support tasks whose close didn't reach CAMS" loading={loading} empty={!s?.camsProblems.length} emptyText="Every completed CAMS request has closed in CAMS.">
          <ul className="divide-y divide-white/[0.05]">{(s?.camsProblems ?? []).map((t) => (
            <li key={t.id}><button onClick={() => openProject(navigate, t.projectId, "tasks")} className="w-full text-left py-2 px-1 hover:bg-white/[0.03] rounded-lg cursor-pointer">
              <span className="block text-white text-[13px] font-bold truncate"><LifeBuoy className="w-3 h-3 inline mr-1 text-cyan-400" />{t.title}</span>
              <span className="block text-rose-400 text-[12px] truncate">{t.status === "failed" ? `Failed after ${t.attempts} ${t.attempts === 1 ? "try" : "tries"}` : "Still pending"}{t.error ? `: ${t.error}` : ""}</span>
            </button></li>
          ))}</ul>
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
