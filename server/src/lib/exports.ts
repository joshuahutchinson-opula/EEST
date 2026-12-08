import type { Request } from "express";
import pool from "../db";
import { isTech, techMayAccessProject } from "./roles";
import { demoClause } from "./demo";
import { ExportCurrency, exportCurrency } from "./money";
import { buildPdf, buildXlsx, PdfBlock, XlsxSheet } from "./exportFiles";
import { PO_STAGE_LABELS, PoStage, isLate } from "./procurementMath";
import { readStoredFile } from "./storage";

// The Exports (F29). Each export applies the same role rules as its screen, in its own queries:
// technicians get Projects-pipeline work only, and no money, sales or client contacts; the sales
// pipeline summary is admin only. Amounts follow the USD | JMD switch (F32).

export const SALES_STAGE_LABELS: Record<string, string> = {
  lead: "Lead", opportunity: "Opportunity", "assessment-scheduled": "Assessment", "assessment-completed": "Assessed",
  proposal: "Proposal", negotiation: "Negotiating", win: "Won", lose: "Lost", design: "Design",
};
export const PROJECT_STAGE_LABELS: Record<string, string> = {
  support: "Support", planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning", complete: "Complete",
};
const STATUS_LABELS: Record<string, string> = { pending: "Pending", "in-progress": "In progress", complete: "Complete", failed: "Failed", todo: "To do", review: "Review", pass: "Pass", fail: "Fail" };
const label = (map: Record<string, string>, v: unknown) => map[String(v)] ?? (v ? String(v) : "");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
const isoDay = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : "");
const fmtDay = (v: unknown) => (v ? new Date(v as string).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const safeFile = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 100);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export class ExportError extends Error { constructor(readonly status: number, message: string) { super(message); } }

interface Ctx { req: Request; tech: boolean; cur: ExportCurrency; projectId?: string; from?: string; to?: string; demo: (col: string) => string }
export interface ExportResult { buffer: Buffer; filename: string; contentType: string; projectId?: string }
export interface ExportDef {
  key: string; label: string; description: string; format: "xlsx" | "pdf"; scope: "project" | "company";
  range?: boolean; adminOnly?: boolean; build: (ctx: Ctx) => Promise<Omit<ExportResult, "contentType">>;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// A project the person may export from: live, and in the Projects pipeline for technicians.
async function projectFor(ctx: Ctx) {
  if (!ctx.projectId) throw new ExportError(400, "Pick a project");
  const p = (await pool.query(
    `SELECT p.id, p.name, p.client, p.location, p.stage, p.project_stage, p.pipeline_type, p.due_date, p.assignee_name, p.summary
     FROM projects p WHERE p.id::text = $1 AND p.deleted_at IS NULL${ctx.demo("p.is_demo")}`, [ctx.projectId]
  )).rows[0];
  if (!p) throw new ExportError(404, "Project not found");
  if (ctx.tech && !(await techMayAccessProject(p.id))) throw new ExportError(403, "Forbidden for this role");
  return p;
}

// A technician only sees Projects-pipeline projects.
const pipelineScope = (ctx: Ctx, alias = "p") => (ctx.tech ? ` AND ${alias}.pipeline_type = 'project'` : "");

// ---- Per project ------------------------------------------------------------------------------

async function zoneProgress(projectId: string) {
  return (await pool.query(
    `SELECT z.name, COUNT(d.id)::int AS total,
       COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
       COUNT(d.id) FILTER (WHERE cc.status = 'pass')::int AS commissioned
     FROM install_zones z
     LEFT JOIN install_devices d ON d.zone_id = z.id
     LEFT JOIN LATERAL (SELECT status FROM commissioning_checklists c WHERE c.device_id = d.id::text ORDER BY c.updated_at DESC LIMIT 1) cc ON TRUE
     WHERE z.project_id = $1 GROUP BY z.id, z.name, z.sort_order ORDER BY z.sort_order, z.name`, [projectId]
  )).rows as { name: string; total: number; installed: number; commissioned: number }[];
}

const projectStatus: ExportDef = {
  key: "project-status", label: "Project status report", description: "Stage, progress by zone, open tasks, procurement and recent photos.", format: "pdf", scope: "project",
  async build(ctx) {
    const p = await projectFor(ctx);
    const zones = await zoneProgress(p.id);
    const tasks = (await pool.query(
      `SELECT title, assignee, status, priority, due_date FROM tasks WHERE project_id = $1 AND status <> 'complete' ORDER BY due_date NULLS LAST, created_at`, [p.id]
    )).rows;
    const orders = (await pool.query(
      `SELECT po.po_number, po.supplier, po.stage, po.expected_arrival, po.ordered_date,
         COALESCE((SELECT string_agg(i.quantity || ' × ' || i.description, ', ' ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '') AS items
       FROM purchase_orders po WHERE po.project_id = $1 ORDER BY po.created_at`, [p.id]
    )).rows;
    const photos = (await pool.query(
      `SELECT file_url, filename, created_at FROM documents WHERE project_id = $1 AND kind = 'photo' AND lower(file_url) ~ '\\.(jpe?g|png)$' ORDER BY created_at DESC LIMIT 6`, [p.id]
    )).rows;
    const images: Buffer[] = [], captions: string[] = [];
    for (const ph of photos) { const b = await readStoredFile(ph.file_url); if (b) { images.push(b); captions.push(`${ph.filename} · ${fmtDay(ph.created_at)}`); } }
    const total = zones.reduce((s, z) => s + z.total, 0);
    const done = zones.reduce((s, z) => s + z.installed + z.commissioned, 0);
    const now = today();
    const blocks: PdfBlock[] = [
      { kind: "heading", text: "Overview" },
      { kind: "text", text: `Stage: ${label(PROJECT_STAGE_LABELS, p.project_stage) || label(SALES_STAGE_LABELS, p.stage)}${p.due_date ? ` · Due ${fmtDay(p.due_date)}` : ""}${p.assignee_name ? ` · Project lead ${p.assignee_name}` : ""}` },
      { kind: "text", text: total ? `${Math.round((done / (2 * total)) * 100)}% complete across ${total} device${total === 1 ? "" : "s"} (installed and commissioned).` : "No devices on this project yet.", muted: !total },
      ...(p.summary ? [{ kind: "text" as const, text: p.summary, muted: true }] : []),
      { kind: "heading", text: "Progress by zone" },
      { kind: "bars", rows: zones.filter((z) => z.total > 0).map((z) => ({ label: z.name, pct: (z.installed + z.commissioned) / (2 * z.total), detail: `${z.installed}/${z.total} installed · ${z.commissioned} commissioned` })), empty: "No zones yet." },
      { kind: "heading", text: `Open tasks (${tasks.length})` },
      { kind: "table", empty: "No open tasks.", table: {
        columns: [{ header: "Task", width: 46 }, { header: "Assignee", width: 16 }, { header: "Status", width: 13 }, { header: "Priority", width: 11 }, { header: "Due", width: 14 }],
        rows: tasks.map((t) => [t.title, t.assignee || "", label(STATUS_LABELS, t.status), t.priority || "", `${fmtDay(t.due_date)}${t.due_date && isoDay(t.due_date) < now ? " (overdue)" : ""}`]),
      } },
      { kind: "heading", text: "Procurement" },
      { kind: "table", empty: "No orders.", table: {
        columns: [{ header: "Order", width: 14 }, { header: "Items", width: 42 }, { header: "Stage", width: 18 }, { header: "Expected", width: 16 }],
        rows: orders.map((o) => [o.po_number || "—", o.items, `${label(PO_STAGE_LABELS, o.stage)}${isLate({ stage: o.stage as PoStage, expectedArrival: isoDay(o.expected_arrival) || null }, now) ? " · LATE" : ""}`, fmtDay(o.expected_arrival)]),
      } },
      { kind: "heading", text: "Recent photos" },
      ...(images.length ? [{ kind: "images" as const, images, captions }] : [{ kind: "text" as const, text: "No photos yet.", muted: true }]),
    ];
    return { buffer: await buildPdf({ title: `${p.name} — Status report`, subtitle: [p.client, p.location].filter(Boolean), blocks }), filename: `${safeFile(p.name)} - Status report.pdf`, projectId: p.id };
  },
};

async function deviceRows(projectId: string) {
  return (await pool.query(
    `SELECT z.name AS zone, d.name, d.type, d.location, d.status, d.serial_number, d.mac_address, d.ip_address, d.assignee, d.completed_at, d.notes,
       cc.status AS commissioned, cc.updated_at AS commissioned_at, cc.notes AS commissioning_notes
     FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
     LEFT JOIN LATERAL (SELECT status, updated_at, notes FROM commissioning_checklists c WHERE c.device_id = d.id::text ORDER BY c.updated_at DESC LIMIT 1) cc ON TRUE
     WHERE z.project_id = $1 ORDER BY z.sort_order, z.name, d.name`, [projectId]
  )).rows;
}

const deviceList: ExportDef = {
  key: "devices", label: "Device and install list", description: "Zone, device, status, serial, installed by and date, commissioned.", format: "xlsx", scope: "project",
  async build(ctx) {
    const p = await projectFor(ctx);
    const rows = (await deviceRows(p.id)).map((d) => ({
      zone: d.zone, name: d.name, type: d.type, location: d.location, status: label(STATUS_LABELS, d.status), serial: d.serial_number, mac: d.mac_address, ip: d.ip_address,
      installedBy: d.completed_at ? d.assignee : "", installedAt: d.completed_at, commissioned: d.commissioned ? label(STATUS_LABELS, d.commissioned) : "", commissionedAt: d.commissioned === "pass" ? d.commissioned_at : null,
    }));
    const buffer = await buildXlsx({ title: `${p.name} — Devices`, subtitle: [p.client], cur: ctx.cur, sheets: [{ name: "Devices", rows, columns: [
      { header: "Zone", key: "zone", width: 20 }, { header: "Device", key: "name", width: 26 }, { header: "Type", key: "type", width: 16 }, { header: "Location", key: "location", width: 22 },
      { header: "Status", key: "status", width: 13 }, { header: "Serial", key: "serial", width: 18 }, { header: "MAC", key: "mac", width: 18 }, { header: "IP", key: "ip", width: 15 },
      { header: "Installed by", key: "installedBy", width: 15 }, { header: "Installed", key: "installedAt", type: "date", width: 13 },
      { header: "Commissioned", key: "commissioned", width: 14 }, { header: "Commissioned on", key: "commissionedAt", type: "date", width: 16 },
    ] }] });
    return { buffer, filename: `${safeFile(p.name)} - Devices.xlsx`, projectId: p.id };
  },
};

async function commissioningData(ctx: Ctx) {
  const p = await projectFor(ctx);
  const rows = (await pool.query(
    `SELECT device_name, location, status, notes, updated_at FROM commissioning_checklists WHERE project_id = $1 ORDER BY device_name`, [p.id]
  )).rows;
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return { p, rows, summary: `${rows.length} devices: ${count("pass")} passed, ${count("fail")} failed, ${count("pending")} pending` };
}

const commissioningXlsx: ExportDef = {
  key: "commissioning-xlsx", label: "Commissioning results (Excel)", description: "Each device's commissioning result and notes.", format: "xlsx", scope: "project",
  async build(ctx) {
    const { p, rows, summary } = await commissioningData(ctx);
    const buffer = await buildXlsx({ title: `${p.name} — Commissioning`, subtitle: [p.client, summary], sheets: [{ name: "Commissioning", rows: rows.map((r) => ({ ...r, status: label(STATUS_LABELS, r.status) })), columns: [
      { header: "Device", key: "device_name", width: 28 }, { header: "Location", key: "location", width: 24 }, { header: "Result", key: "status", width: 11 },
      { header: "Notes", key: "notes", width: 50 }, { header: "Updated", key: "updated_at", type: "datetime", width: 20 },
    ] }] });
    return { buffer, filename: `${safeFile(p.name)} - Commissioning.xlsx`, projectId: p.id };
  },
};

const commissioningPdf: ExportDef = {
  key: "commissioning-pdf", label: "Commissioning results (PDF)", description: "Each device's commissioning result and notes.", format: "pdf", scope: "project",
  async build(ctx) {
    const { p, rows, summary } = await commissioningData(ctx);
    const buffer = await buildPdf({ title: `${p.name} — Commissioning results`, subtitle: [p.client, summary], blocks: [
      { kind: "table", empty: "No commissioning checks yet.", table: {
        columns: [{ header: "Device", width: 26 }, { header: "Location", width: 20 }, { header: "Result", width: 10, align: "center" }, { header: "Notes", width: 32 }, { header: "Updated", width: 14 }],
        rows: rows.map((r) => [r.device_name, r.location || "", label(STATUS_LABELS, r.status).toUpperCase(), r.notes || "", fmtDay(r.updated_at)]),
      } },
    ] });
    return { buffer, filename: `${safeFile(p.name)} - Commissioning.pdf`, projectId: p.id };
  },
};

// ---- Company-wide -----------------------------------------------------------------------------

const procurement: ExportDef = {
  key: "procurement", label: "Procurement tracker", description: "Every order on every project: stage, ETA and late orders.", format: "xlsx", scope: "company",
  async build(ctx) {
    const now = today();
    const orders = (await pool.query(
      `SELECT p.name AS project, p.client, po.po_number, po.supplier, po.stage, po.ordered_date, po.expected_arrival, po.received_at, po.carrier, po.tracking_number,
         COALESCE(po.shipping_cost, 0) + COALESCE(po.other_costs, 0) + COALESCE((SELECT SUM(i.quantity * COALESCE(i.unit_cost, 0)) FROM purchase_order_items i WHERE i.order_id = po.id), 0) AS total,
         COALESCE((SELECT string_agg(i.quantity || ' × ' || i.description, ', ' ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '') AS items
       FROM purchase_orders po JOIN projects p ON p.id = po.project_id
       WHERE p.deleted_at IS NULL${pipelineScope(ctx)}${ctx.demo("p.is_demo")}
       ORDER BY po.expected_arrival NULLS LAST, p.name`
    )).rows;
    const rows = orders.map((o) => {
      const late = isLate({ stage: o.stage as PoStage, expectedArrival: isoDay(o.expected_arrival) || null }, now);
      return { ...o, stage: label(PO_STAGE_LABELS, o.stage), late: late ? "Late" : "", total: Number(o.total) };
    });
    const late = rows.filter((r) => r.late).length;
    const buffer = await buildXlsx({ title: "Procurement tracker", subtitle: [`${rows.length} orders, ${late} late`], cur: ctx.cur, sheets: [{ name: "Orders", rows, columns: [
      { header: "Project", key: "project", width: 30 }, { header: "Client", key: "client", width: 24 }, { header: "PO number", key: "po_number", width: 14 },
      ...(ctx.tech ? [] : [{ header: "Supplier", key: "supplier", width: 20 }]),
      { header: "Items", key: "items", width: 40 }, { header: "Stage", key: "stage", width: 18 }, { header: "Ordered", key: "ordered_date", type: "date" as const, width: 13 },
      { header: "ETA", key: "expected_arrival", type: "date" as const, width: 13 }, { header: "Late", key: "late", width: 8 }, { header: "Received", key: "received_at", type: "date" as const, width: 13 },
      { header: "Carrier", key: "carrier", width: 10 }, { header: "Tracking", key: "tracking_number", width: 20 },
      ...(ctx.tech ? [] : [{ header: "Order total", key: "total", type: "money" as const, width: 14 }]),
    ] }] });
    return { buffer, filename: `Procurement tracker - ${now}.xlsx` };
  },
};

const inventory: ExportDef = {
  key: "inventory", label: "Inventory", description: "Stock by location, units by status, and movements in a date range.", format: "xlsx", scope: "company", range: true,
  async build(ctx) {
    const items = (await pool.query(
      `SELECT i.name, i.kind, i.status, i.category, i.part_number, COALESCE(l.name, i.location, '') AS location, i.storage_spot, i.quantity_on_hand, i.low_stock_level,
         i.serial_number, i.purchase_cost, p.name AS project
       FROM inventory_items i LEFT JOIN inventory_locations l ON l.id = i.location_id LEFT JOIN projects p ON p.id = i.project_id
       WHERE TRUE${ctx.demo("i.is_demo")} ORDER BY COALESCE(l.name, i.location, ''), i.name`
    )).rows;
    const stock = items.filter((i) => i.kind !== "unit").map((i) => ({ ...i, value: i.purchase_cost != null ? Number(i.purchase_cost) * Number(i.quantity_on_hand || 0) : null, low: i.low_stock_level != null && Number(i.quantity_on_hand) <= Number(i.low_stock_level) ? "Low" : "" }));
    const units = new Map<string, { name: string; category: string; status: string; count: number }>();
    for (const i of items.filter((x) => x.kind === "unit")) {
      const k = `${i.name}|${i.status}`;
      const u = units.get(k) ?? { name: i.name, category: i.category || "", status: i.status || "", count: 0 };
      u.count++; units.set(k, u);
    }
    const from = ctx.from || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const to = ctx.to || today();
    const moves = (await pool.query(
      `SELECT t.created_at, i.name, t.action, t.quantity, t.status_after, p.name AS project, l.name AS location, t.user_name, t.purpose, t.notes
       FROM inventory_transactions t JOIN inventory_items i ON i.id = t.item_id
       LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN inventory_locations l ON l.id = t.location_id
       WHERE (t.created_at AT TIME ZONE 'America/Jamaica')::date BETWEEN $1::date AND $2::date${ctx.demo("i.is_demo")}
       ORDER BY t.created_at`, [from, to]
    )).rows.map((m) => ({ ...m, action: String(m.action || "").replace(/_/g, " ") }));
    const buffer = await buildXlsx({ title: "Inventory", subtitle: [`Movements ${fmtDay(from)} to ${fmtDay(to)}`], cur: ctx.cur, sheets: [
      { name: "Stock by location", rows: stock, columns: [
        { header: "Location", key: "location", width: 18 }, { header: "Spot", key: "storage_spot", width: 12 }, { header: "Item", key: "name", width: 30 }, { header: "Category", key: "category", width: 16 },
        { header: "Part number", key: "part_number", width: 16 }, { header: "On hand", key: "quantity_on_hand", type: "number", width: 10 }, { header: "Low at", key: "low_stock_level", type: "number", width: 9 },
        { header: "Low", key: "low", width: 7 },
        ...(ctx.tech ? [] : [{ header: "Unit cost", key: "purchase_cost", type: "money" as const, width: 12 }, { header: "Value", key: "value", type: "money" as const, width: 13 }]),
      ] },
      { name: "Units by status", rows: [...units.values()], columns: [
        { header: "Item", key: "name", width: 30 }, { header: "Category", key: "category", width: 16 }, { header: "Status", key: "status", width: 14 }, { header: "Units", key: "count", type: "number", width: 9 },
      ] },
      { name: "Movements", rows: moves, columns: [
        { header: "When", key: "created_at", type: "datetime", width: 20 }, { header: "Item", key: "name", width: 28 }, { header: "Action", key: "action", width: 16 },
        { header: "Qty", key: "quantity", type: "number", width: 7 }, { header: "Status after", key: "status_after", width: 13 }, { header: "Project", key: "project", width: 26 },
        { header: "Location", key: "location", width: 16 }, { header: "By", key: "user_name", width: 14 }, { header: "Purpose", key: "purpose", width: 18 }, { header: "Notes", key: "notes", width: 30 },
      ] },
    ] });
    return { buffer, filename: `Inventory - ${to}.xlsx` };
  },
};

const tasks: ExportDef = {
  key: "tasks", label: "Open tasks", description: "Open and overdue tasks by person and project.", format: "xlsx", scope: "company",
  async build(ctx) {
    const now = today();
    const rows = (await pool.query(
      `SELECT COALESCE(NULLIF(t.assignee, ''), 'Unassigned') AS person, p.name AS project, p.client, t.title, t.status, t.priority, t.due_date
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.status <> 'complete' AND p.deleted_at IS NULL${pipelineScope(ctx)}${ctx.demo("p.is_demo")}
       ORDER BY 1, p.name, t.due_date NULLS LAST`
    )).rows.map((t) => {
      const due = isoDay(t.due_date);
      const overdueDays = due && due < now ? Math.round((Date.parse(now) - Date.parse(due)) / 864e5) : null;
      return { ...t, status: label(STATUS_LABELS, t.status), overdue: overdueDays ? "Overdue" : "", overdueDays };
    });
    const people = new Map<string, { person: string; open: number; overdue: number }>();
    for (const r of rows) { const x = people.get(r.person) ?? { person: r.person, open: 0, overdue: 0 }; x.open++; if (r.overdue) x.overdue++; people.set(r.person, x); }
    const buffer = await buildXlsx({ title: "Open tasks", subtitle: [`${rows.length} open, ${rows.filter((r) => r.overdue).length} overdue`], sheets: [
      { name: "Tasks", rows, columns: [
        { header: "Person", key: "person", width: 16 }, { header: "Project", key: "project", width: 30 }, { header: "Client", key: "client", width: 22 }, { header: "Task", key: "title", width: 40 },
        { header: "Status", key: "status", width: 12 }, { header: "Priority", key: "priority", width: 10 }, { header: "Due", key: "due_date", type: "date", width: 13 },
        { header: "Overdue", key: "overdue", width: 10 }, { header: "Days overdue", key: "overdueDays", type: "number", width: 13 },
      ] },
      { name: "By person", rows: [...people.values()], columns: [
        { header: "Person", key: "person", width: 18 }, { header: "Open", key: "open", type: "number", width: 9 }, { header: "Overdue", key: "overdue", type: "number", width: 10 },
      ] },
    ] });
    return { buffer, filename: `Open tasks - ${now}.xlsx` };
  },
};

const schedule: ExportDef = {
  key: "schedule", label: "Team schedule", description: "Task due dates, deliveries and project deadlines in a date range, by person.", format: "xlsx", scope: "company", range: true,
  async build(ctx) {
    const from = ctx.from || today();
    const to = ctx.to || new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
    const scope = `p.deleted_at IS NULL${pipelineScope(ctx)}${ctx.demo("p.is_demo")}`;
    const rows = (await pool.query(
      `SELECT (t.due_date AT TIME ZONE 'America/Jamaica')::date AS day, COALESCE(NULLIF(t.assignee, ''), 'Unassigned') AS person, p.name AS project, 'Task' AS kind, t.title AS item, t.status
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE (t.due_date AT TIME ZONE 'America/Jamaica')::date BETWEEN $1::date AND $2::date AND ${scope}
       UNION ALL
       SELECT po.expected_arrival, COALESCE(NULLIF(p.assignee_name, ''), ''), p.name, 'Delivery', COALESCE(po.po_number, 'Order') || COALESCE(': ' || (SELECT string_agg(i.description, ', ') FROM purchase_order_items i WHERE i.order_id = po.id), ''), po.stage
         FROM purchase_orders po JOIN projects p ON p.id = po.project_id
         WHERE po.expected_arrival BETWEEN $1::date AND $2::date AND ${scope}
       UNION ALL
       SELECT p.due_date, COALESCE(NULLIF(p.assignee_name, ''), ''), p.name, 'Project due', p.name, COALESCE(p.project_stage, p.stage)
         FROM projects p WHERE p.due_date BETWEEN $1::date AND $2::date AND ${scope}
       ORDER BY 1, 2, 3`, [from, to]
    )).rows.map((r) => ({ ...r, status: label({ ...STATUS_LABELS, ...PO_STAGE_LABELS, ...PROJECT_STAGE_LABELS, ...SALES_STAGE_LABELS }, r.status) }));
    const buffer = await buildXlsx({ title: "Team schedule", subtitle: [`${fmtDay(from)} to ${fmtDay(to)}`], sheets: [{ name: "Schedule", rows, columns: [
      { header: "Date", key: "day", type: "date", width: 13 }, { header: "Person", key: "person", width: 16 }, { header: "Project", key: "project", width: 30 },
      { header: "Type", key: "kind", width: 12 }, { header: "Item", key: "item", width: 44 }, { header: "Status", key: "status", width: 16 },
    ] }] });
    return { buffer, filename: `Team schedule ${from} to ${to}.xlsx` };
  },
};

type Contact = { name?: string; title?: string; email?: string; phone?: string };
const clientsExport: ExportDef = {
  key: "clients", label: "Client list", description: "Clients with their sites and contacts.", format: "xlsx", scope: "company",
  async build(ctx) {
    const clients = (await pool.query(
      `SELECT c.id, c.name, c.code, c.contacts,
         (SELECT COUNT(*)::int FROM projects p WHERE p.client_id = c.id AND p.deleted_at IS NULL AND p.pipeline_type = 'project' AND p.project_stage <> 'complete') AS active_projects
       FROM clients c WHERE NOT c.archived${ctx.demo("c.is_demo")} ORDER BY lower(c.name)`
    )).rows;
    const sites = (await pool.query(
      `SELECT c.name AS client, s.name, s.address, s.contacts FROM client_sites s JOIN clients c ON c.id = s.client_id
       WHERE NOT s.archived AND NOT c.archived${ctx.demo("c.is_demo")} ORDER BY lower(c.name), s.name`
    )).rows;
    const siteCount = new Map<string, number>();
    for (const s of sites) siteCount.set(s.client, (siteCount.get(s.client) ?? 0) + 1);
    const contacts = ctx.tech ? [] : [
      ...clients.flatMap((c) => ((c.contacts || []) as Contact[]).map((x) => ({ client: c.name, site: "", ...x }))),
      ...sites.flatMap((s) => ((s.contacts || []) as Contact[]).map((x) => ({ client: s.client, site: s.name, ...x }))),
    ];
    const sheets: XlsxSheet[] = [
      { name: "Clients", rows: clients.map((c) => ({ ...c, sites: siteCount.get(c.name) ?? 0, main: ctx.tech ? "" : ((c.contacts || [])[0]?.name ?? "") })), columns: [
        { header: "Client", key: "name", width: 34 }, { header: "Code", key: "code", width: 9 }, { header: "Sites", key: "sites", type: "number", width: 8 },
        { header: "Active projects", key: "active_projects", type: "number", width: 15 }, ...(ctx.tech ? [] : [{ header: "Main contact", key: "main", width: 22 }]),
      ] },
      { name: "Sites", rows: sites, columns: [{ header: "Client", key: "client", width: 34 }, { header: "Site", key: "name", width: 26 }, { header: "Address", key: "address", width: 44 }] },
    ];
    if (!ctx.tech) sheets.push({ name: "Contacts", rows: contacts, columns: [
      { header: "Client", key: "client", width: 30 }, { header: "Site", key: "site", width: 20 }, { header: "Name", key: "name", width: 22 }, { header: "Title", key: "title", width: 20 },
      { header: "Email", key: "email", width: 30 }, { header: "Phone", key: "phone", width: 16 },
    ] });
    return { buffer: await buildXlsx({ title: "Client list", subtitle: [`${clients.length} clients, ${sites.length} sites`], sheets }), filename: `Client list - ${today()}.xlsx` };
  },
};

const salesPipeline: ExportDef = {
  key: "sales-pipeline", label: "Sales pipeline summary", description: "Open and closed deals with value, chance and forecast close.", format: "xlsx", scope: "company", adminOnly: true,
  async build(ctx) {
    const deals = (await pool.query(
      `SELECT p.client, p.name, p.stage, p.assignee_name, p.value, p.chance_of_sale, p.forecast_close_month, p.forecast_close_year, p.lead_source, p.system_type, p.updated_at
       FROM projects p WHERE p.pipeline_type = 'sales' AND p.deleted_at IS NULL${ctx.demo("p.is_demo")}
       ORDER BY array_position(ARRAY['lead','opportunity','assessment-scheduled','assessment-completed','proposal','negotiation','win','lose'], p.stage), lower(p.client)`
    )).rows.map((d) => ({
      ...d, stage: label(SALES_STAGE_LABELS, d.stage), value: d.value == null ? null : Number(d.value), chance: d.chance_of_sale == null ? null : Number(d.chance_of_sale),
      weighted: d.value != null && d.chance_of_sale != null ? Number(d.value) * Number(d.chance_of_sale) : null,
      close: d.forecast_close_month ? `${MONTHS[d.forecast_close_month - 1]} ${d.forecast_close_year ?? ""}`.trim() : "",
    }));
    const byStage = new Map<string, { stage: string; count: number; withValue: number; total: number; weighted: number }>();
    for (const d of deals) {
      const s = byStage.get(d.stage) ?? { stage: d.stage, count: 0, withValue: 0, total: 0, weighted: 0 };
      s.count++; if (d.value != null) { s.withValue++; s.total += d.value; } s.weighted += d.weighted ?? 0; byStage.set(d.stage, s);
    }
    const buffer = await buildXlsx({ title: "Sales pipeline summary", cur: ctx.cur, sheets: [
      { name: "By stage", rows: [...byStage.values()].map((s) => ({ ...s, without: s.count - s.withValue })), note: "Deals without a value are counted but left out of the totals.", columns: [
        { header: "Stage", key: "stage", width: 16 }, { header: "Deals", key: "count", type: "number", width: 8 }, { header: "Without a value", key: "without", type: "number", width: 15 },
        { header: "Total value", key: "total", type: "money", width: 16 }, { header: "Weighted", key: "weighted", type: "money", width: 16 },
      ] },
      { name: "Deals", rows: deals, columns: [
        { header: "Client", key: "client", width: 26 }, { header: "Deal", key: "name", width: 34 }, { header: "Stage", key: "stage", width: 13 }, { header: "Owner", key: "assignee_name", width: 13 },
        { header: "Value", key: "value", type: "money", width: 14 }, { header: "Chance", key: "chance", type: "percent", width: 9 }, { header: "Weighted", key: "weighted", type: "money", width: 14 },
        { header: "Close", key: "close", width: 11 }, { header: "Lead source", key: "lead_source", width: 16 }, { header: "System type", key: "system_type", width: 18 },
        { header: "Last update", key: "updated_at", type: "date", width: 13 },
      ] },
    ] });
    return { buffer, filename: `Sales pipeline - ${today()}.xlsx` };
  },
};

// No money: the Project pipeline shows none (the Sales pipeline is the place for values).
const projectPipeline: ExportDef = {
  key: "project-pipeline", label: "Project pipeline summary", description: "Every project with stage, lead, due date and install progress.", format: "xlsx", scope: "company",
  async build(ctx) {
    const rows = (await pool.query(
      `SELECT p.client, p.name, p.project_stage, p.support_type, p.assignee_name, p.due_date, p.updated_at,
         (SELECT COUNT(*)::int FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id) AS devices,
         (SELECT COUNT(*)::int FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = p.id AND d.status = 'complete') AS installed,
         (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status <> 'complete') AS open_tasks
       FROM projects p WHERE p.pipeline_type = 'project' AND p.deleted_at IS NULL${ctx.demo("p.is_demo")}
       ORDER BY array_position(ARRAY['support','planning','procurement','installation','commissioning','complete'], p.project_stage), lower(p.client)`
    )).rows.map((p) => ({ ...p, stage: label(PROJECT_STAGE_LABELS, p.project_stage), progress: p.devices ? p.installed / p.devices : null, support_type: String(p.support_type || "").replace(/-/g, " ") }));
    const buffer = await buildXlsx({ title: "Project pipeline summary", subtitle: [`${rows.length} projects`], sheets: [{ name: "Projects", rows, columns: [
      { header: "Client", key: "client", width: 26 }, { header: "Project", key: "name", width: 36 }, { header: "Stage", key: "stage", width: 15 }, { header: "Support type", key: "support_type", width: 16 },
      { header: "Project lead", key: "assignee_name", width: 14 }, { header: "Due", key: "due_date", type: "date", width: 13 }, { header: "Devices", key: "devices", type: "number", width: 9 },
      { header: "Installed", key: "installed", type: "number", width: 10 }, { header: "Installed %", key: "progress", type: "percent", width: 11 },
      { header: "Open tasks", key: "open_tasks", type: "number", width: 10 }, { header: "Last update", key: "updated_at", type: "date", width: 13 },
    ] }] });
    return { buffer, filename: `Project pipeline - ${today()}.xlsx` };
  },
};

export const EXPORTS: ExportDef[] = [projectStatus, deviceList, commissioningXlsx, commissioningPdf, procurement, inventory, tasks, schedule, clientsExport, salesPipeline, projectPipeline];

export function exportsFor(req: Request): ExportDef[] {
  return isTech(req) ? EXPORTS.filter((e) => !e.adminOnly) : EXPORTS;
}

const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export async function runExport(req: Request, key: string): Promise<ExportResult> {
  const def = EXPORTS.find((e) => e.key === key);
  if (!def) throw new ExportError(404, "Unknown export");
  if (def.adminOnly && isTech(req)) throw new ExportError(403, "Forbidden for this role");
  const ctx: Ctx = {
    req, tech: isTech(req), cur: await exportCurrency(req),
    projectId: typeof req.query.projectId === "string" ? req.query.projectId : undefined,
    from: day(req.query.from), to: day(req.query.to),
    demo: (col) => demoClause(req, col),
  };
  const out = await def.build(ctx);
  return { ...out, contentType: def.format === "pdf" ? "application/pdf" : XLSX };
}

