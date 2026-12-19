import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, Plus, Search } from "lucide-react";
import { clsx } from "clsx";
import { API, downloadBlob } from "../../api";
import { G, TEAM } from "../../lib/constants";
import { useCurrency } from "../../lib/contexts";
import { FORECAST_FILTER_KEY } from "../../lib/utils";
import { forecastSummary, MONTHS, weightedForecast } from "../../../server/src/lib/forecastMath";
import type { ForecastField, ForecastRow } from "../../types";

// F30, F34: the "Lead Data" sheet of E-Tech_Sales_Forecast-<year>.xlsx, live and in the app's own
// style: the sheet's columns, formats and formulas, the app's table. Every row is a sales deal;
// edits here save to the deal (and edits to the deal show here). Admin only (the server enforces
// it). Download as Excel still builds the original workbook.

// Lead Name and Contact truncate (full text in the tooltip); names and types wrap; figures don't.
type Col = { key: ForecastField | "weighted"; header: string; hint: string; align?: "right" | "center"; truncate?: string; wrap?: boolean };
const COLS: Col[] = [
  { key: "leadName", header: "Lead Name", hint: "Lead Name", truncate: "max-w-[10rem]" },
  { key: "contactName", header: "Contact Name", hint: "Contact Name", wrap: true },
  { key: "contactPhone", header: "Contact Phone", hint: "Contact Phone" },
  { key: "contactEmail", header: "Contact", hint: "Contact", truncate: "max-w-[10rem]" },
  { key: "leadSource", header: "Lead Source", hint: "Lead Source", wrap: true },
  { key: "leadOwner", header: "Lead Owner", hint: "Lead Owner", wrap: true },
  { key: "systemType", header: "System Type", hint: "System Type", wrap: true },
  { key: "value", header: "Potential Opportunity", hint: "Potential Opportunity ", align: "right" },
  { key: "chance", header: "Chance of Sale", hint: "Chance of  Sale", align: "center" },
  { key: "closeMonth", header: "Forecast Close", hint: "Forecast \nClose" },
  { key: "weighted", header: "Weighted Forecast", hint: "Weighted \nForecast", align: "right" },
];
const SUMMARY: { label: string; key: "conservative" | "conservativeProfit" | "totalWon" | "wonProfit"; hint: string }[] = [
  { label: "Conservative", key: "conservative", hint: "Weighted Forecast × 0.3" },
  { label: "Conservative Profit", key: "conservativeProfit", hint: "Conservative × 0.25" },
  { label: "Total Project Won", key: "totalWon", hint: "Weighted Forecast of won deals: those at the Win stage, and those at 100% Chance of Sale" },
  { label: "Est Profit of Project Won", key: "wonProfit", hint: "Total Project Won × 0.25" },
];

export function ForecastTab() {
  const { fmt } = useCurrency();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(() => Number(localStorage.getItem("forecast_year")) || thisYear);
  const [years, setYears] = useState<number[]>([thisYear]);
  const [rows, setRows] = useState<ForecastRow[]>([]);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("");
  // The dashboard's system-type bar (F33) opens this tab filtered to one system type.
  const [systemType, setSystemType] = useState(() => { try { return JSON.parse(localStorage.getItem(FORECAST_FILTER_KEY) || "null")?.systemType ?? ""; } catch { return ""; } });
  useEffect(() => { localStorage.removeItem(FORECAST_FILTER_KEY); }, []);
  const [month, setMonth] = useState("");
  const [editing, setEditing] = useState<{ id: string; key: ForecastField } | null>(null);
  const [draft, setDraft] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try { const d = await API.forecast.get(year); setRows(d.rows); setYears(d.years); setHints(d.hints); }
    catch { toast.error("Failed to load the forecast"); setRows([]); }
    finally { setLoading(false); }
  }, [year]);
  useEffect(() => { localStorage.setItem("forecast_year", String(year)); load(); }, [year, load]);

  // The sheet's AutoFilter: the totals row sums only what is shown (SUBTOTAL 109).
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) =>
      (!q || [r.leadName, r.contactName, r.contactEmail, r.leadSource, r.systemType].some((v) => v.toLowerCase().includes(q))) &&
      (!owner || r.leadOwner === owner) &&
      (!systemType || r.systemType === systemType) &&
      (!month || (month === "none" ? r.closeMonth == null : r.closeMonth === Number(month))));
  }, [rows, search, owner, systemType, month]);
  const summary = forecastSummary(visible, rows);
  const owners = [...new Set([...TEAM.map((t) => t.name), ...rows.map((r) => r.leadOwner)].filter(Boolean))].sort();
  const systemTypes = [...new Set([...rows.map((r) => r.systemType), systemType].filter(Boolean))].sort();
  // Money cells are whole numbers with no symbol, as the sheet's #,##0.
  const num = (usd: number) => Math.round(usd).toLocaleString("en-US");

  const startEdit = (r: ForecastRow, key: ForecastField) => {
    setEditing({ id: r.id, key });
    if (key === "value") setDraft(r.value == null ? "" : String(r.value));
    else if (key === "chance") setDraft(r.chance == null ? "" : String(Math.round(r.chance * 100)));
    else if (key === "closeMonth") setDraft(r.closeMonth == null ? "" : String(r.closeMonth));
    else setDraft(String(r[key] ?? ""));
  };
  const save = async (r: ForecastRow, key: ForecastField, raw: string) => {
    setEditing(null);
    const text = raw.trim();
    let value: string | number | null = text;
    if (key === "value") value = text === "" ? null : Number(text.replace(/[$,\s]/g, ""));
    if (key === "chance") value = text === "" ? null : Number(text.replace("%", "")) / 100;
    if (key === "closeMonth") value = text === "" ? null : Number(text);
    if ((key === "value" || key === "chance") && value !== null && !Number.isFinite(value as number)) { toast.error("Enter a number"); return; }
    const before = key === "value" ? r.value : key === "chance" ? r.chance : key === "closeMonth" ? r.closeMonth : r[key];
    if ((before ?? "") === (value ?? "")) return;
    try {
      const updated = await API.forecast.update(r.id, key, value, year);
      setRows((prev) => prev.map((x) => (x.id === r.id ? updated : x)));
    } catch { toast.error("Failed to save"); }
  };
  const addLead = async () => {
    const leadName = window.prompt("Lead name (the client)");
    if (!leadName?.trim()) return;
    try { const row = await API.forecast.add(leadName.trim()); setRows((prev) => [...prev, row]); toast.success("Lead added to the Sales pipeline"); }
    catch { toast.error("Failed to add the lead"); }
  };
  const download = async () => {
    try { const { blob, filename } = await API.forecast.exportXlsx(year); downloadBlob(blob, filename); }
    catch { toast.error("Failed to build the Excel file"); }
  };

  const cell = (r: ForecastRow, c: Col) => {
    if (c.key === "weighted") { const w = weightedForecast(r); return w == null ? "" : num(w); }
    const key = c.key;
    if (editing && editing.id === r.id && editing.key === key) {
      const common = { autoFocus: true, value: draft, onBlur: () => save(r, key, draft), className: "w-full min-w-[6rem] h-7 rounded-md px-1.5 text-body text-ink outline-none border border-blue-500", style: { background: "var(--color-canvas)", colorScheme: "var(--scheme)" } };
      if (key === "closeMonth") return <select {...common} onChange={(e) => { setDraft(e.target.value); save(r, key, e.target.value); }}><option value="">—</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>;
      if (key === "leadOwner") return <select {...common} onChange={(e) => { setDraft(e.target.value); save(r, key, e.target.value); }}><option value="">—</option>{TEAM.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}{r.leadOwner && !TEAM.some((t) => t.name === r.leadOwner) && <option value={r.leadOwner} disabled>{r.leadOwner}</option>}</select>;
      return <input {...common} inputMode={key === "value" || key === "chance" ? "decimal" : undefined} placeholder={key === "value" ? "USD" : key === "chance" ? "%" : undefined} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }} />;
    }
    if (key === "value") return r.value == null ? "" : num(r.value);
    if (key === "chance") return r.chance == null ? "" : `${Math.round(r.chance * 100)}%`;
    if (key === "closeMonth") return r.closeMonth ? MONTHS[r.closeMonth - 1] : "";
    if (key === "contactEmail" && r.contactEmail.includes("@")) return <a href={`mailto:${r.contactEmail}`} onClick={(e) => e.stopPropagation()} className="text-c-link hover:underline">{r.contactEmail}</a>;
    return r[key];
  };
  // EEST-023: a deal at Win is at 100%; its chance can't be edited here.
  const locked = (r: ForecastRow, c: Col) => c.key === "weighted" || (c.key === "chance" && r.stage === "win");
  const tooltip = (r: ForecastRow, c: Col) => (c.key === "chance" && r.stage === "win" ? "Won deal" : c.key === "weighted" ? "Chance of Sale × Potential Opportunity" : c.truncate ? String(r[c.key as ForecastField] ?? "") || "Click to edit" : "Click to edit");

  const selectCls = "h-8 rounded-xl px-2 text-body cursor-pointer";
  const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" };
  const th = "px-2 py-2.5 align-bottom text-label leading-tight font-extrabold uppercase tracking-wide text-muted cursor-help sticky top-14 z-10";
  const align = (c: Col) => (c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left");
  // EEST-024: column lines, stronger row lines, striping and a tint on the money columns, for the dark theme.
  const LINE = "rgba(var(--ink),0.12)";
  const money = (c: Col) => c.key === "value" || c.key === "weighted";
  const colLine = (i: number) => (i > 0 ? { borderLeft: `1px solid ${LINE}` } : {});
  const MONEY_TINT = "rgba(59,130,246,0.07)";
  return (
    <div className="px-3 md:px-5 py-4 md:py-5 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} title="Forecast year" className={selectCls} style={selectStyle}>{[...new Set([...years, thisYear - 1, thisYear, thisYear + 1, year])].sort().map((y) => <option key={y} value={y}>{y}</option>)}</select>
        <div className="relative"><Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search leads…" className="h-8 rounded-xl pl-7 pr-3 text-body text-fg focus:outline-none w-44 md:w-56" style={G.input} /></div>
        <select value={owner} onChange={(e) => setOwner(e.target.value)} title="Lead Owner" className={selectCls} style={selectStyle}><option value="">All owners</option>{owners.map((o) => <option key={o} value={o}>{o}</option>)}</select>
        <select value={systemType} onChange={(e) => setSystemType(e.target.value)} title="System Type" className={selectCls} style={selectStyle}><option value="">All system types</option>{systemTypes.map((o) => <option key={o} value={o}>{o}</option>)}</select>
        <select value={month} onChange={(e) => setMonth(e.target.value)} title="Forecast Close" className={selectCls} style={selectStyle}><option value="">All months</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}<option value="none">No close month</option></select>
        <span className="text-muted text-body">{visible.length} of {rows.length} leads · USD</span>
        <span className="h-6 px-2 rounded-full text-label font-extrabold uppercase tracking-wide text-muted flex items-center" style={G.subtle}>Confidential</span>
        <div className="flex-1" />
        <button onClick={addLead} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3.5 h-3.5" /> Add lead</button>
        <button onClick={download} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-fg text-body font-bold cursor-pointer" style={G.btn}><Download className="w-3.5 h-3.5" /> Download as Excel</button>
      </div>

      {/* Below lg the table scrolls sideways inside its card; from lg up it fits the page and the header sticks. */}
      <div className="rounded-2xl overflow-x-auto xl:overflow-x-visible" style={G.card}>
        <table className="w-full min-w-[1100px] xl:min-w-0 text-body">
          <thead>
            <tr>
              {COLS.map((c, i) => (
                <th key={c.key} title={hints[c.hint] ?? ""} className={clsx(th, align(c), i === 0 && "lg:rounded-tl-2xl", i === COLS.length - 1 && "lg:rounded-tr-2xl")} style={{ background: money(c) ? "var(--color-th-money)" : "var(--color-th)", color: "var(--color-fg-2)", boxShadow: `inset 0 -2px 0 rgba(var(--ink),0.22)${i > 0 ? `, inset 1px 0 0 ${LINE}` : ""}` }}>{c.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={COLS.length} className="py-8 text-center text-muted">Loading…</td></tr>
            ) : visible.length === 0 ? (
              <tr><td colSpan={COLS.length} className="py-8 text-center text-muted">No leads for {year}. Use Add lead, or set a deal's forecast close in the Sales pipeline.</td></tr>
            ) : visible.map((r, ri) => (
              <tr key={r.id} className={clsx("border-t border-ink/[0.1] hover:bg-ink/[0.07]", ri % 2 === 1 && "bg-ink/[0.025]")}>
                {COLS.map((c, i) => (
                  <td key={c.key} onClick={() => !locked(r, c) && !(editing?.id === r.id && editing.key === c.key) && startEdit(r, c.key as ForecastField)}
                    title={tooltip(r, c)}
                    className={clsx("px-2 py-2", c.wrap ? "min-w-[6rem]" : "whitespace-nowrap", align(c), c.truncate && `${c.truncate} truncate`, c.key === "leadName" ? "text-ink font-bold" : "text-fg", locked(r, c) ? "cursor-default" : "cursor-text")}
                    style={{ ...colLine(i), ...(money(c) ? { background: MONEY_TINT } : {}) }}>
                    {cell(r, c)}
                  </td>
                ))}
              </tr>
            ))}
            {!loading && (
              <tr className="border-t-2 border-ink/[0.12] font-extrabold text-ink">
                <td className="px-2 py-2.5">Total</td>
                <td colSpan={6} className="px-2 py-2.5 text-right" style={colLine(1)}>Total Projected Forecast</td>
                <td className="px-2 py-2.5 text-right whitespace-nowrap" style={{ ...colLine(7), background: MONEY_TINT }}>{fmt(summary.totalProjected)}</td>
                <td colSpan={2} className="px-2 py-2.5 text-right" style={colLine(8)}>Weighted Forecast</td>
                <td className="px-2 py-2.5 text-right whitespace-nowrap" style={{ ...colLine(10), background: MONEY_TINT }}>{num(summary.weighted)} USD</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        {SUMMARY.map((b) => (
          <div key={b.key} title={b.hint} className="rounded-2xl p-3 md:p-4 min-w-0" style={{ ...G.card, borderLeft: "3px solid #f59e0b" }}>
            <p className="text-amber-300 text-label md:text-label font-extrabold uppercase tracking-wide truncate">{b.label}</p>
            <p className="text-ink text-[1.2rem] md:text-[1.5rem] font-black tracking-tight leading-tight mt-1 truncate">{num(summary[b.key])} <span className="text-muted text-meta font-bold">USD</span></p>
          </div>
        ))}
      </div>
    </div>
  );
}
