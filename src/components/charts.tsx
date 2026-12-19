import type { ReactNode } from "react";
import { clsx } from "clsx";
import { G, TEAM } from "../lib/constants";
import { makeFmt } from "../lib/utils";
import { Skeleton } from "./Skeleton";
import { solidFill, themed } from "../lib/contrast";

// The dashboards' design system (F36): a 12-column bento grid of fixed-height widgets, KPI tiles
// with a delta and a sparkline, and one chart theme. Widgets never scroll inside; lists show a
// fixed number of rows and a View all in the header.

export const CHART = {
  series1: "#338ced",
  series2: "#e76624",
  won: "#10b981",
  lost: "#f43f5e",
  axis: "var(--color-muted)",
  grid: "rgba(var(--ink),0.05)",
  text: "var(--color-fg)",
  font: 11,
};
export const ANIMATION_MS = 300;

export const tooltipProps = {
  cursor: { fill: "rgba(var(--ink),0.04)" },
  contentStyle: { background: "var(--color-surface)", border: "1px solid rgba(var(--ink),0.12)", borderRadius: 10, fontSize: 12, color: CHART.text, padding: "6px 10px" },
  labelStyle: { color: CHART.text, fontWeight: 700 },
  itemStyle: { color: CHART.text, padding: 0 },
  wrapperStyle: { zIndex: 30, outline: "none" },
};
export const axisProps = { stroke: CHART.axis, tick: { fill: CHART.axis, fontSize: CHART.font }, tickLine: false, axisLine: false };

// ---- Money -------------------------------------------------------------------------------------
// Compact on the dashboard ($1.2M, $350K) with the full figure in a tooltip. Blank stays blank.
const compact = makeFmt(0);
export const usd = (n: number | null | undefined) => compact(n, true);
export const usdFull = (n: number | null | undefined) => compact(n);
export const pct = (n: number | null | undefined) => (n == null ? "" : `${Math.round(n * 100)}%`);

// ---- Grid --------------------------------------------------------------------------------------
export type Span = 3 | 4 | 5 | 6 | 7 | 8 | 12 | "half";
// md has 6 columns: wide widgets take the row, narrow ones half of it. "half" is half a row at md
// and xl alike.
const SPAN: Record<Span, string> = {
  3: "md:col-span-3 xl:col-span-3", 4: "md:col-span-3 xl:col-span-4", 5: "md:col-span-6 xl:col-span-5",
  6: "md:col-span-6 xl:col-span-6", half: "md:col-span-3 xl:col-span-6", 7: "md:col-span-6 xl:col-span-7", 8: "md:col-span-6 xl:col-span-8", 12: "md:col-span-6 xl:col-span-12",
};
export const HEIGHT = { small: "h-[220px]", medium: "h-[280px]", auto: "" } as const;

export function BentoGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 md:grid-cols-6 xl:grid-cols-12 gap-3">{children}</div>;
}
export function KpiStrip({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">{children}</div>;
}

// A widget: title (opens its list) and one key figure in a 20px header, then the body.
export function Widget({ span, size, title, onTitle, figure, figureTitle, legend, viewAll, loading, empty, emptyText, className, children, action }: {
  span: Span; size: keyof typeof HEIGHT; title: string; onTitle?: () => void; figure?: ReactNode; figureTitle?: string; legend?: ReactNode; action?: ReactNode;
  viewAll?: { count: number; onClick: () => void; open?: boolean }; loading?: boolean; empty?: boolean; emptyText?: string; className?: string; children?: ReactNode;
}) {
  return (
    <section className={clsx("rounded-xl p-[14px] min-w-0 flex flex-col overflow-hidden", SPAN[span], HEIGHT[size], className)} style={G.card}>
      <header className="h-5 flex items-center gap-2 min-w-0 flex-shrink-0">
        {onTitle
          ? <button onClick={onTitle} className="text-muted text-label font-extrabold uppercase tracking-wide truncate hover:text-ink cursor-pointer text-left">{title}</button>
          : <h3 className="text-muted text-label font-extrabold uppercase tracking-wide truncate">{title}</h3>}
        {legend && !loading && <div className="hidden sm:flex items-center gap-2.5 min-w-0 overflow-hidden">{legend}</div>}
        <span className="flex-1" />
        {viewAll && !loading && viewAll.count > 0 && (
          <button onClick={viewAll.onClick} className="text-c-link text-meta font-bold hover:underline cursor-pointer whitespace-nowrap">{viewAll.open ? "Show fewer" : `View all (${viewAll.count})`}</button>
        )}
        {figure != null && figure !== "" && !loading && <span className="text-ink text-body font-bold tabular-nums whitespace-nowrap" title={figureTitle}>{figure}</span>}
        {action && !loading && action}
      </header>
      <div className="flex-1 min-h-0 mt-2 relative">
        {loading ? <Skeleton className="absolute inset-0 rounded-lg" />
          : empty ? <div className="absolute inset-0 flex items-center justify-center text-muted text-body">{emptyText ?? "Nothing yet"}</div>
          : children}
      </div>
    </section>
  );
}

export function LegendDot({ color, label, line }: { color: string; label: string; line?: boolean }) {
  return (
    <span className="flex items-center gap-1 text-meta text-muted whitespace-nowrap">
      <span className={line ? "w-3 h-[2px] rounded-full" : "w-2 h-2 rounded-sm"} style={{ background: color }} />{label}
    </span>
  );
}

// ---- KPI tile ----------------------------------------------------------------------------------

export function Sparkline({ points, color = CHART.series1 }: { points: (number | null)[]; color?: string }) {
  const vals = points.map((p) => (p == null ? null : Number(p)));
  const known = vals.filter((v): v is number => v != null);
  if (known.length < 2) return <span className="w-10 md:w-[72px] flex-shrink-0" />;
  const min = Math.min(...known), max = Math.max(...known), span = max - min || 1;
  const W = 72, H = 28, step = W / (vals.length - 1);
  let d = "";
  vals.forEach((v, i) => { if (v == null) return; const x = i * step, y = H - 2 - ((v - min) / span) * (H - 4); d += `${d && vals[i - 1] != null ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`; });
  const last = vals[vals.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-10 md:w-[72px] h-7 flex-shrink-0 overflow-visible" aria-hidden>
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {last != null && <circle cx={W} cy={H - 2 - ((last - min) / span) * (H - 4)} r={2} fill={color} />}
    </svg>
  );
}

export function KpiTile({ label, value, valueTitle, sub, kpi, deltaFormat, lowerIsBetter, period = "month", muted, onClick, loading }: {
  label: string; value: string; valueTitle?: string; sub?: string;
  kpi?: { value: number | null; prev: number | null; spark: (number | null)[] };
  deltaFormat?: (n: number) => string; lowerIsBetter?: boolean; period?: "month" | "week"; muted?: boolean; onClick?: () => void; loading?: boolean;
}) {
  const delta = kpi && kpi.value != null && kpi.prev != null ? Number(kpi.value) - Number(kpi.prev) : null;
  const flat = delta != null && Math.abs(delta) < 1e-9;
  const good = delta != null && !flat && (delta > 0) !== !!lowerIsBetter;
  return (
    <button onClick={onClick} disabled={!onClick || loading}
      className="h-[92px] rounded-xl p-[14px] text-left min-w-0 flex flex-col justify-between enabled:cursor-pointer enabled:hover:bg-ink/[0.04]" style={G.card}>
      <span className="flex items-center gap-1.5 min-w-0 w-full">
        <span className="text-muted text-label font-extrabold uppercase tracking-wide truncate flex-1 min-w-0">{label}</span>
        {!loading && delta != null && (
          <span title={`vs last ${period}`} className={clsx("text-meta font-bold tabular-nums whitespace-nowrap px-1.5 rounded-full", flat ? "text-muted bg-ink/[0.06]" : good ? "text-emerald-300 bg-emerald-500/15" : "text-rose-300 bg-rose-500/15")}>
            {flat ? "±0" : `${delta > 0 ? "▲" : "▼"} ${deltaFormat ? deltaFormat(Math.abs(delta)) : Math.abs(delta).toLocaleString()}`}
          </span>
        )}
      </span>
      {loading ? <Skeleton className="h-7 w-full rounded-lg" /> : (
        <span className="flex items-end justify-between gap-2 min-w-0 w-full">
          <span title={valueTitle} className={clsx("text-[24px] leading-none font-black tabular-nums tracking-tight truncate", muted ? "text-muted" : "text-ink")}>{value || "—"}</span>
          {kpi && <Sparkline points={kpi.spark} color={muted ? "var(--color-faint)" : undefined} />}
        </span>
      )}
      <span className="text-muted text-meta truncate w-full h-[16px] leading-[16px]">{!loading && sub}</span>
    </button>
  );
}

// ---- Small pieces --------------------------------------------------------------------------------

export function ChancePill({ chance }: { chance: number | null }) {
  if (chance == null) return <span className="w-10 flex-shrink-0" />;
  const c = chance >= 0.75 ? "#10b981" : chance >= 0.4 ? "#f59e0b" : "#8b949e";
  // The text follows the theme (same colours on Dark); the tint keeps the literal colour.
  const text = c === "#10b981" ? "var(--color-c-emerald-500)" : c === "#f59e0b" ? "var(--color-c-amber-500)" : "var(--color-muted)";
  return <span className="w-10 text-center flex-shrink-0 text-meta font-bold tabular-nums rounded-full py-px" style={{ color: themed(text), background: `color-mix(in srgb, ${c} 13.3%, transparent)` }}>{Math.round(chance * 100)}%</span>;
}

export function Avatar({ name, initials, color, highlight }: { name: string; initials?: string; color?: string; highlight?: boolean }) {
  const m = TEAM.find((t) => t.name === name);
  const ini = initials || m?.initials || (name ? name.slice(0, 2).toUpperCase() : "–");
  const col = color || m?.color || "var(--color-faint)";
  return (
    <span title={name || "Unassigned"} className={clsx("w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-extrabold flex-shrink-0", name ? "text-on-solid" : "text-ink", highlight && "ring-2 ring-c-link")}
      style={{ background: name ? solidFill(col) : "var(--color-line)" }}>{ini}</span>
  );
}

// A row in a widget list: one line, 28–34px, the whole row clickable.
export function ListRow({ onClick, highlight, className, children }: { onClick?: () => void; highlight?: boolean; className?: string; children: ReactNode }) {
  return (
    <li>
      <button onClick={onClick} disabled={!onClick} className={clsx("w-full text-left flex items-center gap-2 px-1.5 rounded-md min-w-0 enabled:cursor-pointer enabled:hover:bg-ink/[0.04]", highlight && "bg-c-link/[0.08] shadow-[inset_2px_0_0_#58a6ff]", className)}>{children}</button>
    </li>
  );
}
