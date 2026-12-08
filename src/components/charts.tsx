import type { ReactNode } from "react";
import { G } from "../lib/constants";
import { Skeleton } from "./Skeleton";

// One chart theme for the dashboards (F31, F33), matching the app's dark glass style.

export const CHART = {
  series1: "#338ced", // single-series bars
  series2: "#e76624", // second series (cumulative line, closed per week)
  axis: "#8b949e",
  grid: "rgba(255,255,255,0.06)",
  text: "#e6edf3",
  font: 12,
};

export const tooltipProps = {
  cursor: { fill: "rgba(255,255,255,0.05)" },
  contentStyle: { background: "#161b22", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 10, fontSize: 12, color: CHART.text },
  labelStyle: { color: CHART.text, fontWeight: 700 },
  itemStyle: { color: CHART.text },
};
export const axisProps = { stroke: CHART.axis, tick: { fill: CHART.axis, fontSize: CHART.font }, tickLine: false, axisLine: { stroke: CHART.grid } };

// A dashboard block: a short title, a skeleton while loading, and an empty state.
export function ChartCard({ title, loading, empty, emptyText, onTitle, children }: {
  title: string; loading?: boolean; empty?: boolean; emptyText?: string; onTitle?: () => void; children?: ReactNode;
}) {
  return (
    <section className="rounded-2xl p-4 min-w-0" style={G.card}>
      <div className="mb-3">
        {onTitle ? <button onClick={onTitle} className="text-white text-[14px] font-extrabold hover:underline cursor-pointer text-left">{title}</button> : <h3 className="text-white text-[14px] font-extrabold">{title}</h3>}
      </div>
      {loading ? <Skeleton className="h-40 rounded-xl" /> : empty ? <p className="text-[#8b949e] text-[13px] py-6 text-center">{emptyText ?? "Nothing yet."}</p> : children}
    </section>
  );
}

// A headline number with a small second line; clicking opens its list.
export function StatTile({ label, value, hint, onClick, loading }: { label: string; value: string; hint?: string; onClick?: () => void; loading?: boolean }) {
  return (
    <button onClick={onClick} disabled={!onClick} className="rounded-2xl p-3 md:p-4 text-left min-w-0 enabled:cursor-pointer enabled:hover:bg-white/[0.04]" style={G.card}>
      <p className="text-[#8b949e] text-[11px] md:text-[12px] font-extrabold uppercase tracking-wide truncate">{label}</p>
      {loading ? <Skeleton className="h-7 w-24 mt-2" /> : <p className="text-white text-[1.4rem] md:text-[1.8rem] font-black tracking-tight leading-tight mt-1 truncate">{value}</p>}
      {hint && !loading && <p className="text-[#8b949e] text-[12px] mt-0.5 truncate">{hint}</p>}
    </button>
  );
}
