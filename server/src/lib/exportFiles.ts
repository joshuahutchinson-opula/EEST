import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { fitInto, LOGO_FULL_COLOR, pngSize } from "./branding";
import { excelMoneyFormat, fmtMoney } from "./money";

// File builders for the Exports (F29): one styled Excel layout and one PDF layout, so every export
// looks the same. Amounts are passed in USD and converted here (F32).

const NAVY = "FF1F3864";
const BLUE = "FF2E5597";
const STRIPE = "FFF3F6FB";
const GREY = "FF6B7280";

export type ColumnType = "text" | "number" | "money" | "date" | "datetime" | "percent";
export interface XlsxColumn { header: string; key: string; width?: number; type?: ColumnType }
export interface XlsxSheet { name: string; columns: XlsxColumn[]; rows: Record<string, unknown>[]; note?: string }

const toDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};

// The generated-at line: "Generated 7 Dec 2026, 3:15 PM" in Jamaica time.
export const generatedLine = () =>
  `Generated ${new Date().toLocaleString("en-GB", { timeZone: "America/Jamaica", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })}`;

// A workbook with one sheet per entry: logo, title, subtitle lines, then a frozen, filterable header.
// clientLogo (INT-7): the client's logo (light-theme choice) beside E-Tech's, on files that name one client.
export async function buildXlsx(opts: { title: string; subtitle?: string[]; sheets: XlsxSheet[]; clientLogo?: Buffer | null }): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "E-Tech Systems — Operations Center";
  book.created = new Date();
  const logo = LOGO_FULL_COLOR ? book.addImage({ buffer: LOGO_FULL_COLOR as any, extension: "png" }) : null;
  const clientSize = opts.clientLogo ? pngSize(opts.clientLogo) : null;
  const clientLogo = opts.clientLogo && clientSize ? book.addImage({ buffer: opts.clientLogo as any, extension: "png" }) : null;
  const subtitle = [...(opts.subtitle ?? []), generatedLine()];

  for (const sheet of opts.sheets) {
    const headerRow = 3 + subtitle.length + (sheet.note ? 1 : 0);
    const ws = book.addWorksheet(sheet.name.slice(0, 31), {
      views: [{ state: "frozen", ySplit: headerRow, showGridLines: false }],
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${headerRow}:${headerRow}` },
      headerFooter: { oddFooter: "Page &P of &N" },
    });
    const n = Math.max(sheet.columns.length, 2);
    sheet.columns.forEach((c, i) => (ws.getColumn(i + 1).width = c.width ?? Math.max(12, Math.min(40, c.header.length + 6))));
    ws.getRow(1).height = 48;
    if (logo !== null) ws.addImage(logo, { tl: { col: 0.1, row: 0.15 }, ext: { width: 120, height: 46 } });
    // At the top right, clear of the title.
    if (clientLogo !== null && clientSize) ws.addImage(clientLogo, { tl: { col: Math.max(n - 1, 3), row: 0.15 }, ext: fitInto(clientSize, 140, 46) });
    const titleCell = ws.getCell(1, Math.min(3, n));
    titleCell.value = opts.title;
    titleCell.font = { name: "Calibri", size: 16, bold: true, color: { argb: NAVY } };
    titleCell.alignment = { vertical: "middle" };
    let r = 2;
    for (const line of subtitle) { const c = ws.getCell(r++, 1); c.value = line; c.font = { size: 10, color: { argb: GREY } }; }
    if (sheet.note) { const c = ws.getCell(r++, 1); c.value = sheet.note; c.font = { size: 10, italic: true, color: { argb: GREY } }; }
    r++;
    const header = ws.getRow(headerRow);
    header.height = 22;
    sheet.columns.forEach((c, i) => {
      const cell = header.getCell(i + 1);
      cell.value = c.header;
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLUE } };
      cell.alignment = { vertical: "middle", horizontal: c.type && c.type !== "text" ? "right" : "left" };
    });
    sheet.rows.forEach((row, idx) => {
      const xr = ws.getRow(headerRow + 1 + idx);
      sheet.columns.forEach((c, i) => {
        const cell = xr.getCell(i + 1);
        const v = row[c.key];
        if (v === null || v === undefined || v === "") return;
        switch (c.type) {
          case "money": cell.value = Number(v); cell.numFmt = excelMoneyFormat(); break;
          case "number": cell.value = Number(v); cell.numFmt = "#,##0"; break;
          case "percent": cell.value = Number(v); cell.numFmt = "0%"; break;
          case "date": { const d = toDate(v); if (d) { cell.value = d; cell.numFmt = "d mmm yyyy"; } break; }
          case "datetime": { const d = toDate(v); if (d) { cell.value = d; cell.numFmt = "d mmm yyyy h:mm AM/PM"; } break; }
          default: cell.value = String(v);
        }
      });
      if (idx % 2 === 1) sheet.columns.forEach((_, i) => (xr.getCell(i + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: STRIPE } }));
    });
    if (sheet.rows.length === 0) ws.getCell(headerRow + 1, 1).value = "Nothing to show.";
    if (sheet.columns.length) ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow + Math.max(sheet.rows.length, 1), column: sheet.columns.length } };
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

// ---- PDF ---------------------------------------------------------------------------------------

export interface PdfTable { columns: { header: string; width: number; align?: "left" | "right" | "center" }[]; rows: string[][] }
export type PdfBlock =
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string; muted?: boolean }
  | { kind: "table"; table: PdfTable; empty?: string }
  | { kind: "bars"; rows: { label: string; pct: number; detail: string }[]; empty?: string }
  | { kind: "images"; images: Buffer[]; captions?: string[] };

const PDF_NAVY = "#1F3864";
const PDF_BLUE = "#2E5597";
const PDF_MUTED = "#6B7280";

export function pdfMoney(usd: number | null | undefined) {
  return fmtMoney(usd);
}

// An A4 report: logo and title on the first page, the blocks, and "Page n of m" footers.
export async function buildPdf(opts: { title: string; subtitle?: string[]; blocks: PdfBlock[]; clientLogo?: Buffer | null }): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: opts.title, Author: "E-Tech Systems" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 20;
  const ensure = (h: number) => { if (doc.y + h > bottom()) doc.addPage(); };

  if (LOGO_FULL_COLOR) doc.image(LOGO_FULL_COLOR, left, 36, { height: 40 });
  if (opts.clientLogo) { try { doc.image(opts.clientLogo, left + width - 160, 36, { fit: [160, 40], align: "right", valign: "center" }); } catch { /* not a usable image: left out */ } }
  doc.font("Helvetica-Bold").fontSize(18).fillColor(PDF_NAVY).text(opts.title, left, 90, { width });
  const sub = [...(opts.subtitle ?? []), generatedLine()];
  doc.font("Helvetica").fontSize(9).fillColor(PDF_MUTED);
  for (const s of sub) doc.text(s, { width });
  doc.moveDown(0.8);

  const drawRow = (cells: string[], cols: PdfTable["columns"], header: boolean, stripe: boolean) => {
    doc.font(header ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
    const scale = width / cols.reduce((s, c) => s + c.width, 0);
    const heights = cells.map((t, i) => doc.heightOfString(t || "", { width: cols[i].width * scale - 8 }));
    const h = Math.max(...heights, 10) + 8;
    ensure(h);
    const y = doc.y;
    if (header) doc.rect(left, y, width, h).fill(PDF_BLUE);
    else if (stripe) doc.rect(left, y, width, h).fill("#F3F6FB");
    let x = left;
    cells.forEach((t, i) => {
      const w = cols[i].width * scale;
      doc.fillColor(header ? "#FFFFFF" : "#111827").text(t || "", x + 4, y + 4, { width: w - 8, align: cols[i].align ?? "left" });
      x += w;
    });
    doc.x = left;
    doc.y = y + h;
  };

  for (const b of opts.blocks) {
    if (b.kind === "heading") {
      ensure(40);
      doc.moveDown(0.6).font("Helvetica-Bold").fontSize(12).fillColor(PDF_NAVY).text(b.text, left, doc.y, { width });
      doc.moveTo(left, doc.y + 2).lineTo(left + width, doc.y + 2).strokeColor("#D1D5DB").lineWidth(0.5).stroke();
      doc.moveDown(0.5);
    } else if (b.kind === "text") {
      doc.font("Helvetica").fontSize(9.5).fillColor(b.muted ? PDF_MUTED : "#111827").text(b.text, left, doc.y, { width });
      doc.moveDown(0.3);
    } else if (b.kind === "table") {
      if (b.table.rows.length === 0) { doc.font("Helvetica").fontSize(9.5).fillColor(PDF_MUTED).text(b.empty ?? "None.", left, doc.y, { width }); doc.moveDown(0.3); continue; }
      drawRow(b.table.columns.map((c) => c.header), b.table.columns, true, false);
      b.table.rows.forEach((row, i) => {
        if (doc.y + 24 > bottom()) { doc.addPage(); drawRow(b.table.columns.map((c) => c.header), b.table.columns, true, false); }
        drawRow(row, b.table.columns, false, i % 2 === 1);
      });
      doc.moveDown(0.4);
    } else if (b.kind === "bars") {
      if (b.rows.length === 0) { doc.font("Helvetica").fontSize(9.5).fillColor(PDF_MUTED).text(b.empty ?? "None.", left, doc.y, { width }); continue; }
      for (const r of b.rows) {
        ensure(26);
        const y = doc.y;
        doc.font("Helvetica-Bold").fontSize(9).fillColor("#111827").text(r.label, left, y, { width: width * 0.35 });
        const barX = left + width * 0.37, barW = width * 0.38;
        doc.rect(barX, y + 1, barW, 9).fill("#E5E7EB");
        doc.rect(barX, y + 1, Math.max(0, Math.min(1, r.pct)) * barW, 9).fill(PDF_BLUE);
        doc.font("Helvetica").fontSize(8.5).fillColor(PDF_MUTED).text(r.detail, left + width * 0.77, y, { width: width * 0.23, align: "right" });
        doc.x = left;
        doc.y = y + 18;
      }
      doc.moveDown(0.3);
    } else if (b.kind === "images") {
      const per = 3, gap = 8, w = (width - gap * (per - 1)) / per, h = w * 0.75;
      for (let i = 0; i < b.images.length; i += per) {
        ensure(h + 18);
        const y = doc.y;
        b.images.slice(i, i + per).forEach((img, j) => {
          const x = left + j * (w + gap);
          try { doc.image(img, x, y, { fit: [w, h], align: "center", valign: "center" }); } catch { doc.rect(x, y, w, h).fill("#E5E7EB"); }
          const cap = b.captions?.[i + j];
          if (cap) doc.font("Helvetica").fontSize(7.5).fillColor(PDF_MUTED).text(cap, x, y + h + 2, { width: w, align: "center" });
        });
        doc.x = left;
        doc.y = y + h + 16;
      }
    }
  }

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Writing inside the bottom margin would otherwise start a new page.
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - margin + 10;
    doc.font("Helvetica").fontSize(8).fillColor(PDF_MUTED);
    doc.text("E-Tech Systems Limited · Operations Center", left, y, { width: width / 2, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, left + width / 2, y, { width: width / 2, align: "right", lineBreak: false });
    doc.page.margins.bottom = margin;
  }
  doc.end();
  return done;
}
