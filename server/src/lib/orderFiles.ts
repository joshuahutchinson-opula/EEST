import ExcelJS from "exceljs";
import Anthropic from "@anthropic-ai/sdk";
import pool from "../db";
import { CARRIERS } from "./procurementMath";

// Order files (EEST-017): QuickBooks POs, supplier quotes, confirmations, invoices, packing lists and
// shipping papers attached to orders, and read to create or update an order. Admin only (they carry
// prices). QuickBooks CSV/Excel exports are read from their columns (the column choice is remembered
// per layout); PDFs and photos are read by AI when ANTHROPIC_API_KEY is set. Nothing is guessed:
// a value that isn't in the file is left empty for the admin to fill in.

export const ORDER_DOC_TYPES = ["qb_po", "supplier_quote", "order_confirmation", "invoice", "packing_list", "shipping", "other"] as const;
export type OrderDocType = (typeof ORDER_DOC_TYPES)[number];
export const ORDER_DOC_LABELS: Record<OrderDocType, string> = {
  qb_po: "QuickBooks PO", supplier_quote: "Supplier quote", order_confirmation: "Order confirmation", invoice: "Invoice",
  packing_list: "Packing list / delivery note", shipping: "Shipping document", other: "Other",
};
export const isOrderDocType = (v: unknown): v is OrderDocType => typeof v === "string" && (ORDER_DOC_TYPES as readonly string[]).includes(v);

export class OrderFileError extends Error { constructor(message: string, public status = 400) { super(message); } }

// The type a file probably is, from its name and (for CSV/Excel) the start of its contents.
// The file name decides first; the contents only when the name says nothing.
const NAME_RULES: [RegExp, OrderDocType][] = [
  [/packing|delivery[ _-]?note|\bdn\b/, "packing_list"],
  [/airway|waybill|\bawb\b|bill[ _-]?of[ _-]?lading|\bbol\b|tracking|shipment|shipping/, "shipping"],
  [/invoice|\binv\b/, "invoice"],
  [/confirm|acknowledg|sales[ _-]?order|\bso\b/, "order_confirmation"],
  [/quote|quotation|estimate|proposal/, "supplier_quote"],
  [/quickbooks|\bqb\b|purchase[ _-]?order|\bp\.?o\.?\b|\bpo[ _-]?\d/, "qb_po"],
];
// In contents, an order's own words come first: a PO mentions shipping and a packing list mentions the PO.
const CONTENT_RULES: [RegExp, OrderDocType][] = [
  [/packing (list|slip)|delivery note|qty shipped|quantity shipped/, "packing_list"],
  [/airway bill|waybill|bill of lading|tracking (no|number|#)/, "shipping"],
  [/\binvoice\b/, "invoice"],
  [/order confirmation|order acknowledg|sales order/, "order_confirmation"],
  [/\bquot(e|ation)\b|\bestimate\b/, "supplier_quote"],
  [/purchase order|\bvendor\b.*\bnum\b|\bnum\b.*\bvendor\b|p\.?o\.? (no|number|#)/, "qb_po"],
];
export function suggestDocType(filename: string, sample = ""): OrderDocType {
  const name = filename.toLowerCase().replace(/[_]+/g, " ");
  for (const [re, t] of NAME_RULES) if (re.test(name)) return t;
  const s = sample.toLowerCase();
  for (const [re, t] of CONTENT_RULES) if (re.test(s)) return t;
  return "other";
}

export interface ReadLine { partNumber: string | null; description: string | null; quantity: number | null; unitCost: number | null }
export interface ReadOrder {
  supplier: string | null; poNumber: string | null; orderedDate: string | null; expectedArrival: string | null;
  carrier: string | null; trackingNumber: string | null; shippingCost: number | null; otherCosts: number | null; total: number | null;
  lines: ReadLine[];
}
export const emptyRead = (): ReadOrder => ({ supplier: null, poNumber: null, orderedDate: null, expectedArrival: null, carrier: null, trackingNumber: null, shippingCost: null, otherCosts: null, total: null, lines: [] });

// ---- Values ----
const clean = (v: unknown, max = 500): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = clean(v);
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s);
  const n = Number(s.replace(/[()$,\s]|USD|JMD|J\$/gi, ""));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
const pad = (n: number) => String(n).padStart(2, "0");
export function isoDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  const s = clean(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); // QuickBooks: MM/DD/YYYY
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    if (+m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) return `${y}-${pad(+m[1])}-${pad(+m[2])}`;
  }
  return null;
}
// A carrier from the order form's list, or null.
export function carrierOf(v: unknown): string | null {
  const s = clean(v)?.toLowerCase();
  if (!s) return null;
  const hit = CARRIERS.find((c) => c !== "Other" && s.includes(c.toLowerCase()));
  return hit ?? (/fed ?ex/.test(s) ? "FedEx" : "Other");
}

// ---- CSV / Excel (QuickBooks exports) ----
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export const isTabular = (filename: string, mimetype: string) => /\.(csv|xlsx)$/i.test(filename) || /csv|spreadsheetml/.test(mimetype);

export async function readTable(buf: Buffer, filename: string): Promise<unknown[][]> {
  if (/\.csv$/i.test(filename)) return parseCsv(buf.toString("utf8").replace(/^﻿/, ""));
  const book = new ExcelJS.Workbook();
  try { await book.xlsx.load(buf as any); } catch { throw new OrderFileError("That Excel file couldn't be opened. Save it as .xlsx or CSV and try again."); }
  const ws = book.worksheets[0];
  if (!ws) return [];
  const rows: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const out: unknown[] = [];
    r.eachCell({ includeEmpty: true }, (c, col) => {
      const v: any = c.value;
      out[col - 1] = v && typeof v === "object" && !(v instanceof Date) ? (v.result ?? v.text ?? (Array.isArray(v.richText) ? v.richText.map((t: any) => t.text).join("") : "")) : v;
    });
    rows.push(out);
  });
  return rows;
}

export const COLUMN_FIELDS = ["supplier", "poNumber", "orderedDate", "expectedArrival", "partNumber", "description", "quantity", "unitCost", "amount"] as const;
export type ColumnField = (typeof COLUMN_FIELDS)[number];
export type ColumnMap = Partial<Record<ColumnField, number>>;
const HEADER_GUESS: Record<ColumnField, RegExp> = {
  supplier: /^(vendor|supplier|source name|name)$/i,
  poNumber: /^(num|no\.?|p\.?\s?o\.?\s?(no\.?|num(ber)?|#)?|purchase order( no\.?| number)?|ref(erence)? ?(no\.?|number)?)$/i,
  orderedDate: /^(date|order date|po date|txn date)$/i,
  expectedArrival: /^(exp(\.|ected)? ?date|expected( arrival| delivery)?|due date|deliver(y)? ?(by|date)|ship date)$/i,
  partNumber: /^(item|item ?(code|#|no\.?)|part ?(no\.?|number|#)|sku|product\/service|mfr ?part|model)$/i,
  description: /^(memo|description|desc\.?|item description|purchase description|product description|details)$/i,
  quantity: /^(qty|quantity|qty\.? ordered|ordered)$/i,
  unitCost: /^(rate|cost|unit ?(cost|price)|price( each)?)$/i,
  amount: /^(amount|total|line total|ext(\.|ended)? ?(cost|price|amount)?)$/i,
};

// The header row: the first row (of the first 15) with at least two recognised column names.
export function findHeader(rows: unknown[][]): { index: number; headers: string[]; guess: ColumnMap } | null {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const headers = (rows[i] || []).map((c) => clean(c, 80) ?? "");
    const guess: ColumnMap = {};
    headers.forEach((h, col) => {
      for (const f of COLUMN_FIELDS) if (guess[f] === undefined && HEADER_GUESS[f].test(h)) { guess[f] = col; break; }
    });
    if (Object.keys(guess).length >= 2 && (guess.description !== undefined || guess.partNumber !== undefined)) return { index: i, headers, guess };
  }
  return null;
}
export const headerSignature = (headers: string[]) => headers.map((h) => h.toLowerCase()).filter(Boolean).join("|").slice(0, 500);

const SETTINGS_KEY = "procurement.import_columns";
export async function rememberedColumns(signature: string): Promise<ColumnMap | null> {
  const v = (await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [SETTINGS_KEY])).rows[0]?.value;
  return (v && v[signature]) || null;
}
export async function rememberColumns(signature: string, map: ColumnMap, who: string) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, jsonb_build_object($2::text, $3::jsonb), $4, NOW())
     ON CONFLICT (key) DO UPDATE SET value = app_settings.value || jsonb_build_object($2::text, $3::jsonb), updated_by = $4, updated_at = NOW()`,
    [SETTINGS_KEY, signature, JSON.stringify(map), who]
  );
}
export function cleanColumnMap(v: unknown, width: number): ColumnMap | null {
  if (!v || typeof v !== "object") return null;
  const out: ColumnMap = {};
  for (const f of COLUMN_FIELDS) {
    const n = (v as any)[f];
    if (Number.isInteger(n) && n >= 0 && n < width) out[f] = n;
  }
  return out;
}

const SHIPPING_ROW = /^(shipping|freight|delivery|courier|postage|handling|s ?& ?h)\b/i;
const TOTAL_ROW = /^(total|sub ?total|grand total|tax|gct|vat)\b/i;
// Reads the order from the rows below the header with a column map.
export function readRows(rows: unknown[][], headerIndex: number, map: ColumnMap): ReadOrder {
  const out = emptyRead();
  const at = (r: unknown[], f: ColumnField) => (map[f] === undefined ? undefined : r[map[f]!]);
  for (const r of rows.slice(headerIndex + 1)) {
    if (!r || r.every((c) => clean(c) === null)) continue;
    out.supplier ??= clean(at(r, "supplier"));
    out.poNumber ??= clean(at(r, "poNumber"), 100);
    out.orderedDate ??= isoDate(at(r, "orderedDate"));
    out.expectedArrival ??= isoDate(at(r, "expectedArrival"));
    const part = clean(at(r, "partNumber"), 120);
    const desc = clean(at(r, "description"));
    const label = desc || part || "";
    const qty = num(at(r, "quantity"));
    let unit = num(at(r, "unitCost"));
    const amount = num(at(r, "amount"));
    if (!part && !desc) {
      // A total line with only a label in the first column.
      const first = clean(r.find((c) => clean(c) !== null));
      if (first && TOTAL_ROW.test(first) && amount !== null && /^total|grand/i.test(first)) out.total = amount;
      continue;
    }
    if (TOTAL_ROW.test(label)) { if (/^(total|grand total)/i.test(label) && amount !== null) out.total = amount; continue; }
    if (SHIPPING_ROW.test(label) && (qty === null || qty <= 1)) { const v = amount ?? unit; if (v !== null) out.shippingCost = (out.shippingCost ?? 0) + v; continue; }
    if (unit === null && amount !== null && qty) unit = Math.round((amount / qty) * 10000) / 10000;
    out.lines.push({ partNumber: desc && part ? part : desc ? null : part, description: desc || part, quantity: qty !== null && Number.isInteger(qty) && qty > 0 ? qty : null, unitCost: unit !== null && unit >= 0 ? unit : null });
  }
  return out;
}

// ---- PDFs and photos, read by AI ----
export const aiReadingSetUp = () => !!process.env.ANTHROPIC_API_KEY;
const AI_MEDIA = /^(application\/pdf|image\/(png|jpeg|gif|webp))$/;
export const aiReadable = (mimetype: string) => AI_MEDIA.test(mimetype);

const nullable = (type: "string" | "number" | "integer", description: string) => ({ type: [type, "null"], description });
const READ_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["supplier", "poNumber", "orderedDate", "expectedArrival", "carrier", "trackingNumber", "shippingCost", "otherCosts", "total", "lines"],
  properties: {
    supplier: nullable("string", "The supplier / vendor company that sells the goods (not E-Tech, the buyer)"),
    poNumber: nullable("string", "E-Tech's purchase order number as printed (P.O. No., PO #, Customer PO)"),
    orderedDate: nullable("string", "Order or document date, YYYY-MM-DD"),
    expectedArrival: nullable("string", "Expected delivery / ship-by / estimated arrival date, YYYY-MM-DD"),
    carrier: nullable("string", "Shipping carrier name, e.g. FedEx, UPS, DHL, USPS"),
    trackingNumber: nullable("string", "Shipment tracking or airway bill number"),
    shippingCost: nullable("number", "Shipping / freight charge"),
    otherCosts: nullable("number", "Other charges such as handling or fees (not tax)"),
    total: nullable("number", "Document grand total"),
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["partNumber", "description", "quantity", "unitCost"],
        properties: {
          partNumber: nullable("string", "Part number, SKU, item code or model number"),
          description: nullable("string", "Item description"),
          quantity: nullable("integer", "Quantity ordered / shipped / listed"),
          unitCost: nullable("number", "Price per unit"),
        },
      },
    },
  },
} as const;

let client: Anthropic | null = null;
export async function readWithAi(buf: Buffer, mimetype: string, docType: OrderDocType): Promise<ReadOrder> {
  if (!aiReadingSetUp()) throw new OrderFileError("Reading PDFs isn't set up. Enter the details by hand.", 422);
  if (!aiReadable(mimetype)) throw new OrderFileError("This kind of file can't be read. Enter the details by hand.", 422);
  client ??= new Anthropic();
  const data = buf.toString("base64");
  const file: any = mimetype === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
    : { type: "image", source: { type: "base64", media_type: mimetype, data } };
  let res: any;
  try {
    res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: READ_SCHEMA as any } },
      system: "You read purchasing documents for E-Tech Systems, a security systems company in Jamaica that buys equipment from suppliers. Copy values exactly as printed. Never estimate or infer: use null for anything not clearly shown in the document.",
      messages: [{ role: "user", content: [file, { type: "text", text: `This is a ${ORDER_DOC_LABELS[docType].toLowerCase()}. Read the order details and every line item.` }] }],
    } as any);
  } catch (err) {
    console.error("Order file AI read failed:", err instanceof Error ? err.message : err);
    throw new OrderFileError("The file couldn't be read right now. Enter the details by hand, or try again later.", 502);
  }
  if (res.stop_reason === "refusal") throw new OrderFileError("The file couldn't be read. Enter the details by hand.", 422);
  const text = (res.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  let v: any;
  try { v = JSON.parse(text); } catch { throw new OrderFileError("The file couldn't be read. Enter the details by hand.", 422); }
  return {
    supplier: clean(v.supplier), poNumber: clean(v.poNumber, 100), orderedDate: isoDate(v.orderedDate), expectedArrival: isoDate(v.expectedArrival),
    carrier: carrierOf(v.carrier), trackingNumber: clean(v.trackingNumber, 100),
    shippingCost: num(v.shippingCost), otherCosts: num(v.otherCosts), total: num(v.total),
    lines: (Array.isArray(v.lines) ? v.lines : []).map((l: any) => {
      const qty = num(l?.quantity);
      return { partNumber: clean(l?.partNumber, 120), description: clean(l?.description), quantity: qty !== null && Number.isInteger(qty) && qty > 0 ? qty : null, unitCost: num(l?.unitCost) };
    }).filter((l: ReadLine) => l.partNumber || l.description),
  };
}

// ---- Device Library matching: part number (SKU), then make/model ----
export interface LibraryMatch { deviceId: string; label: string }
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
export async function matchLibrary(lines: { partNumber: string | null; description: string | null }[]): Promise<(LibraryMatch | null)[]> {
  const devices = (await pool.query(`SELECT id, sku, model, manufacturer FROM devices`)).rows as { id: string; sku: string | null; model: string; manufacturer: string | null }[];
  const bySku = new Map<string, (typeof devices)[number]>(), byModel = new Map<string, (typeof devices)[number]>();
  for (const d of devices) {
    if (d.sku && norm(d.sku)) bySku.set(norm(d.sku), d);
    if (d.model && norm(d.model)) byModel.set(norm(d.model), d);
  }
  const label = (d: (typeof devices)[number]) => [d.manufacturer, d.model].filter(Boolean).join(" ");
  return lines.map((l) => {
    const p = l.partNumber ? norm(l.partNumber) : "";
    const hit = (p && (bySku.get(p) || byModel.get(p))) || null;
    if (hit) return { deviceId: hit.id, label: label(hit) };
    // Make/model: the longest library model (4+ characters) written in the description, with its make if it has one.
    const text = norm(`${l.partNumber ?? ""} ${l.description ?? ""}`);
    if (!text) return null;
    let best: (typeof devices)[number] | null = null;
    for (const d of devices) {
      const m = norm(d.model || "");
      if (m.length < 4 || !text.includes(m)) continue;
      if (d.manufacturer && norm(d.manufacturer) && !text.includes(norm(d.manufacturer)) && !(l.description || "").toLowerCase().includes((d.model || "").toLowerCase())) continue;
      if (!best || m.length > norm(best.model).length) best = d;
    }
    return best ? { deviceId: best.id, label: label(best) } : null;
  });
}

// An existing order with the same supplier and PO number.
export async function findDuplicate(supplier: string | null, poNumber: string | null, exceptId?: string): Promise<{ id: string; poNumber: string; supplier: string; projectName: string | null } | null> {
  if (!supplier || !poNumber) return null;
  const r = (await pool.query(
    `SELECT po.id, po.po_number, po.supplier, p.name AS project_name FROM purchase_orders po LEFT JOIN projects p ON p.id = po.project_id
     WHERE lower(trim(po.supplier)) = lower(trim($1)) AND lower(trim(po.po_number)) = lower(trim($2)) AND ($3::uuid IS NULL OR po.id <> $3::uuid)
       AND (po.project_id IS NULL OR p.deleted_at IS NULL) ORDER BY po.created_at LIMIT 1`, [supplier, poNumber, exceptId ?? null]
  )).rows[0];
  return r ? { id: r.id, poNumber: r.po_number, supplier: r.supplier, projectName: r.project_name } : null;
}

// Reads any file: CSV/Excel by columns (the remembered or guessed map unless one is given), else AI.
export async function readOrderFile(buf: Buffer, filename: string, mimetype: string, docType: OrderDocType, columns?: unknown): Promise<{ read: ReadOrder; table?: { headers: string[]; columns: ColumnMap; remembered: boolean }; unreadable?: string }> {
  if (isTabular(filename, mimetype)) {
    const rows = await readTable(buf, filename);
    const head = findHeader(rows);
    if (!head) {
      // No recognisable header: offer the first row's cells to map by hand.
      const headers = (rows[0] || []).map((c) => clean(c, 80) ?? "");
      const given = cleanColumnMap(columns, headers.length);
      if (!given || !Object.keys(given).length) return { read: emptyRead(), table: { headers, columns: {}, remembered: false }, unreadable: "Pick which column is which, then read it again." };
      return { read: readRows(rows, 0, given), table: { headers, columns: given, remembered: false } };
    }
    const sig = headerSignature(head.headers);
    const given = cleanColumnMap(columns, head.headers.length);
    const remembered = given ? null : await rememberedColumns(sig);
    const map = given ?? remembered ?? head.guess;
    return { read: readRows(rows, head.index, map), table: { headers: head.headers, columns: map, remembered: !!remembered } };
  }
  try { return { read: await readWithAi(buf, mimetype, docType) }; }
  catch (err) { if (err instanceof OrderFileError) return { read: emptyRead(), unreadable: err.message }; throw err; }
}
// Sample text for suggesting a type from a CSV/Excel file's first rows.
export async function tableSample(buf: Buffer, filename: string, mimetype: string): Promise<string> {
  if (!isTabular(filename, mimetype)) return "";
  try { return (await readTable(buf, filename)).slice(0, 6).map((r) => r.map((c) => clean(c, 60) ?? "").join(" ")).join(" "); } catch { return ""; }
}
