import { useEffect, useState } from "react";
import { Calendar, CheckCircle2, ChevronRight } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { Skeleton } from "../../components/Skeleton";
import { G, PROJECT_COLUMNS } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useRole } from "../../lib/contexts";
import { fmtDay } from "../../lib/utils";
import { CalendarSection } from "./CalendarSection";
import type { OpsDashboardData, Page, TutorialStep } from "../../types";
import { ExportsPanel } from "../../components/ExportsPanel";

export const OPS_DASHBOARD_STEPS: TutorialStep[] = [
  { target: "ops-now", title: "Now", description: "Everything that needs a human today — overdue tasks and overdue subcontractor work, projects with no activity in a week, and commissioning items that have been sitting too long." },
  { target: "ops-pulse", title: "Pulse", description: "A health check on the Project pipeline — how projects are distributed across stages, average time spent per stage, and new vs. closed this week." },
  { target: "ops-next", title: "Next", description: "What's coming in the next 14 days — project due dates and upcoming task deadlines, across every active project." },
  { target: "ops-calendar", title: "Calendar", description: "Everyone's Outlook calendar for the week, with project tasks added automatically. Filter by person, and add, edit or delete events — changes save to Outlook." },
];

export function daysSince(dateStr: string | undefined): number {
  if (!dateStr) return 0;
  return (Date.now() - new Date(dateStr).getTime()) / (24 * 60 * 60 * 1000);
}

export function OpsDashboard({ navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  useAutoTutorial("ops-dashboard", OPS_DASHBOARD_STEPS);
  const [loading, setLoading] = useState(true);
  // Now, Pulse and Next come from one request, computed on the server.
  const [data, setData] = useState<OpsDashboardData | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    API.dashboard.ops().then((d) => { if (alive) setData(d); }).catch(() => {}).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4 max-w-[1400px] mx-auto w-full"><Skeleton className="h-8 w-48" /><Skeleton className="h-40 rounded-2xl" /><div className="grid grid-cols-3 gap-3"><Skeleton className="h-28 rounded-2xl" /><Skeleton className="h-28 rounded-2xl" /><Skeleton className="h-28 rounded-2xl" /></div><Skeleton className="h-40 rounded-2xl" /></div>);

  const t = data?.thresholds ?? { stalledDays: 7, pendingDays: 5, lookaheadDays: 14 };
  const nowRows: { label: string; count: number; urgency: "high" | "medium" | "low" }[] = ([
    { label: "Overdue tasks", count: data?.now.overdueTasks ?? 0, urgency: "high" },
    { label: "Overdue subcontractor tasks", count: data?.now.overdueSubcontractorTasks ?? 0, urgency: "high" },
    { label: `Projects stalled ${t.stalledDays}+ days`, count: data?.now.stalledProjects ?? 0, urgency: "medium" },
    { label: `Commissioning pending ${t.pendingDays}+ days`, count: data?.now.pendingCommissioning ?? 0, urgency: "medium" },
  ] as const).filter((r) => r.count > 0);

  const stageCounts = PROJECT_COLUMNS.map((c) => ({ label: c.label, count: data?.pulse.stageCounts[c.id] ?? 0 })).filter((s) => s.count > 0);
  const avgTimeInStage = data?.pulse.avgDaysInStage ?? 0;
  const newThisWeek = data?.pulse.newThisWeek ?? 0;
  const closedThisWeek = data?.pulse.closedThisWeek ?? 0;
  const nextItems = data?.next ?? [];

  const urgencyStyle = { high: { border: "#f43f5e", bg: "rgba(244,63,94,0.08)", badge: "bg-rose-500/20 text-rose-400" }, medium: { border: "#f59e0b", bg: "rgba(245,158,11,0.08)", badge: "bg-amber-500/20 text-amber-400" }, low: { border: "#8b949e", bg: "rgba(139,148,158,0.06)", badge: "bg-white/[0.08] text-[#8b949e]" } };

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1400px] mx-auto w-full space-y-4 md:space-y-6">
      <div><h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Dashboard</h1><p className="text-[#8b949e] text-[13px] mt-0.5">What needs attention right now, at a glance</p></div>

      <div data-tour="ops-now" className="rounded-2xl overflow-hidden" style={G.card}>
        <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
          <h3 className="text-white text-[15px] font-extrabold">Now</h3>
          {nowRows.length > 0 && <span className="text-[12px] font-extrabold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400">{nowRows.reduce((s, r) => s + r.count, 0)} need attention</span>}
        </div>
        {nowRows.length === 0 ? (
          <div className="px-4 py-6 text-center"><CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto mb-2" /><p className="text-[#8b949e] text-[13px]">Nothing urgent — everything's on track.</p></div>
        ) : (
          <div>
            {nowRows.map((row) => {
              const style = urgencyStyle[row.urgency];
              return (
                <div key={row.label} className="flex items-center justify-between px-4 py-3" style={{ borderLeft: `3px solid ${style.border}`, background: style.bg, borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                  <span className="text-white text-[13px] font-bold">{row.label}</span>
                  <span className={clsx("text-[12px] font-extrabold px-2 py-0.5 rounded-full", style.badge)}>{row.count}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {!tech && (
        <div data-tour="ops-pulse">
          <h3 className="text-white text-[15px] font-extrabold mb-3">Pulse</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-2xl p-4" style={G.card}>
              <p className="text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest mb-3">Stage Distribution</p>
              {stageCounts.length === 0 ? <p className="text-[#8b949e] text-[13px]">No active projects</p> : (
                <div className="space-y-1.5">{stageCounts.map((s) => (<div key={s.label} className="flex items-center justify-between"><span className="text-[#8b949e] text-[13px]">{s.label}</span><span className="text-white text-[13px] font-extrabold">{s.count}</span></div>))}</div>
              )}
            </div>
            <div className="rounded-2xl p-4 flex flex-col items-center justify-center text-center" style={G.card}>
              <p className="text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest mb-2">Avg Time in Stage</p>
              <p className="text-white text-[2rem] font-extrabold leading-none">{avgTimeInStage}<span className="text-[14px] text-[#8b949e] font-bold ml-1">days</span></p>
            </div>
            <div className="rounded-2xl p-4" style={G.card}>
              <p className="text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest mb-3">This Week</p>
              <div className="flex items-center justify-between"><span className="text-[#8b949e] text-[13px]">New</span><span className="text-emerald-400 text-[15px] font-extrabold">{newThisWeek}</span></div>
              <div className="flex items-center justify-between mt-1.5"><span className="text-[#8b949e] text-[13px]">Closed</span><span className="text-blue-400 text-[15px] font-extrabold">{closedThisWeek}</span></div>
            </div>
          </div>
        </div>
      )}

      <div data-tour="ops-next" className="rounded-2xl overflow-hidden" style={G.card}>
        <div className="px-4 py-3" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}><h3 className="text-white text-[15px] font-extrabold">Next 14 Days</h3></div>
        {nextItems.length === 0 ? (
          <div className="px-4 py-6 text-center"><Calendar className="w-8 h-8 text-[#484f58] mx-auto mb-2" /><p className="text-[#8b949e] text-[13px]">Nothing due in the next {t.lookaheadDays} days.</p></div>
        ) : (
          <div>{nextItems.map((item, i) => (
            <div key={i} className="flex items-center justify-between px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <div className="min-w-0"><p className="text-white text-[13px] font-bold truncate">{item.label}</p><p className="text-[#8b949e] text-[11px]">{item.sublabel}</p></div>
              <span className="text-[#8b949e] text-[12px] flex-shrink-0">{fmtDay(item.date, { year: true })}</span>
            </div>
          ))}</div>
        )}
      </div>

      {!tech && <CalendarSection />}

      <ExportsPanel />

      <button onClick={() => navigate("pipeline")} className="text-[#8b949e] hover:text-white text-[13px] font-bold cursor-pointer flex items-center gap-1.5">View full Pipeline <ChevronRight className="w-3.5 h-3.5" /></button>
    </div>
  );
}
