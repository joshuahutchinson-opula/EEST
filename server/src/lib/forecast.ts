import ExcelJS from "exceljs";
import JSZip from "jszip";
import pool from "../db";
import { LOGO_FULL_COLOR } from "./branding";
import { forecastSummary, MONTHS, monthlyForecast, weightedForecast } from "./forecastMath";
import { rateNote, USD_EXPORT, type ExportCurrency } from "./money";

// The sales forecast (F30): the "Lead Data" sheet of E-Tech_Sales_Forecast-2026.xlsx, one row per
// sales deal (not deleted, not lost). Admin only — callers check the role.

export interface ForecastRow {
  id: string;
  name: string;
  stage: string;
  leadName: string; // the deal's client
  clientId: string | null;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  leadSource: string;
  leadOwner: string;
  systemType: string;
  value: number | null; // Potential Opportunity, USD
  chance: number | null; // 0–1
  closeMonth: number | null; // 1–12
  closeYear: number | null;
  isDemo: boolean;
}

export function mapForecastRow(r: any): ForecastRow {
  const contact = Array.isArray(r.contacts) && r.contacts.length ? r.contacts[0] : {};
  return {
    id: r.id,
    name: r.name,
    stage: r.stage,
    leadName: r.client || "",
    clientId: r.client_id || null,
    contactName: contact?.name || "",
    contactPhone: contact?.phone || "",
    contactEmail: contact?.email || "",
    leadSource: r.lead_source || "",
    leadOwner: r.assignee_name || "",
    systemType: r.system_type || "",
    value: r.value == null ? null : Number(r.value),
    chance: r.chance_of_sale == null ? null : Number(r.chance_of_sale),
    closeMonth: r.forecast_close_month ?? null,
    closeYear: r.forecast_close_year ?? null,
    isDemo: r.is_demo === true,
  };
}

export const FORECAST_DEAL_SQL = `COALESCE(p.pipeline_type, 'sales') = 'sales' AND p.deleted_at IS NULL AND p.stage <> 'lose'`;

// Deals closing in the year, plus deals with no close month (or a month but no year).
export async function loadForecast(year: number, demo = ""): Promise<ForecastRow[]> {
  const result = await pool.query(
    `SELECT p.* FROM projects p
     WHERE ${FORECAST_DEAL_SQL}${demo}
       AND (p.forecast_close_month IS NULL OR p.forecast_close_year IS NULL OR p.forecast_close_year = $1)
     ORDER BY p.created_at, p.id`,
    [year]
  );
  return result.rows.map(mapForecastRow);
}

// --- Excel ---------------------------------------------------------------------------------------
// Rebuilt to match the original workbook: same column order, header text, fonts, colours, widths,
// number formats and formulas (A1 references in place of the table's structured references).

const BLUE = "FF0069B8";
const DK2 = "FF1F497D"; // theme dk2
const TEXT = "FF0D0D0D"; // theme dk1, tint 0.05
const TEXT_SUMMARY = "FF262626"; // theme dk1, tint 0.15
const LINK = "FF0096D2"; // theme hyperlink
const STRIPE = "FFDCE0E9"; // TableStyleLight4 row stripe (accent3 52658F, 80% lighter)
const ACCENT3 = "FF52658F";

const LEAD_HEADERS = ["Lead Name", "Contact Name", "Contact Phone", "Contact", "Lead Source", "Lead Owner", "System Type", "Potential Opportunity ", "Chance of  Sale", "Forecast \nClose", "Weighted \nForecast"];
// The sheet's own input messages, shown when a header cell is selected.
export const LEAD_HEADER_HINTS: Record<string, string> = {
  "Lead Name": "Enter Lead Name in this column under this heading",
  "Contact Name": "Enter Lead Contact in this column under this heading",
  "Contact Phone": "Enter Lead Contact in this column under this heading",
  "Contact": "Enter Lead Contact in this column under this heading",
  "Lead Source": "Enter Lead Source in this column under this heading",
  "Lead Owner": "Enter Lead Region in this column under this heading",
  "System Type": "Enter Lead Type in this column under this heading",
  "Potential Opportunity ": "Enter Potential Opportunity in this column under this heading",
  "Chance of  Sale": "Enter percent Chance of Sale in this column under this heading",
  "Forecast \nClose": "Select Forecast Close month in this column under this heading.  Press ALT+DOWN ARROW to open drop-down list, then ENTER to make selection",
  "Weighted \nForecast": "Weighted Forecast based on Potential Opportunity and percent Chance of Sale is automatically calculated in this cell under this heading",
};
const MONTH_HEADERS = ["January Forecast", "February \nForecast", "March \nForecast", "April \nForecast", "May \nForecast", "June \nForecast", "July Forecast", "August \nForecast", "September \nForecast", "October \nForecast", "November \nForecast", "December \nForecast"];

const font = (name: string, size: number, argb: string, extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name, size, color: { argb }, ...extra });
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const medium = { style: "medium" as const, color: { argb: "FF000000" } };
const thickDk2 = { style: "thick" as const, color: { argb: DK2 } };

function colLetter(n: number) {
  let s = "";
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export async function buildForecastXlsx(rows: ForecastRow[], year: number, cur: ExportCurrency = USD_EXPORT): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "E-Tech Systems — Operations Center";
  const jmd = cur.currency === "JMD";
  const rate = jmd ? cur.rate : 1;
  const cy = jmd ? "JMD" : "USD";
  const money0 = "#,##0"; // Potential Opportunity / Weighted Forecast
  const moneyTotal = jmd ? '"J$"#,##0.00' : '"$"#,##0.00'; // the Total Projected Forecast cell
  const moneyTagged = `#,##0\\ [$${cy}]`; // the Weighted total and the summary block
  const moneyMonth = jmd ? '"J$"#,##0' : '"$"#,##0';

  // ---- Lead Data ----------------------------------------------------------------------------
  const ld = book.addWorksheet("Lead Data", {
    views: [{ state: "frozen", ySplit: 4, showGridLines: false, zoomScale: 85 }],
    properties: { tabColor: { argb: DK2 }, defaultRowHeight: 30 },
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.4, bottom: 0.4, header: 0.3, footer: 0.3 }, printTitlesRow: "4:4" },
    headerFooter: { oddFooter: "Page &P of &N" },
  });
  [5, 20.88671875, 20.109375, 15.21875, 30.109375, 19.77734375, 19.33203125, 24, 20.5546875, 14.6640625, 17, 19.6640625, 2.77734375].forEach((w, i) => (ld.getColumn(i + 1).width = w));
  ld.getRow(1).height = 60;
  if (LOGO_FULL_COLOR) {
    const logo = book.addImage({ buffer: LOGO_FULL_COLOR as any, extension: "png" });
    ld.addImage(logo, { tl: { col: 1, row: 0.1 }, ext: { width: 150, height: 57 } });
  }
  ld.getRow(2).height = 8.65;
  const title = ld.getRow(3);
  title.height = 30;
  ld.mergeCells("B3:K3");
  ld.getCell("B3").value = "E-Tech Systems Limited";
  ld.getCell("B3").font = font("Times New Roman", 18, BLUE, { bold: true });
  ld.getCell("B3").alignment = { horizontal: "left", vertical: "middle" };
  ld.getCell("L3").value = "CONFIDENTIAL";
  ld.getCell("L3").font = font("Times New Roman", 16, BLUE, { bold: true });
  ld.getCell("L3").alignment = { horizontal: "right", vertical: "middle" };

  const header = ld.getRow(4);
  header.height = 30;
  LEAD_HEADERS.forEach((h, i) => {
    const c = header.getCell(i + 2);
    c.value = h;
    c.font = font("Times New Roman", 12, "FFFFFFFF", { bold: true });
    c.fill = solid(BLUE);
    c.alignment = { horizontal: "center", vertical: "middle", wrapText: h !== "Forecast \nClose" };
    c.border = { bottom: { style: "thin", color: { argb: ACCENT3 } } };
    c.dataValidation = { type: "any", allowBlank: true, showInputMessage: true, prompt: LEAD_HEADER_HINTS[h] } as any;
  });

  const first = 5;
  rows.forEach((r, idx) => {
    const n = first + idx;
    const row = ld.getRow(n);
    row.height = 30;
    const values: (string | number | null)[] = [r.leadName, r.contactName, r.contactPhone, r.contactEmail, r.leadSource, r.leadOwner, r.systemType, r.value == null ? null : r.value * rate, r.chance, r.closeMonth ? MONTHS[r.closeMonth - 1] : null];
    values.forEach((v, i) => { if (v !== null && v !== "") row.getCell(i + 2).value = v; });
    const w = weightedForecast(r);
    row.getCell(12).value = { formula: `IFERROR(IF(J${n}<>"",J${n}*I${n},""),"")`, result: w === null ? "" : w * rate } as any;
    for (let c = 2; c <= 12; c++) {
      const cell = row.getCell(c);
      cell.font = font("Franklin Gothic Book", 12, TEXT);
      cell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
      if (idx % 2 === 0) cell.fill = solid(STRIPE);
    }
    if (r.contactEmail.includes("@")) {
      row.getCell(5).value = { text: r.contactEmail, hyperlink: `mailto:${r.contactEmail}` };
      row.getCell(5).font = font("Franklin Gothic Book", 11, LINK, { underline: true });
    }
    row.getCell(9).numFmt = money0; row.getCell(9).alignment = { horizontal: "right", vertical: "middle" };
    row.getCell(10).numFmt = "0%"; row.getCell(10).alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(11).alignment = { horizontal: "left", vertical: "middle", indent: 3 };
    row.getCell(12).numFmt = money0; row.getCell(12).alignment = { horizontal: "right", vertical: "middle" };
  });
  const last = first + rows.length - 1;
  const totalsN = Math.max(last + 1, first);
  if (rows.length) {
    ld.autoFilter = { from: { row: 4, column: 2 }, to: { row: last, column: 12 } };
    (ld as any).dataValidations.add(`K${first}:K${last}`, {
      type: "list", allowBlank: true, showInputMessage: true, showErrorMessage: true, errorStyle: "warning",
      error: "Select a month from the list. Select CANCEL, then press ALT+DOWN ARROW to open drop-down list and ENTER to make selection",
      formulae: [`"${MONTHS.join(",")}"`],
    });
  }
  const summary = forecastSummary(rows);
  const range = (col: string) => (rows.length ? `${col}${first}:${col}${last}` : null);
  const tot = ld.getRow(totalsN);
  tot.height = 30;
  for (let c = 2; c <= 12; c++) tot.getCell(c).border = { bottom: thickDk2 };
  tot.getCell(2).value = "Total";
  tot.getCell(2).font = font("Times New Roman", 16, BLUE, { bold: true });
  tot.getCell(2).alignment = { horizontal: "left", vertical: "middle", wrapText: true };
  tot.getCell(8).value = "Total Projected Forecast";
  tot.getCell(8).font = font("Franklin Gothic Book", 12, DK2, { bold: true });
  tot.getCell(8).alignment = { horizontal: "right", vertical: "middle", wrapText: true };
  tot.getCell(9).value = { formula: range("I") ? `SUBTOTAL(109,${range("I")})` : "0", result: summary.totalProjected * rate } as any;
  tot.getCell(9).numFmt = moneyTotal;
  tot.getCell(9).font = font("Franklin Gothic Medium", 12, DK2, { bold: true });
  tot.getCell(9).alignment = { horizontal: "right", vertical: "middle" };
  tot.getCell(11).value = "Weighted Forecast";
  tot.getCell(11).font = font("Franklin Gothic Book", 12, DK2, { bold: true });
  tot.getCell(11).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  tot.getCell(12).value = { formula: range("L") ? `SUBTOTAL(109,${range("L")})` : "0", result: summary.weighted * rate } as any;
  tot.getCell(12).numFmt = moneyTagged;
  tot.getCell(12).font = font("Franklin Gothic Medium", 12, DK2, { bold: true });
  tot.getCell(12).alignment = { horizontal: "right", vertical: "middle" };

  // The yellow summary block (labels exactly as the sheet has them).
  const blocks: { label: string; fill: string; labelSize: number; formula: string; result: number; valueBorder: Partial<ExcelJS.Borders> }[] = [
    { label: "Conservative ", fill: "FFFFFF00", labelSize: 11, formula: `L${totalsN}*0.3`, result: summary.conservative, valueBorder: { left: medium, right: medium, top: medium } },
    { label: "Conservative Proffit ", fill: "FFA5B6CB", labelSize: 11, formula: `L${totalsN + 1}*0.25`, result: summary.conservativeProfit, valueBorder: { left: medium, right: medium, top: medium, bottom: medium } },
    { label: "Total Project Won", fill: "FF92D050", labelSize: 12, formula: rows.length ? `SUMIF(J${first}:J${totalsN},1,L${first}:L${totalsN})` : "0", result: summary.totalWon, valueBorder: { left: medium, right: medium, top: medium, bottom: medium } },
    { label: "Est Profit of Project Won", fill: "FF46BCE6", labelSize: 12, formula: `L${totalsN + 3}*0.25`, result: summary.wonProfit, valueBorder: { left: medium, right: medium, top: medium, bottom: medium } },
  ];
  blocks.forEach((b, i) => {
    const n = totalsN + 1 + i;
    ld.getRow(n).height = 30;
    ld.mergeCells(`J${n}:K${n}`);
    const label = ld.getCell(`J${n}`);
    label.value = b.label;
    label.font = font("Franklin Gothic Book", b.labelSize, TEXT_SUMMARY, { bold: true });
    label.fill = solid(b.fill);
    label.alignment = { horizontal: "right", vertical: "middle", wrapText: true };
    label.border = { left: medium, top: medium, bottom: medium };
    ld.getCell(`K${n}`).fill = solid(b.fill);
    ld.getCell(`K${n}`).border = { top: medium, bottom: medium };
    const v = ld.getCell(`L${n}`);
    v.value = { formula: b.formula, result: b.result * rate } as any;
    v.numFmt = moneyTagged;
    v.font = font("Franklin Gothic Book", 12, TEXT_SUMMARY, { bold: true });
    v.fill = solid(b.fill);
    v.alignment = { horizontal: "right", vertical: "middle", wrapText: true };
    v.border = b.valueBorder;
  });
  const note = rateNote(cur);
  if (note) {
    const n = totalsN + 6;
    ld.getCell(`B${n}`).value = note;
    ld.getCell(`B${n}`).font = font("Franklin Gothic Book", 10, "FF666666", { italic: true });
  }

  // ---- Forecasted Sales ---------------------------------------------------------------------
  const fs = book.addWorksheet("Forecasted Sales", {
    views: [{ showGridLines: false }],
    properties: { defaultRowHeight: 30 },
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "6:6" },
  });
  [5, 19.88671875, 9.5546875, 11.33203125, 11.77734375, 11.88671875, 11.77734375, 10.6640625, 12.33203125, 10.33203125, 14.77734375, 11.77734375, 14.88671875, 13.6640625, 3.33203125].forEach((w, i) => (fs.getColumn(i + 1).width = w));
  fs.getRow(3).height = 30;
  fs.mergeCells("B3:C3");
  fs.getCell("B3").value = "Forecasted Sales";
  fs.getCell("B3").font = font("Times New Roman", 18, "FFFFFFFF", { bold: true });
  fs.getCell("B3").fill = solid(BLUE);
  fs.getCell("B3").alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  fs.getCell("B3").border = { bottom: thickDk2 };
  fs.mergeCells("B5:L5");
  fs.getCell("B5").value = { formula: "'Lead Data'!B3", result: "E-Tech Systems Limited" } as any;
  fs.getCell("B5").font = font("Times New Roman", 18, BLUE, { bold: true });
  fs.getCell("B5").alignment = { horizontal: "center", vertical: "middle" };
  fs.mergeCells("M5:N5");
  fs.getCell("M5").value = "CONFIDENTIAL";
  fs.getCell("M5").font = font("Times New Roman", 18, BLUE, { bold: true });
  fs.getCell("M5").alignment = { horizontal: "right", vertical: "middle" };
  const fh = fs.getRow(6);
  fh.height = 30;
  ["Lead Name", ...MONTH_HEADERS].forEach((h, i) => {
    const c = fh.getCell(i + 2);
    c.value = h;
    c.font = font("Times New Roman", 12, "FFFFFFFF", { bold: true });
    c.fill = solid(BLUE);
    c.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
  });
  const fFirst = 7;
  rows.forEach((r, idx) => {
    const n = fFirst + idx;
    const src = first + idx;
    const row = fs.getRow(n);
    row.height = 30;
    row.getCell(2).value = { formula: `IF('Lead Data'!B${src}<>"",'Lead Data'!B${src},"")`, result: r.leadName } as any;
    row.getCell(2).font = font("Times New Roman", 12, TEXT, { bold: true });
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    const w = weightedForecast(r);
    MONTHS.forEach((m, i) => {
      const c = row.getCell(i + 3);
      const result = r.closeMonth ? (r.closeMonth === i + 1 ? (w === null ? "" : w * rate) : 0) : "";
      c.value = { formula: `IFERROR(IF('Lead Data'!$K${src}<>"",IF('Lead Data'!$K${src}="${m}",'Lead Data'!$L${src},0),""),"")`, result } as any;
      c.numFmt = moneyMonth;
      c.font = font("Times New Roman", 12, TEXT);
      c.alignment = { horizontal: "right", vertical: "middle" };
    });
    if (idx % 2 === 0) for (let c = 2; c <= 14; c++) row.getCell(c).fill = solid(STRIPE);
  });
  const fLast = fFirst + rows.length - 1;
  const totRowN = Math.max(fLast + 1, fFirst);
  const cumRowN = totRowN + 1;
  const { monthly, cumulative } = monthlyForecast(rows);
  const ftot = fs.getRow(totRowN);
  ftot.height = 30;
  ftot.getCell(2).value = "Total";
  ftot.getCell(2).font = font("Times New Roman", 14, BLUE);
  const fcum = fs.getRow(cumRowN);
  fcum.height = 30;
  fcum.getCell(2).value = "Cumulative Total";
  fcum.getCell(2).font = font("Times New Roman", 14, BLUE, { bold: true });
  fcum.getCell(2).border = { right: { style: "thin", color: { argb: DK2 } }, top: { style: "thin", color: { argb: DK2 } }, bottom: medium };
  MONTHS.forEach((_, i) => {
    const col = colLetter(i + 3);
    const t = ftot.getCell(i + 3);
    t.value = { formula: rows.length ? `SUBTOTAL(109,${col}${fFirst}:${col}${fLast})` : "0", result: monthly[i] * rate } as any;
    t.numFmt = moneyMonth;
    t.font = font("Times New Roman", 12, BLUE);
    t.alignment = { horizontal: "right", vertical: "middle" };
    const c = fcum.getCell(i + 3);
    c.value = { formula: i === 0 ? `${col}${totRowN}` : `${colLetter(i + 2)}${cumRowN}+${col}${totRowN}`, result: cumulative[i] * rate } as any;
    c.numFmt = moneyMonth;
    c.font = font("Times New Roman", 12, BLUE, { bold: true });
    c.alignment = { horizontal: "right", vertical: "middle" };
    c.border = { top: { style: "thin", color: { argb: DK2 } }, bottom: medium };
  });
  if (note) fs.getCell(`B${cumRowN + 2}`).value = note;

  // ---- Monthly Weighted Forecast ------------------------------------------------------------
  const mw = book.addWorksheet("Monthly Weighted Forecast", { views: [{ showGridLines: false, zoomScale: 85 }] });
  mw.getColumn(1).width = 5;
  mw.getColumn(2).width = 40.33203125;
  mw.getColumn(3).width = 2.77734375;
  mw.getRow(3).height = 30;
  mw.getCell("B3").value = "Monthly Weighted Forecast";
  mw.getCell("B3").font = font("Times New Roman", 18, "FFFFFFFF", { bold: true });
  mw.getCell("B3").fill = solid(BLUE);
  mw.getCell("B3").alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  mw.getCell("B3").border = { bottom: thickDk2 };
  if (note) mw.getCell("B36").value = note;

  const raw = Buffer.from(await book.xlsx.writeBuffer());
  return addForecastChart(raw, "Monthly Weighted Forecast", { totRow: totRowN, cumRow: cumRowN, monthly: monthly.map((v) => v * rate), cumulative: cumulative.map((v) => v * rate), numFmt: moneyMonth });
}

// exceljs can't write charts, so the "Forecast Revenue" line chart (Monthly and Cumulative, Month on
// the x axis) is added to the finished file: a chart part, a drawing that anchors it, and the links.
async function addForecastChart(xlsx: Buffer, sheetName: string, d: { totRow: number; cumRow: number; monthly: number[]; cumulative: number[]; numFmt: string }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(xlsx);
  const wbXml = await zip.file("xl/workbook.xml")!.async("string");
  const wbRels = await zip.file("xl/_rels/workbook.xml.rels")!.async("string");
  const rid = new RegExp(`<sheet [^>]*name="${sheetName}"[^>]*r:id="([^"]+)"`).exec(wbXml)?.[1];
  const target = rid ? new RegExp(`<Relationship [^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(wbRels)?.[1] ?? new RegExp(`<Relationship [^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(wbRels)?.[1] : null;
  if (!target) return xlsx;
  const sheetPath = `xl/${target.replace(/^\/?xl\//, "")}`;
  const sheetFile = sheetPath.split("/").pop()!;
  const sheetRelsPath = `xl/worksheets/_rels/${sheetFile}.rels`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const ref = (row: number) => `'Forecasted Sales'!$C$${row}:$N$${row}`;
  const pts = (vals: number[]) => vals.map((v, i) => `<c:pt idx="${i}"><c:v>${Math.round(v * 100) / 100}</c:v></c:pt>`).join("");
  const cats = `<c:cat><c:strLit><c:ptCount val="12"/>${MONTHS.map((m, i) => `<c:pt idx="${i}"><c:v>${m}</c:v></c:pt>`).join("")}</c:strLit></c:cat>`;
  const series = (idx: number, name: string, row: number, vals: number[], color: string) =>
    `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/><c:tx><c:v>${name}</c:v></c:tx><c:spPr><a:ln w="38100" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>${cats}<c:val><c:numRef><c:f>${esc(ref(row))}</c:f><c:numCache><c:formatCode>${esc(d.numFmt)}</c:formatCode><c:ptCount val="12"/>${pts(vals)}</c:numCache></c:numRef></c:val><c:smooth val="0"/></c:ser>`;
  const axisText = (size: number, typeface?: string) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}">${typeface ? `<a:latin typeface="${typeface}"/>` : ""}<a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
  const title = (text: string, size: number, rot?: number, typeface?: string) => `<c:title><c:tx><c:rich><a:bodyPr${rot !== undefined ? ` rot="${rot}" vert="horz"` : ""}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" cap="all"/></a:pPr><a:r><a:rPr lang="en-US" sz="${size}" cap="all">${typeface ? `<a:latin typeface="${typeface}"/><a:cs typeface="${typeface}"/>` : ""}<a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const chartXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series(0, "Monthly", d.totRow, d.monthly, "333A56")}${series(1, "Cumulative", d.cumRow, d.cumulative, "558ED5")}<c:marker val="1"/><c:axId val="116616584"/><c:axId val="116616968"/></c:lineChart><c:catAx><c:axId val="116616584"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${title("Month", 1100)}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr>${axisText(1100)}<c:crossAx val="116616968"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx><c:axId val="116616968"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="F2F2F2"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>${title("Forecast Revenue", 1800, -5400000, "Times New Roman")}<c:numFmt formatCode="${esc(d.numFmt)}" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${axisText(1100)}<c:crossAx val="116616584"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr></c:plotArea><c:legend><c:legendPos val="r"/><c:overlay val="0"/>${axisText(1100)}</c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr></c:chartSpace>`;
  const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>14</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>33</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Forecast Revenue"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;
  zip.file("xl/charts/chart1.xml", chartXml);
  zip.file("xl/drawings/drawingForecast.xml", drawingXml);
  zip.file("xl/drawings/_rels/drawingForecast.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>`);
  const existingRels = zip.file(sheetRelsPath) ? await zip.file(sheetRelsPath)!.async("string") : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  zip.file(sheetRelsPath, existingRels.replace("</Relationships>", `<Relationship Id="rIdForecastChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawingForecast.xml"/></Relationships>`));
  let sheetXml = await zip.file(sheetPath)!.async("string");
  if (!/xmlns:r=/.test(sheetXml.slice(0, 600))) sheetXml = sheetXml.replace("<worksheet ", `<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" `);
  // <drawing> goes after the page setup elements and before any table parts / extLst.
  const before = sheetXml.search(/<(legacyDrawing|tableParts|extLst)[ >]/);
  const drawingTag = `<drawing r:id="rIdForecastChart"/>`;
  sheetXml = before >= 0 ? sheetXml.slice(0, before) + drawingTag + sheetXml.slice(before) : sheetXml.replace("</worksheet>", `${drawingTag}</worksheet>`);
  zip.file(sheetPath, sheetXml);
  let types = await zip.file("[Content_Types].xml")!.async("string");
  types = types.replace("</Types>", `<Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/xl/drawings/drawingForecast.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`);
  zip.file("[Content_Types].xml", types);
  // Only file entries in the package (no folder entries).
  const out = new JSZip();
  for (const [name, entry] of Object.entries(zip.files)) if (!entry.dir) out.file(name, await entry.async("nodebuffer"), { createFolders: false });
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
