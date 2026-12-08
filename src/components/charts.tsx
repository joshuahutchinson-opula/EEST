import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { G } from "../lib/constants";
import { Skeleton } from "./Skeleton";

// One chart theme for the dashboards (F31), matching the app's dark glass style. Stage colours
// come from the pipeline columns; everything else uses the first series slot. Stage bars are
// always named on their axis, so colour is never the only way to tell stages apart.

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

// A dashboard card: title, optional figure line, skeleton while loading, an empty state that says what's missing.
export function ChartCard({ title, sub, loading, empty, emptyText, onTitle, children, className }: {
  title: string; sub?: ReactNode; loading?: boolean; empty?: boolean; emptyText?: string; onTitle?: () => void; children?: ReactNode; className?: string;
}) {
  return (
    <section className={`rounded-2xl p-4 min-w-0 ${className ?? ""}`} style={G.card}>
      <div className="mb-3">
        {onTitle ? <button onClick={onTitle} className="text-white text-[14px] font-extrabold hover:underline cursor-pointer text-left">{title}</button> : <h3 className="text-white text-[14px] font-extrabold">{title}</h3>}
        {sub && <p className="text-[#8b949e] text-[12px] mt-0.5">{sub}</p>}
      </div>
      {loading ? <Skeleton className="h-40 rounded-xl" /> : empty ? <p className="text-[#8b949e] text-[13px] py-6 text-center">{emptyText ?? "Nothing yet."}</p> : children}
    </section>
  );
}

// A headline number that opens its list.
export function StatTile({ label, value, hint, onClick, loading }: { label: string; value: string; hint?: string; onClick?: () => void; loading?: boolean }) {
  return (
    <button onClick={onClick} disabled={!onClick} className="rounded-2xl p-3 md:p-4 text-left min-w-0 enabled:cursor-pointer enabled:hover:bg-white/[0.04]" style={G.card}>
      <p className="text-[#8b949e] text-[11px] md:text-[12px] font-extrabold uppercase tracking-wide truncate">{label}</p>
      {loading ? <Skeleton className="h-7 w-24 mt-2" /> : <p className="text-white text-[1.4rem] md:text-[1.8rem] font-black tracking-tight leading-tight mt-1 truncate">{value}</p>}
      {hint && <p className="text-[#8b949e] text-[11px] mt-0.5 truncate">{hint}</p>}
    </button>
  );
}

// Horizontal bars, one per row, named on the axis. Colour per row (stages) or the series colour.
export function HBars<T extends { name: string }>({ data, value, format, color, onPick, height }: {
  data: T[]; value: (d: T) => number; format: (n: number) => string; color?: (d: T) => string; onPick?: (d: T) => void; height?: number;
}) {
  const rows = data.map((d) => ({ ...d, __v: value(d) }));
  return (
    <ResponsiveContainer width="100%" height={height ?? Math.max(120, rows.length * 34 + 16)}>
      <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }}>
        <CartesianGrid horizontal={false} stroke={CHART.grid} />
        <XAxis type="number" {...axisProps} tickFormatter={(n) => format(Number(n))} />
        <YAxis type="category" dataKey="name" {...axisProps} width={118} interval={0} />
        <Tooltip {...tooltipProps} formatter={(v) => [format(Number(v)), ""]} separator="" />
        <Bar dataKey="__v" radius={[0, 4, 4, 0]} barSize={16} cursor={onPick ? "pointer" : undefined} onClick={onPick ? (e: any) => onPick((e?.payload ?? e) as T) : undefined}
          label={{ position: "right", fill: CHART.axis, fontSize: 11, formatter: (v: any) => format(Number(v)) }}>
          {rows.map((r, i) => <Cell key={i} fill={color ? color(r) : CHART.series1} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

// A thin progress meter: label, filled share, figure.
export function Meter({ label, pct, detail, color, onClick }: { label: string; pct: number; detail: string; color?: string; onClick?: () => void }) {
  return (
    <button onClick={onClick} disabled={!onClick} className="w-full text-left grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-1.5 enabled:cursor-pointer enabled:hover:bg-white/[0.03] rounded-lg px-1">
      <span className="text-white text-[13px] font-bold truncate">{label}</span>
      <span className="text-[#8b949e] text-[12px] whitespace-nowrap">{detail}</span>
      <span className="col-span-2 h-2 rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,0.08)" }} title={`${Math.round(pct * 100)}%`}>
        <span className="block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, pct)) * 100}%`, background: color ?? CHART.series1 }} />
      </span>
    </button>
  );
}
