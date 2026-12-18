import type { Request } from "express";
import pool from "../db";
import { isTech, techMayAccessProject } from "./roles";
import { demoClause } from "./demo";
import { buildPdf, buildXlsx, PdfBlock } from "./exportFiles";
import { PO_STAGE_LABELS, PoStage, isLate } from "./procurementMath";
import { readStoredFile } from "./storage";
import { projectClientLogo } from "./clientLogos";
import { siteLabel } from "./installSites";

// Project exports (F35). Each export applies the same role rules as its screen, in its own queries:
// technicians get Projects-pipeline work only, and no money, sales or client contacts.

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

export class ExportError extends Error { constructor(readonly status: number, message: string) { super(message); } }

interface Ctx { tech: boolean; projectId?: string; demo: (col: string) => string }
export interface ExportResult { buffer: Buffer; filename: string; contentType: string; projectId?: string }
export interface ExportDef {
  key: string; label: string; description: string; format: "xlsx" | "pdf";
  build: (ctx: Ctx) => Promise<Omit<ExportResult, "contentType">>;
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


// ---- Per project ------------------------------------------------------------------------------

async function zoneProgress(projectId: string) {
  return (await pool.query(
    `SELECT ${siteLabel("z")} AS name, COUNT(d.id)::int AS total,
       COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
       COUNT(d.id) FILTER (WHERE cc.status = 'pass')::int AS commissioned
     FROM install_zones z
     LEFT JOIN install_devices d ON d.zone_id = z.id
     LEFT JOIN LATERAL (SELECT status FROM commissioning_checklists c WHERE c.device_id = d.id::text ORDER BY c.updated_at DESC LIMIT 1) cc ON TRUE
     WHERE z.project_id = $1 GROUP BY z.id, z.name, z.sort_order ORDER BY z.sort_order, z.name`, [projectId]
  )).rows as { name: string; total: number; installed: number; commissioned: number }[];
}

const projectStatus: ExportDef = {
  key: "project-status", label: "Project status report", description: "Stage, progress by site, open tasks, procurement and recent photos.", format: "pdf",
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
      { kind: "heading", text: "Progress by site" },
      { kind: "bars", rows: zones.filter((z) => z.total > 0).map((z) => ({ label: z.name, pct: (z.installed + z.commissioned) / (2 * z.total), detail: `${z.installed}/${z.total} installed · ${z.commissioned} commissioned` })), empty: "No sites yet." },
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
    return { buffer: await buildPdf({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Status report`, subtitle: [p.client, p.location].filter(Boolean), blocks }), filename: `${safeFile(p.name)} - Status report.pdf`, projectId: p.id };
  },
};

async function deviceRows(projectId: string) {
  return (await pool.query(
    `SELECT ${siteLabel("z")} AS zone, d.name, d.type, d.location, d.status, d.serial_number, d.mac_address, d.ip_address, d.assignee, d.completed_at, d.notes,
       cc.status AS commissioned, cc.updated_at AS commissioned_at, cc.notes AS commissioning_notes
     FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
     LEFT JOIN LATERAL (SELECT status, updated_at, notes FROM commissioning_checklists c WHERE c.device_id = d.id::text ORDER BY c.updated_at DESC LIMIT 1) cc ON TRUE
     WHERE z.project_id = $1 ORDER BY z.sort_order, z.name, d.name`, [projectId]
  )).rows;
}

const deviceList: ExportDef = {
  key: "devices", label: "Device and install list", description: "Site, device, status, serial, installed by and date, commissioned.", format: "xlsx",
  async build(ctx) {
    const p = await projectFor(ctx);
    const rows = (await deviceRows(p.id)).map((d) => ({
      zone: d.zone, name: d.name, type: d.type, location: d.location, status: label(STATUS_LABELS, d.status), serial: d.serial_number, mac: d.mac_address, ip: d.ip_address,
      installedBy: d.completed_at ? d.assignee : "", installedAt: d.completed_at, commissioned: d.commissioned ? label(STATUS_LABELS, d.commissioned) : "", commissionedAt: d.commissioned === "pass" ? d.commissioned_at : null,
    }));
    const buffer = await buildXlsx({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Devices`, subtitle: [p.client], sheets: [{ name: "Devices", rows, columns: [
      { header: "Site", key: "zone", width: 20 }, { header: "Device", key: "name", width: 26 }, { header: "Type", key: "type", width: 16 }, { header: "Location", key: "location", width: 22 },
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
  key: "commissioning-xlsx", label: "Commissioning results (Excel)", description: "Each device's commissioning result and notes.", format: "xlsx",
  async build(ctx) {
    const { p, rows, summary } = await commissioningData(ctx);
    const buffer = await buildXlsx({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Commissioning`, subtitle: [p.client, summary], sheets: [{ name: "Commissioning", rows: rows.map((r) => ({ ...r, status: label(STATUS_LABELS, r.status) })), columns: [
      { header: "Device", key: "device_name", width: 28 }, { header: "Location", key: "location", width: 24 }, { header: "Result", key: "status", width: 11 },
      { header: "Notes", key: "notes", width: 50 }, { header: "Updated", key: "updated_at", type: "datetime", width: 20 },
    ] }] });
    return { buffer, filename: `${safeFile(p.name)} - Commissioning.xlsx`, projectId: p.id };
  },
};

const commissioningPdf: ExportDef = {
  key: "commissioning-pdf", label: "Commissioning results (PDF)", description: "Each device's commissioning result and notes.", format: "pdf",
  async build(ctx) {
    const { p, rows, summary } = await commissioningData(ctx);
    const buffer = await buildPdf({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Commissioning results`, subtitle: [p.client, summary], blocks: [
      { kind: "table", empty: "No commissioning checks yet.", table: {
        columns: [{ header: "Device", width: 26 }, { header: "Location", width: 20 }, { header: "Result", width: 10, align: "center" }, { header: "Notes", width: 32 }, { header: "Updated", width: 14 }],
        rows: rows.map((r) => [r.device_name, r.location || "", label(STATUS_LABELS, r.status).toUpperCase(), r.notes || "", fmtDay(r.updated_at)]),
      } },
    ] });
    return { buffer, filename: `${safeFile(p.name)} - Commissioning.pdf`, projectId: p.id };
  },
};

// Every order on this project with its items. Supplier and costs are for admins only.
const projectProcurement: ExportDef = {
  key: "procurement-project", label: "Procurement", description: "This project's orders and items: stage, ETA, late orders and costs.", format: "xlsx",
  async build(ctx) {
    const p = await projectFor(ctx);
    const now = today();
    const orders = (await pool.query(
      `SELECT po.id, po.po_number, po.supplier, po.stage, po.ordered_date, po.expected_arrival, po.received_at, po.carrier, po.tracking_number, po.notes,
         COALESCE(po.shipping_cost, 0) AS shipping, COALESCE(po.other_costs, 0) AS other,
         COALESCE((SELECT SUM(i.quantity * COALESCE(i.unit_cost, 0)) FROM purchase_order_items i WHERE i.order_id = po.id), 0) AS items_cost
       FROM purchase_orders po WHERE po.project_id = $1 ORDER BY po.expected_arrival NULLS LAST, po.created_at`, [p.id]
    )).rows.map((o) => ({
      ...o, po_number: o.po_number || "—", stage: label(PO_STAGE_LABELS, o.stage),
      late: isLate({ stage: o.stage as PoStage, expectedArrival: isoDay(o.expected_arrival) || null }, now) ? "Late" : "",
      shipping: Number(o.shipping), other: Number(o.other), items_cost: Number(o.items_cost), total: Number(o.shipping) + Number(o.other) + Number(o.items_cost),
    }));
    const poNumber = new Map(orders.map((o) => [o.id, o.po_number]));
    const items = (await pool.query(
      `SELECT i.order_id, i.description, i.quantity, i.unit_cost, i.received_at FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.order_id
       WHERE po.project_id = $1 ORDER BY po.expected_arrival NULLS LAST, po.created_at, i.sort_order`, [p.id]
    )).rows.map((i) => ({ ...i, po_number: poNumber.get(i.order_id), unit_cost: i.unit_cost == null ? null : Number(i.unit_cost), line: i.unit_cost == null ? null : Number(i.unit_cost) * i.quantity }));
    const admin = !ctx.tech;
    const late = orders.filter((o) => o.late).length;
    const buffer = await buildXlsx({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Procurement`, subtitle: [p.client, `${orders.length} order${orders.length === 1 ? "" : "s"}, ${late} late`], sheets: [
      { name: "Orders", rows: orders, columns: [
        { header: "PO number", key: "po_number", width: 14 }, ...(admin ? [{ header: "Supplier", key: "supplier", width: 20 }] : []),
        { header: "Stage", key: "stage", width: 18 }, { header: "Ordered", key: "ordered_date", type: "date" as const, width: 13 },
        { header: "ETA", key: "expected_arrival", type: "date" as const, width: 13 }, { header: "Late", key: "late", width: 8 }, { header: "Received", key: "received_at", type: "date" as const, width: 13 },
        { header: "Carrier", key: "carrier", width: 10 }, { header: "Tracking", key: "tracking_number", width: 20 },
        ...(admin ? [{ header: "Items cost", key: "items_cost", type: "money" as const, width: 13 }, { header: "Shipping", key: "shipping", type: "money" as const, width: 12 },
          { header: "Other costs", key: "other", type: "money" as const, width: 12 }, { header: "Order total", key: "total", type: "money" as const, width: 14 }] : []),
        { header: "Notes", key: "notes", width: 36 },
      ] },
      { name: "Items", rows: items, columns: [
        { header: "PO number", key: "po_number", width: 14 }, { header: "Item", key: "description", width: 40 }, { header: "Qty", key: "quantity", type: "number" as const, width: 7 },
        ...(admin ? [{ header: "Unit cost", key: "unit_cost", type: "money" as const, width: 12 }, { header: "Line total", key: "line", type: "money" as const, width: 13 }] : []),
        { header: "Received", key: "received_at", type: "date" as const, width: 13 },
      ] },
    ] });
    return { buffer, filename: `${safeFile(p.name)} - Procurement.xlsx`, projectId: p.id };
  },
};

const projectTasks: ExportDef = {
  key: "project-tasks", label: "Tasks", description: "Every task on this project: assignee, status, priority, due and overdue.", format: "xlsx",
  async build(ctx) {
    const p = await projectFor(ctx);
    const now = today();
    const rows = (await pool.query(
      `SELECT title, description, assignee, status, priority, due_date, completed_at, created_at FROM tasks WHERE project_id = $1
       ORDER BY (status = 'complete'), due_date NULLS LAST, created_at`, [p.id]
    )).rows.map((t) => {
      const due = t.due_date ? new Date(t.due_date).toLocaleDateString("en-CA", { timeZone: "America/Jamaica" }) : "";
      const overdueDays = t.status !== "complete" && due && due < now ? Math.round((Date.parse(now) - Date.parse(due)) / 86400000) : null;
      return { ...t, status: label(STATUS_LABELS, t.status), overdue: overdueDays ? "Overdue" : "", overdueDays };
    });
    const open = rows.filter((r) => r.status !== "Complete").length;
    const overdue = rows.filter((r) => r.overdue).length;
    const buffer = await buildXlsx({ clientLogo: await projectClientLogo(p.id), title: `${p.name} — Tasks`, subtitle: [p.client, `${rows.length} tasks, ${open} open, ${overdue} overdue`], sheets: [{ name: "Tasks", rows, columns: [
      { header: "Task", key: "title", width: 40 }, { header: "Assignee", key: "assignee", width: 16 }, { header: "Status", key: "status", width: 12 }, { header: "Priority", key: "priority", width: 10 },
      { header: "Due", key: "due_date", type: "date", width: 13 }, { header: "Overdue", key: "overdue", width: 10 }, { header: "Days overdue", key: "overdueDays", type: "number", width: 13 },
      { header: "Completed", key: "completed_at", type: "date", width: 13 }, { header: "Created", key: "created_at", type: "date", width: 13 }, { header: "Details", key: "description", width: 44 },
    ] }] });
    return { buffer, filename: `${safeFile(p.name)} - Tasks.xlsx`, projectId: p.id };
  },
};

export const EXPORTS: ExportDef[] = [projectStatus, deviceList, commissioningXlsx, commissioningPdf, projectProcurement, projectTasks];

export async function runExport(req: Request, key: string): Promise<ExportResult> {
  const def = EXPORTS.find((e) => e.key === key);
  if (!def) throw new ExportError(404, "Unknown export");
  const ctx: Ctx = {
    tech: isTech(req),
    projectId: typeof req.query.projectId === "string" ? req.query.projectId : undefined,
    demo: (col) => demoClause(req, col),
  };
  const out = await def.build(ctx);
  return { ...out, contentType: def.format === "pdf" ? "application/pdf" : XLSX };
}

