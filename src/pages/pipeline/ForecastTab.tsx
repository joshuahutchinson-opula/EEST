import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, Plus, Search } from "lucide-react";
import { API, downloadBlob } from "../../api";
import { G, TEAM } from "../../lib/constants";
import { useCurrency } from "../../lib/contexts";
import { FORECAST_FILTER_KEY } from "../../lib/utils";
import { forecastSummary, MONTHS, weightedForecast } from "../../../server/src/lib/forecastMath";
import type { ForecastField, ForecastRow } from "../../types";
import logoImg from "../../assets/2026-06-14_21.13.34_e-techsystemsja.com_2f51395e09e8-removebg-preview (1).png";

// F30: the "Lead Data" sheet of E-Tech_Sales_Forecast-<year>.xlsx, live. Every row is a sales deal;
// edits here save to the deal (and edits to the deal show here). Admin only (the server enforces it).

const DK2 = "#1F497D";
const BLUE = "#0069B8";
const TEXT = "#0D0D0D";
const STRIPE = "#DCE0E9";
const LINK = "#0096D2";
const SHEET_FONT = "'Franklin Gothic Book', 'Franklin Gothic', 'Libre Franklin', Arial, sans-serif";
const TITLE_FONT = "'Times New Roman', Times, serif";

type Col = { key: ForecastField | "weighted"; header: string; hint: string; width: number; align?: "left" | "right" | "center" };
const COLS: Col[] = [
  { key: "leadName", header: "Lead Name", hint: "Lead Name", width: 20.89, align: "left" },
  { key: "contactName", header: "Contact Name", hint: "Contact Name", width: 20.11 },
  { key: "contactPhone", header: "Contact Phone", hint: "Contact Phone", width: 15.22 },
  { key: "contactEmail", header: "Contact", hint: "Contact", width: 30.11 },
  { key: "leadSource", header: "Lead Source", hint: "Lead Source", width: 19.78 },
  { key: "leadOwner", header: "Lead Owner", hint: "Lead Owner", width: 19.33 },
  { key: "systemType", header: "System Type", hint: "System Type", width: 24 },
  { key: "value", header: "Potential Opportunity", hint: "Potential Opportunity ", width: 20.55, align: "right" },
  { key: "chance", header: "Chance of Sale", hint: "Chance of  Sale", width: 14.66, align: "center" },
  { key: "closeMonth", header: "Forecast Close", hint: "Forecast \nClose", width: 17 },
  { key: "weighted", header: "Weighted Forecast", hint: "Weighted \nForecast", width: 19.66, align: "right" },
];
const px = (w: number) => Math.round(w * 7.6 + 6);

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
  const systemTypes = [...new Set(rows.map((r) => r.systemType).filter(Boolean))].sort();
  // Money cells show with no symbol, as the sheet's #,##0.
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
      const common = { autoFocus: true, value: draft, onBlur: () => save(r, key, draft), className: "w-full bg-white outline-none px-1", style: { color: TEXT, font: "inherit", border: `1px solid ${LINK}` } };
      if (key === "closeMonth") return <select {...common} onChange={(e) => { setDraft(e.target.value); save(r, key, e.target.value); }}><option value="">—</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>;
      if (key === "leadOwner") return <select {...common} onChange={(e) => { setDraft(e.target.value); save(r, key, e.target.value); }}><option value="">—</option>{TEAM.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}{r.leadOwner && !TEAM.some((t) => t.name === r.leadOwner) && <option value={r.leadOwner} disabled>{r.leadOwner}</option>}</select>;
      return <input {...common} inputMode={key === "value" || key === "chance" ? "decimal" : undefined} placeholder={key === "value" ? "USD" : key === "chance" ? "%" : undefined} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }} />;
    }
    if (key === "value") return r.value == null ? "" : num(r.value);
    if (key === "chance") return r.chance == null ? "" : `${Math.round(r.chance * 100)}%`;
    if (key === "closeMonth") return r.closeMonth ? MONTHS[r.closeMonth - 1] : "";
    if (key === "contactEmail" && r.contactEmail.includes("@")) return <a href={`mailto:${r.contactEmail}`} onClick={(e) => e.stopPropagation()} style={{ color: LINK, textDecoration: "underline", fontSize: 14 }}>{r.contactEmail}</a>;
    return r[key];
  };

  const selectStyle = { ...G.input, background: "#0d1117", color: "#e6edf3" };
  return (
    <div className="px-3 md:px-5 py-4 md:py-5">
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} title="Forecast year" className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}>{[...new Set([...years, thisYear - 1, thisYear, thisYear + 1, year])].sort().map((y) => <option key={y} value={y}>{y}</option>)}</select>
        <div className="relative"><Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-[#484f58]" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search leads…" className="h-8 rounded-xl pl-7 pr-3 text-[13px] text-[#e6edf3] focus:outline-none w-44 md:w-56" style={G.input} /></div>
        <select value={owner} onChange={(e) => setOwner(e.target.value)} title="Lead Owner" className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}><option value="">All owners</option>{owners.map((o) => <option key={o} value={o}>{o}</option>)}</select>
        <select value={systemType} onChange={(e) => setSystemType(e.target.value)} title="System Type" className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}><option value="">All system types</option>{systemTypes.map((o) => <option key={o} value={o}>{o}</option>)}</select>
        <select value={month} onChange={(e) => setMonth(e.target.value)} title="Forecast Close" className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}><option value="">All months</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}<option value="none">No close month</option></select>
        <span className="text-[#8b949e] text-[13px]">{visible.length} of {rows.length} leads · amounts in USD</span>
        <div className="flex-1" />
        <button onClick={addLead} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Add lead</button>
        <button onClick={download} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-[#e6edf3] text-[13px] font-bold cursor-pointer" style={G.btn}><Download className="w-3.5 h-3.5" /> Download as Excel</button>
      </div>

      <div className="overflow-auto rounded-lg" style={{ background: "#fff", maxHeight: "calc(100vh - 260px)" }}>
        <div style={{ fontFamily: SHEET_FONT, color: TEXT, minWidth: COLS.reduce((s, c) => s + px(c.width), 0) + 40 }}>
          <img src={logoImg} alt="E-Tech Systems" style={{ height: 57, marginLeft: 38, marginTop: 8 }} />
          <div className="flex items-center justify-between px-6 pt-1 pb-2" style={{ paddingLeft: 38 }}>
            <span style={{ fontFamily: TITLE_FONT, fontSize: 24, fontWeight: 700, color: BLUE }}>E-Tech Systems Limited</span>
            <span style={{ fontFamily: TITLE_FONT, fontSize: 21, fontWeight: 700, color: BLUE }}>CONFIDENTIAL</span>
          </div>
          <table style={{ borderCollapse: "collapse", marginLeft: 38, tableLayout: "fixed" }}>
            <colgroup>{COLS.map((c) => <col key={c.key} style={{ width: px(c.width) }} />)}</colgroup>
            <thead className="sticky top-0 z-10">
              <tr style={{ background: "#fff" }}>
                {COLS.map((c) => (
                  <th key={c.key} title={hints[c.hint] ?? ""} className="text-left align-bottom px-1.5 py-1 cursor-help" style={{ fontSize: 16, fontWeight: 400, color: DK2, borderBottom: `3px solid ${DK2}`, height: 40, whiteSpace: "pre-line", textAlign: c.align === "right" ? "right" : "left" }}>{c.header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={COLS.length} className="py-8 text-center" style={{ color: "#8b949e" }}>Loading…</td></tr>
              ) : visible.length === 0 ? (
                <tr><td colSpan={COLS.length} className="py-8 text-center" style={{ color: "#8b949e" }}>No leads for {year}. Use Add lead, or set a deal's forecast close in the Sales pipeline.</td></tr>
              ) : visible.map((r, i) => (
                <tr key={r.id} style={{ background: i % 2 === 0 ? STRIPE : "#fff", height: 40 }}>
                  {COLS.map((c) => (
                    <td key={c.key} onClick={() => c.key !== "weighted" && !(editing?.id === r.id && editing.key === c.key) && startEdit(r, c.key as ForecastField)}
                      className="px-1.5 py-1 truncate" title={c.key === "weighted" ? "Chance of Sale × Potential Opportunity" : "Click to edit"}
                      style={{ fontSize: 16, textAlign: c.align ?? "left", paddingLeft: c.key === "closeMonth" ? 24 : undefined, cursor: c.key === "weighted" ? "default" : "text" }}>
                      {cell(r, c)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr style={{ height: 40, borderBottom: `3px solid ${DK2}` }}>
                <td className="px-1.5" style={{ fontFamily: TITLE_FONT, fontSize: 21, fontWeight: 700, color: BLUE }}>Total</td>
                <td colSpan={5} />
                <td className="px-1.5 text-right" style={{ fontSize: 16, fontWeight: 700, color: DK2 }}>Total Projected Forecast</td>
                <td className="px-1.5 text-right" style={{ fontSize: 16, fontWeight: 700, color: DK2 }}>{fmt(summary.totalProjected)}</td>
                <td />
                <td className="px-1.5 text-center" style={{ fontSize: 16, fontWeight: 700, color: DK2 }}>Weighted Forecast</td>
                <td className="px-1.5 text-right" style={{ fontSize: 16, fontWeight: 700, color: DK2 }}>{num(summary.weighted)} USD</td>
              </tr>
              {[
                { label: "Conservative", fill: "#FFFF00", value: summary.conservative, hint: "Weighted Forecast × 0.3" },
                { label: "Conservative Proffit", fill: "#A5B6CB", value: summary.conservativeProfit, hint: "Conservative × 0.25" },
                { label: "Total Project Won", fill: "#92D050", value: summary.totalWon, hint: "Weighted Forecast of the leads at 100% Chance of Sale" },
                { label: "Est Profit of Project Won", fill: "#46BCE6", value: summary.wonProfit, hint: "Total Project Won × 0.25" },
              ].map((b) => (
                <tr key={b.label} style={{ height: 40 }}>
                  <td colSpan={8} />
                  <td colSpan={2} title={b.hint} className="px-2 text-right" style={{ background: b.fill, fontSize: 15, fontWeight: 700, color: "#262626", border: "2px solid #000", borderRight: "none" }}>{b.label}</td>
                  <td title={b.hint} className="px-2 text-right" style={{ background: b.fill, fontSize: 16, fontWeight: 700, color: "#262626", border: "2px solid #000" }}>{num(b.value)} USD</td>
                </tr>
              ))}
              <tr style={{ height: 24 }}><td colSpan={COLS.length} /></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
