import crypto from "crypto";
import path from "path";
import PDFDocument from "pdfkit";
import JSZip from "jszip";
import sharp from "sharp";
import pool from "../db";
import { LOGO_FULL_COLOR, BRAND_COLORS } from "./branding";
import { clientReportLogo } from "./clientLogos";
import { siteLabel } from "./installSites";
import { deleteStoredFile, readStoredFile, saveGeneratedFile } from "./storage";
import { slaRunning, ymd } from "./sla";
import { queueCams, registerCamsSender } from "./camsSync";
import { cams } from "./cams";
import { camsPublicUrl } from "./camsPublicUrl";
import { buildFileName, cleanNamePart, jamaicaDay, type NameClient } from "./fileNames";

// INT-14 / INT-19: the Handover Pack for a completed project, for the client. It's one PDF per system
// type installed (Video surveillance, Access control, Servers & network…), each standing on its own
// with the as-installed photos beside their devices, plus a Project overview PDF; and a ZIP of those
// PDFs with the documents staff marked "Include in handover" (no separate photo files). Everything
// in it is picked field by field: never money, ever (not even a change order whose cost was shown to
// the client; INT-18), internal files, suppliers, orders, notes, camera logins or contractor names.
// Anything with no data is left out entirely, never shown blank.
//
// Built automatically when a project becomes Complete and rebuilt when what's in it changes (a
// fingerprint of the contents is compared every few minutes); demo projects only when an admin asks.
// Projects already complete when this was added are built on request only. Released to the client
// (CAMS) by default; the client's contact gets one "ready" email (through CAMS, with their email
// settings), never for demo projects.

const SUPPORT_EMAIL = "support@e-techsystemsja.com";
const TZ = "America/Jamaica";
// Bump to rebuild every pack after a change to how they look.
const PACK_VERSION = 4;

// "16 Dec 2026", one format throughout.
const fmtDay = (v: unknown): string => {
  const d = ymd(v instanceof Date || typeof v === "string" ? v : null);
  if (!d) return "";
  return new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};
const fmtAt = (v: unknown): string => {
  if (!v) return "";
  const d = new Date(String(v instanceof Date ? v.toISOString() : v));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
};
const dayOfAt = (v: unknown): string | null => (v ? new Date(String(v instanceof Date ? v.toISOString() : v)).toLocaleDateString("en-CA", { timeZone: TZ }) : null);

// --- Systems -----------------------------------------------------------------------------------
// The system a device belongs to, from the categories Operations Center already has: its Device
// Library category, else its install type and Project Asset category, with the device's name and
// model to tell intrusion and software apart. A recorder/NVR is always Video surveillance.

export type SystemKey = "vms" | "access" | "network" | "intercom" | "intrusion" | "software" | "other";
export const SYSTEMS: { key: SystemKey; title: string }[] = [
  { key: "vms", title: "Video surveillance (VMS)" },
  { key: "access", title: "Access control" },
  { key: "network", title: "Servers & network" },
  { key: "intercom", title: "Intercom" },
  { key: "intrusion", title: "Intrusion" },
  { key: "software", title: "Software" },
  { key: "other", title: "Other" },
];
const systemTitle = (k: SystemKey) => SYSTEMS.find((s) => s.key === k)!.title;

const RECORDER = /\b(nvr|dvr|recorders?|vms|video management)\b/i;
const DOOR_PART = /\b(doors?|readers?|card readers?|controllers?|mag ?locks?|locks?|electric strikes?|strikes?|rex|request[- ]to[- ]exit|exit buttons?|push[- ]to[- ]exit|door (contacts?|position (switch|sensor)e?s?)|access control)\b/i;
const INTRUSION = /\b(intrusion|alarm|keypads?|pir|motion (detector|sensor)s?|sirens?|strobes?|glass ?break|panic buttons?|smoke detectors?|beam detectors?)\b/i;
const NETWORK = /\b(servers?|switch(es)?|routers?|firewalls?|access points?|wireless bridges?|media converters?|poe injectors?|network|storage|nas|disk arrays?|raid|ups|power suppl(y|ies)|psus?|batter(y|ies)|racks?|patch panels?|workstations?)\b/i;
const VMS_SOFTWARE = /\b(vms|video|camera|milestone|genetec|avigilon|exacq|nx witness|analytics)\b/i;
const ACCESS_SOFTWARE = /\b(access|symmetry|amag|lenel|c[•·-]?cure|badg(e|ing))\b/i;

export function systemOf(d: { type?: string | null; libCategory?: string | null; assetCategory?: string | null; name?: string | null; model?: string | null }): SystemKey {
  const type = String(d.type || "").toLowerCase();
  const lib = String(d.libCategory || "").toLowerCase();
  const asset = String(d.assetCategory || "").toLowerCase();
  const text = `${d.name || ""} ${d.model || ""}`;
  if (type === "nvr" || lib === "nvr" || (type !== "camera" && lib !== "camera" && RECORDER.test(text) && !/\blicen[cs]es?\b/i.test(text))) return "vms";
  const fromLib: Partial<Record<string, SystemKey>> = {
    camera: "vms", analytics: "vms", "access-control": "access", intercom: "intercom",
    server: "network", switch: "network", "poe-injector": "network", "patch-panel": "network", rack: "network", ups: "network",
  };
  if (fromLib[lib]) return fromLib[lib]!;
  const software = type === "software" || asset === "software" || /\b(licen[cs]es?|software|subscription)\b/i.test(text);
  if (software) return VMS_SOFTWARE.test(text) ? "vms" : ACCESS_SOFTWARE.test(text) ? "access" : "software";
  if (INTRUSION.test(text) && !DOOR_PART.test(text)) return "intrusion";
  const fromType: Partial<Record<string, SystemKey>> = { camera: "vms", access: "access", door: "access", intercom: "intercom", server: "network", power: "network" };
  if (fromType[type]) return fromType[type]!;
  const fromAsset: Partial<Record<string, SystemKey>> = { camera: "vms", "access-control": "access", "network-hardware": "network", intercom: "intercom" };
  if (fromAsset[asset]) return fromAsset[asset]!;
  if (DOOR_PART.test(text)) return "access";
  if (NETWORK.test(text)) return "network";
  return "other";
}

// --- The contents ---------------------------------------------------------------------------

interface PackDevice {
  id: string; name: string; type: string; sys: SystemKey; make: string; model: string; serial: string; mac: string; ip: string;
  location: string; installedOn: string | null; warrantyEnds: string | null; photos: string[];
}
interface PackSite { name: string; camsZoneId: number | null; devices: PackDevice[] }
interface PackData {
  project: { id: string; name: string; isDemo: boolean; clientId: string | null; clientCode: string; clientName: string; lead: string; started: string | null; installFrom: string | null; installTo: string | null; completed: string | null };
  sites: PackSite[];
  changeOrders: { title: string; description: string; approved: string | null; signedBy: string }[];
  documents: { id: string; filename: string; fileUrl: string; fileType: string; fileSize: number }[];
  sla: { running: boolean; visitsPerYear: number; start: string | null; end: string | null } | null;
  logosAt: string | null;
}

const TYPE_LABELS: Record<string, string> = { camera: "Camera", nvr: "NVR", door: "Door", reader: "Reader", controller: "Controller", switch: "Switch", access: "Access control", panel: "Equipment", power: "Power", server: "Server", intercom: "Intercom", software: "Software", other: "Other" };
const label = (s: unknown) => { const t = String(s || "").trim(); return TYPE_LABELS[t.toLowerCase()] || (t ? t.charAt(0).toUpperCase() + t.slice(1) : ""); };

async function loadPackData(projectId: string): Promise<PackData | null> {
  const p = (await pool.query(
    `SELECT p.id, p.name, p.is_demo, p.client_id, p.assignee_name, p.created_at, p.stage_history, p.install_start, p.completed_at, p.project_stage,
            c.code, c.name AS client_name, c.is_demo AS client_demo, c.maintenance_sla, c.sla_start, c.sla_end, c.sla_visits_per_year, c.logos_updated_at
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id::text = $1 AND p.deleted_at IS NULL`, [projectId])).rows[0];
  if (!p) return null;
  const [devices, cos, docs] = await Promise.all([
    // Installed devices only (as installed), by site. No logins, notes, assignee or contractor.
    pool.query(
      `SELECT d.id, d.name, d.type, d.location, d.serial_number, d.mac_address, d.ip_address, d.warranty_expiry, d.completed_at, d.installed_photos,
              ${siteLabel("z")} AS site, s.cams_zone_id, z.sort_order, pa.category AS asset_category, dv.category AS lib_category, dv.manufacturer, dv.model
       FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
       LEFT JOIN client_sites s ON s.id = z.site_id
       LEFT JOIN project_assets pa ON pa.id = d.project_asset_id
       LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref
       WHERE z.project_id = $1 AND d.status = 'complete' AND NOT COALESCE(z.is_quick_support, FALSE)
       ORDER BY z.sort_order, z.name, d.name, d.id`, [p.id]),
    pool.query(
      `SELECT co.title, co.description, a.signer_name, a.approved_at, co.updated_at
       FROM change_orders co LEFT JOIN approvals a ON a.target_type = 'change_order' AND a.target_id = co.id
       WHERE co.project_id = $1 AND co.status = 'approved' ORDER BY COALESCE(a.approved_at, co.updated_at), co.created_at`, [p.id]),
    // Only files staff marked "Include in handover" (never photos, orders, change order files,
    // contractor files, constraint files or files with prices).
    pool.query(
      `SELECT id, filename, file_url, file_type, file_size FROM documents
       WHERE project_id = $1 AND include_in_handover AND kind = 'file' AND purchase_order_id IS NULL AND change_order_id IS NULL
         AND contractor_company_id IS NULL AND constraint_id IS NULL AND NOT COALESCE(has_prices, FALSE)
       ORDER BY created_at, id`, [p.id]),
  ]);
  const sites = new Map<string, PackSite>();
  for (const d of devices.rows) {
    const key = `${d.site}|${d.cams_zone_id ?? ""}`;
    if (!sites.has(key)) sites.set(key, { name: d.site, camsZoneId: d.cams_zone_id ?? null, devices: [] });
    sites.get(key)!.devices.push({
      id: d.id, name: d.name || "", type: label(d.type),
      sys: systemOf({ type: d.type, libCategory: d.lib_category, assetCategory: d.asset_category, name: d.name, model: d.model }),
      make: d.manufacturer || "", model: d.model || "", serial: d.serial_number || "", mac: d.mac_address || "", ip: d.ip_address || "",
      location: d.location || "", installedOn: dayOfAt(d.completed_at), warrantyEnds: ymd(d.warranty_expiry),
      photos: Array.isArray(d.installed_photos) ? d.installed_photos.filter((u: unknown) => typeof u === "string") : [],
    });
  }
  const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  for (const s of sites.values()) s.devices.sort((a, b) => natural.compare(a.name, b.name) || a.id.localeCompare(b.id));
  const history = (Array.isArray(p.stage_history) ? p.stage_history : []) as { stage: string; date: string }[];
  const planning = history.filter((h) => h?.stage === "planning" && h.date).map((h) => String(h.date)).sort()[0];
  const installed = devices.rows.map((d) => dayOfAt(d.completed_at)).filter(Boolean).sort() as string[];
  const sla = p.client_id ? { running: slaRunning(p), visitsPerYear: Number(p.sla_visits_per_year) || 4, start: ymd(p.sla_start), end: ymd(p.sla_end) } : null;
  return {
    project: {
      id: p.id, name: p.name, isDemo: !!(p.is_demo || p.client_demo), clientId: p.client_id, clientCode: p.code || "", clientName: p.client_name || "",
      lead: p.assignee_name || "", started: planning ? dayOfAt(planning) : dayOfAt(p.created_at),
      installFrom: installed[0] || ymd(p.install_start), installTo: installed[installed.length - 1] || null, completed: dayOfAt(p.completed_at),
    },
    sites: [...sites.values()],
    changeOrders: cos.rows.map((c) => ({
      title: c.title || "", description: c.description || "", approved: dayOfAt(c.approved_at || c.updated_at), signedBy: c.signer_name || "",
    })),
    documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: d.file_url, fileType: d.file_type || "", fileSize: Number(d.file_size) || 0 })),
    sla,
    logosAt: p.logos_updated_at ? new Date(p.logos_updated_at).toISOString() : null,
  };
}

const fingerprintOf = (d: PackData) => crypto.createHash("sha256").update(JSON.stringify({ v: PACK_VERSION, d })).digest("hex");

// The systems installed on the project (only those with devices), each with its sites and devices.
function systemGroups(data: PackData): { key: SystemKey; title: string; sites: PackSite[] }[] {
  return SYSTEMS.map((s) => ({
    key: s.key, title: s.title,
    sites: data.sites.map((site) => ({ ...site, devices: site.devices.filter((d) => d.sys === s.key) })).filter((site) => site.devices.length),
  })).filter((g) => g.sites.length);
}

// --- Photos ------------------------------------------------------------------------------------
// Shown beside their devices in the PDFs, at most ~170 pt wide: 1000 px (800 px for big packs) at
// JPEG quality 74 stays sharp in print and on screen while keeping the PDFs small. Turned upright.

async function compressPhoto(buf: Buffer, maxPx: number): Promise<Buffer | null> {
  try {
    return await sharp(buf, { failOn: "none" }).rotate().resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 74, mozjpeg: true }).toBuffer();
  } catch { return null; }
}

// --- The PDFs ----------------------------------------------------------------------------------

const NAVY = `#${BRAND_COLORS.navy}`;
const BLUE = `#${BRAND_COLORS.lightBlue}`;
const INK = "#1F2937";
const MUTED = "#6B7280";
const RULE = "#E5E7EB";
const STRIPE = "#F4F7FB";
const M = 54; // margins

type Doc = InstanceType<typeof PDFDocument>;
// rich: a cell's first line in bold and the rest (a description) muted below it.
// keep: shown even when every row is empty (otherwise a column with no data is left out).
interface Col { header: string; width: number; align?: "left" | "right" | "center"; rich?: boolean; keep?: boolean }

// Leaves out the columns no row has anything in.
function withData(cols: Col[], rows: string[][]): { cols: Col[]; rows: string[][] } {
  const keep = cols.map((c, i) => c.keep || rows.some((r) => String(r[i] ?? "").trim() !== ""));
  return { cols: cols.filter((_, i) => keep[i]), rows: rows.map((r) => r.filter((_, i) => keep[i])) };
}

interface RenderInput {
  data: PackData;
  // null: the Project overview.
  system: { key: SystemKey; title: string } | null;
  sites: PackSite[];
  photos: Map<string, Buffer>;
  clientLogo: Buffer | null;
  cams: string;
  // Overview only: the system PDFs in the pack.
  systemFiles?: { title: string; devices: number; sites: string[] }[];
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function renderPdf(input: RenderInput): Promise<{ pdf: Buffer; pages: number }> {
  const { data, system, photos, clientLogo, cams } = input;
  const pr = data.project;
  const docTitle = system ? system.title : "Project overview";
  const doc: Doc = new PDFDocument({ size: "A4", margin: M, bufferPages: true, autoFirstPage: false, info: { Title: `Handover Pack: ${docTitle}: ${pr.name}`, Author: "E-Tech Systems", Subject: pr.clientName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const sites = input.sites;
  const allDevices = sites.flatMap((s) => s.devices);
  const left = () => doc.page.margins.left;
  const width = () => doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const top = () => doc.page.margins.top + 18; // below the running header
  const landscape = () => doc.page.width > doc.page.height;
  const newPage = (layout: "portrait" | "landscape" = "portrait") => { doc.addPage({ size: "A4", layout, margin: M }); doc.x = left(); doc.y = top(); };
  const sections: { title: string; page: number }[] = [];
  const pageNo = () => doc.bufferedPageRange().start + doc.bufferedPageRange().count;

  // Section start: a new page, a small "SECTION n" label, the title and a rule.
  const section = (title: string, layout: "portrait" | "landscape" = "portrait") => {
    newPage(layout);
    sections.push({ title, page: pageNo() });
    doc.font("Helvetica-Bold").fontSize(8).fillColor(BLUE).text(`SECTION ${sections.length}`, left(), doc.y, { characterSpacing: 1.5 });
    doc.moveDown(0.2).font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text(title, left(), doc.y, { width: width() });
    const y = doc.y + 6;
    doc.moveTo(left(), y).lineTo(left() + 48, y).lineWidth(2.5).strokeColor(BLUE).stroke();
    doc.y = y + 18;
  };
  const sub = (title: string, note?: string, need = 80) => {
    if (doc.y + need > bottom()) newPage(landscape() ? "landscape" : "portrait");
    doc.font("Helvetica-Bold").fontSize(12).fillColor(NAVY).text(title, left(), doc.y, { width: width(), continued: !!note });
    if (note) doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`   ${note}`);
    doc.moveDown(0.4);
  };
  const para = (text: string, opts: { muted?: boolean; size?: number; bold?: boolean; gap?: number } = {}) => {
    doc.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(opts.size ?? 10).fillColor(opts.muted ? MUTED : INK);
    const h = doc.heightOfString(text, { width: width(), lineGap: 2 });
    if (doc.y + h > bottom()) newPage(landscape() ? "landscape" : "portrait");
    doc.text(text, left(), doc.y, { width: width(), lineGap: 2 });
    doc.moveDown(opts.gap ?? 0.6);
  };

  // A table: the header repeats on every page and a row never splits across pages. Columns with no
  // data are left out.
  const table = (allCols: Col[], allRows: string[][], size = 8.5, gapAfter = 1) => {
    const { cols, rows } = withData(allCols, allRows);
    const scale = width() / cols.reduce((s, c) => s + c.width, 0);
    const ws = cols.map((c) => c.width * scale);
    const pad = 5;
    const split = (t: string) => { const i = (t || "").indexOf("\n"); return i < 0 ? [t || "", ""] : [t.slice(0, i), t.slice(i + 1)]; };
    const cellH = (t: string, i: number, bold: boolean) => {
      const w = ws[i] - pad * 2;
      if (!bold && cols[i].rich) {
        const [a, b] = split(t);
        doc.font("Helvetica-Bold").fontSize(size);
        const h = doc.heightOfString(a || " ", { width: w });
        doc.font("Helvetica").fontSize(size - 0.5);
        return h + (b ? doc.heightOfString(b, { width: w }) + 2 : 0);
      }
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
      return doc.heightOfString(t || " ", { width: w });
    };
    const rowH = (cells: string[], bold: boolean) => Math.max(...cells.map((t, i) => cellH(t, i, bold))) + pad * 2;
    const draw = (cells: string[], kind: "head" | "row", stripe: boolean) => {
      const h = rowH(cells, kind === "head");
      const y = doc.y;
      if (kind === "head") doc.rect(left(), y, width(), h).fill(NAVY);
      else if (stripe) doc.rect(left(), y, width(), h).fill(STRIPE);
      let x = left();
      cells.forEach((t, i) => {
        if (kind === "row" && cols[i].rich) {
          const [a, b] = split(t);
          doc.font("Helvetica-Bold").fontSize(size).fillColor(INK).text(a, x + pad, y + pad, { width: ws[i] - pad * 2 });
          if (b) doc.font("Helvetica").fontSize(size - 0.5).fillColor(MUTED).text(b, x + pad, doc.y + 2, { width: ws[i] - pad * 2 });
        } else {
          doc.font(kind === "head" ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(kind === "head" ? "#FFFFFF" : INK)
            .text(t || "", x + pad, y + pad, { width: ws[i] - pad * 2, align: cols[i].align ?? "left" });
        }
        x += ws[i];
      });
      if (kind === "row") doc.moveTo(left(), y + h).lineTo(left() + width(), y + h).lineWidth(0.4).strokeColor(RULE).stroke();
      doc.x = left(); doc.y = y + h;
    };
    const head = cols.map((c) => c.header);
    const layout = landscape() ? "landscape" : "portrait";
    if (doc.y + rowH(head, true) + (rows[0] ? rowH(rows[0], false) : 0) > bottom()) newPage(layout);
    draw(head, "head", false);
    rows.forEach((r, i) => {
      if (doc.y + rowH(r, false) > bottom()) { newPage(layout); draw(head, "head", false); }
      draw(r, "row", i % 2 === 1);
    });
    doc.moveDown(gapAfter);
  };

  const pairs = (rows: [string, string][]) => {
    for (const [k, v] of rows) {
      if (doc.y + 18 > bottom()) newPage();
      const y = doc.y;
      doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(k, left(), y, { width: 150 });
      doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(v, left() + 160, y, { width: width() - 160 });
      doc.y = Math.max(doc.y, y + 14) + 4;
    }
    doc.moveDown(0.8);
  };
  const tiles = (list: [string, string][]) => {
    const tw = (width() - 10 * (list.length - 1)) / list.length;
    const ty = doc.y + 4;
    list.forEach(([k, v], i) => {
      const x = left() + i * (tw + 10);
      doc.roundedRect(x, ty, tw, 58, 6).fill(STRIPE);
      doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text(v, x + 12, ty + 10, { width: tw - 24 });
      doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(k, x + 12, ty + 37, { width: tw - 24 });
    });
    doc.x = left(); doc.y = ty + 78;
  };
  // Rows by sites: one column per site (up to four), else one row per site.
  const bySite = (firstHeader: string, keys: string[], count: (key: string, s: PackSite) => number) => {
    if (sites.length <= 4) {
      const cols: Col[] = [{ header: firstHeader, width: 30, keep: true }, ...sites.map((s) => ({ header: s.name, width: 52 / sites.length, align: "right" as const, keep: true })), { header: "Total", width: 18, align: "right", keep: true }];
      table(cols, keys.map((k) => [k, ...sites.map((s) => String(count(k, s) || "")), String(sites.reduce((n, s) => n + count(k, s), 0))]), 9);
    } else {
      table([{ header: firstHeader, width: 40 }, { header: "Site", width: 40 }, { header: "Devices", width: 20, align: "right" }],
        keys.flatMap((k) => sites.filter((s) => count(k, s)).map((s) => [k, s.name, String(count(k, s))])), 9);
    }
  };

  // Cover --------------------------------------------------------------------------------------
  doc.addPage({ size: "A4", layout: "portrait", margin: M });
  const W = doc.page.width, H = doc.page.height;
  doc.rect(0, 0, W, 8).fill(BLUE);
  if (LOGO_FULL_COLOR) doc.image(LOGO_FULL_COLOR, M, 56, { fit: [170, 66] });
  if (clientLogo) { try { doc.image(clientLogo, W - M - 170, 56, { fit: [170, 66], align: "right", valign: "center" }); } catch { /* not a usable image: left out */ } }
  doc.font("Helvetica-Bold").fontSize(11).fillColor(BLUE).text("HANDOVER PACK", M, 240, { characterSpacing: 3 });
  doc.moveDown(0.4).font("Helvetica-Bold").fontSize(30).fillColor(NAVY).text(docTitle, M, doc.y, { width: W - M * 2, lineGap: 2 });
  doc.moveDown(0.35).font("Helvetica-Bold").fontSize(16).fillColor(INK).text(pr.name, M, doc.y, { width: W - M * 2, lineGap: 2 });
  doc.moveDown(0.35).font("Helvetica").fontSize(13).fillColor(INK).text([pr.clientName, pr.clientCode && pr.clientCode !== pr.clientName ? `(${pr.clientCode})` : ""].filter(Boolean).join(" "), M, doc.y, { width: W - M * 2 });
  const siteNames = sites.map((s) => s.name);
  const facts: [string, string][] = [
    ...(siteNames.length ? [[siteNames.length === 1 ? "Site" : "Sites", siteNames.join(", ")] as [string, string]] : []),
    ...(pr.completed ? [["Completed", fmtDay(pr.completed)] as [string, string]] : []),
  ];
  let fy = doc.y + 30;
  for (const [k, v] of facts) {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(k.toUpperCase(), M, fy, { characterSpacing: 1.2 });
    doc.font("Helvetica").fontSize(11).fillColor(INK).text(v, M, fy + 12, { width: W - M * 2 });
    fy = doc.y + 14;
  }
  doc.rect(0, H - 128, W, 128).fill(NAVY);
  // Inside the bottom margin, so with no margins (text there would otherwise start a new page).
  const coverMargins = { ...doc.page.margins };
  doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#FFFFFF").text("E-Tech Systems", M, H - 96, { lineBreak: false });
  doc.font("Helvetica").fontSize(9.5).fillColor("#C7D7EE").text(`Support: ${SUPPORT_EMAIL}`, M, H - 78, { lineBreak: false });
  doc.text(`Issued ${fmtAt(new Date())}`, M, H - 62, { lineBreak: false });
  if (pr.isDemo) doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#FDE68A").text("Sample (demo project)", W - M - 200, H - 96, { width: 200, align: "right", lineBreak: false });
  doc.page.margins = coverMargins;

  // Contents (filled in at the end, when the page numbers are known).
  newPage();
  const contentsPage = pageNo();

  // Summary --------------------------------------------------------------------------------------
  section("Summary");
  const where = siteNames.length ? ` at ${andList(siteNames)}` : "";
  const when = pr.completed ? `, handed over on ${fmtDay(pr.completed)}` : "";
  const devInstalled = allDevices.map((d) => d.installedOn).filter(Boolean).sort() as string[];
  const warrantyCount = allDevices.filter((d) => d.warrantyEnds).length;
  if (system) {
    para(`This is the ${system.title} part of the handover pack for ${pr.name}: what E-Tech Systems installed for ${pr.clientName || "you"}${where}${when}. Keep it with your site records.`);
    const photoCount = allDevices.reduce((s, d) => s + d.photos.filter((u) => photos.has(u)).length, 0);
    tiles([["Devices installed", String(allDevices.length)], [siteNames.length === 1 ? "Site" : "Sites", String(siteNames.length)], ...(warrantyCount ? [["Warranties listed", String(warrantyCount)] as [string, string]] : []), ...(photoCount ? [["Photos", String(photoCount)] as [string, string]] : [])]);
    if (allDevices.length) {
      sub("Devices by site");
      const types = [...new Set(allDevices.map((d) => d.type || "Device"))].sort();
      bySite("Device", types, (t, s) => s.devices.filter((d) => (d.type || "Device") === t).length);
    }
  } else {
    const files = input.systemFiles || [];
    para(`This pack records what E-Tech Systems installed for ${pr.clientName || "you"} on ${pr.name}${where}${when}. This overview sums it up; each system has its own document with the devices installed at each site, their photos and warranties, and how to get support. Keep them with your site records.`);
    tiles([["Devices installed", String(allDevices.length)], [files.length === 1 ? "System" : "Systems", String(files.length)], [siteNames.length === 1 ? "Site" : "Sites", String(siteNames.length)], ...(warrantyCount ? [["Warranties listed", String(warrantyCount)] as [string, string]] : [])]);
    if (allDevices.length) {
      sub("What was installed");
      const titles = SYSTEMS.filter((s) => allDevices.some((d) => d.sys === s.key)).map((s) => s.title);
      bySite("System", titles, (t, s) => s.devices.filter((d) => systemTitle(d.sys) === t).length);
    }
  }
  const installFrom = system ? devInstalled[0] || null : pr.installFrom;
  const installTo = system ? devInstalled[devInstalled.length - 1] || null : pr.installTo;
  const dates: [string, string][] = [
    ...(pr.started ? [["Project started", fmtDay(pr.started)] as [string, string]] : []),
    ...(installFrom ? [["Installation", installTo && installTo !== installFrom ? `${fmtDay(installFrom)} to ${fmtDay(installTo)}` : fmtDay(installFrom)] as [string, string]] : []),
    ...(pr.completed ? [["Completed", fmtDay(pr.completed)] as [string, string]] : []),
  ];
  if (dates.length) { sub("Key dates", undefined, 40 + dates.length * 18); pairs(dates); }
  sub("Your contacts at E-Tech", undefined, 60);
  pairs([...(pr.lead ? [["Project lead", pr.lead] as [string, string]] : []), ["Support", SUPPORT_EMAIL]]);

  if (system) {
    // Installed equipment, by site, with each site's photos beside it (landscape: wide tables) ----
    section("Installed equipment", "landscape");
    para("Every device installed, by site, with its as-installed photos. Camera and system logins are not included in this pack; ask E-Tech support if you need them.", { muted: true, size: 9 });
    const cols: Col[] = [
      { header: "Device", width: 15, keep: true }, { header: "Location", width: 11 }, { header: "Type", width: 8 }, { header: "Make", width: 9 }, { header: "Model", width: 11 },
      { header: "Serial", width: 11 }, { header: "MAC", width: 11 }, { header: "IP", width: 8 }, { header: "Installed", width: 8 }, { header: "Warranty ends", width: 8 },
    ];
    const per = 5, gap = 10, cap = 26;
    const cw = (width() - gap * (per - 1)) / per, ch = cw * 0.75;
    for (const s of sites) {
      // A site's heading, table and photos stay together on one page when they fit on one.
      const photoCount = s.devices.reduce((n, d) => n + d.photos.filter((u) => photos.has(u)).length, 0);
      const est = 40 + (s.devices.length + 1) * 17 + (photoCount ? 21 + Math.ceil(photoCount / per) * (ch + cap + 4) : 0);
      if (doc.y + est > bottom() && top() + est <= bottom() && doc.y > top() + 60) newPage("landscape");
      sub(s.name, plural(s.devices.length, "device"), 90);
      table(cols, s.devices.map((d) => [d.name, d.location, d.type, d.make, d.model, d.serial, d.mac, d.ip, fmtDay(d.installedOn), fmtDay(d.warrantyEnds)]), 7.5, 0.6);
      // The site's photos, captioned with the device and its location. None: no photo area at all.
      const items = s.devices.flatMap((d) => d.photos.filter((u) => photos.has(u)).map((u) => ({ d, u })));
      if (items.length) {
        if (doc.y + 16 + ch + cap > bottom()) newPage("landscape");
        doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(`AS-INSTALLED PHOTOS · ${s.name.toUpperCase()}`, left(), doc.y, { characterSpacing: 1, width: width() });
        doc.y += 5;
        for (let i = 0; i < items.length; i += per) {
          if (doc.y + ch + cap > bottom()) newPage("landscape");
          const y = doc.y;
          items.slice(i, i + per).forEach(({ d, u }, j) => {
            const x = left() + j * (cw + gap);
            doc.save().rect(x, y, cw, ch).fill("#F3F4F6").restore();
            doc.image(photos.get(u)!, x, y, { fit: [cw, ch], align: "center", valign: "center" });
            doc.font("Helvetica-Bold").fontSize(7.5).fillColor(INK).text(d.name, x, y + ch + 4, { width: cw, lineBreak: false, ellipsis: true });
            if (d.location) doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(d.location, x, y + ch + 14, { width: cw, lineBreak: false, ellipsis: true });
          });
          doc.x = left(); doc.y = y + ch + cap + 4;
        }
        doc.moveDown(0.8);
      } else {
        doc.moveDown(0.4);
      }
    }

    // Warranty schedule ----------------------------------------------------------------------------
    const warranties = sites.flatMap((s) => s.devices.filter((d) => d.warrantyEnds).map((d) => ({ s, d }))).sort((a, b) => a.d.warrantyEnds!.localeCompare(b.d.warrantyEnds!) || a.d.name.localeCompare(b.d.name));
    if (warranties.length) {
      section("Warranty schedule");
      para("Every warranty recorded for this system, soonest to end first.", { muted: true, size: 9 });
      table([{ header: "Warranty ends", width: 15, keep: true }, { header: "Device", width: 22, keep: true }, { header: "Site", width: 18, keep: true }, { header: "Make and model", width: 24 }, { header: "Serial", width: 21 }],
        warranties.map(({ s, d }) => [fmtDay(d.warrantyEnds), d.name, s.name, [d.make, d.model].filter(Boolean).join(" "), d.serial]), 8.5);
    }

    // Support and service --------------------------------------------------------------------------
    section("Support and service");
    sub("Raising a service request");
    para(`Sign in to CAMS (${cams}) and choose New service request on your dashboard, or open Service Requests. Pick the site and the equipment, describe what's wrong, and add a photo if you can. We'll reply in CAMS and by email.`);
    para(`You can also email ${SUPPORT_EMAIL}.`);
    if (data.sla) {
      sub("Maintenance");
      if (data.sla.running) {
        const months = 12 / data.sla.visitsPerYear;
        para(`Your maintenance SLA includes ${data.sla.visitsPerYear} maintenance visit${data.sla.visitsPerYear === 1 ? "" : "s"} a year${Number.isInteger(months) ? ` (every ${months === 1 ? "month" : `${months} months`})` : ""}${data.sla.start ? `, from ${fmtDay(data.sla.start)}` : ""}${data.sla.end ? ` to ${fmtDay(data.sla.end)}` : ""}. Your next visits are shown in CAMS.`);
      } else {
        para("You don't have a maintenance SLA with us. CAMS shows a recommended next service date for each item of equipment and reminds you by email a week before. To arrange a service, or to ask about a maintenance SLA, raise a service request or email us.");
      }
    }
    if (warranties.length) {
      sub("Warranty");
      para("This system's warranties end on the dates in the Warranty schedule. If something develops a fault, raise a service request in CAMS and we'll check whether it's covered and tell you what happens next.");
    }
  } else {
    // What's in this pack ----------------------------------------------------------------------------
    const files = input.systemFiles || [];
    if (files.length) {
      section("What's in this pack");
      para("Each system installed has its own document, with its devices by site, their as-installed photos, its warranty schedule and how to get support.", { muted: true, size: 9 });
      table([{ header: "Document", width: 40, keep: true }, { header: "Devices", width: 14, align: "right", keep: true }, { header: "Sites", width: 46 }],
        files.map((f) => [f.title, String(f.devices), f.sites.join(", ")]), 9);
    }

    // Change orders (never a cost: title, description, approved date and signed by only) --------
    if (data.changeOrders.length) {
      section("Change orders");
      para("Changes to the original scope that you approved.", { muted: true, size: 9 });
      table([{ header: "Change order", width: 56, rich: true, keep: true }, { header: "Approved", width: 16 }, { header: "Signed by", width: 22 }],
        data.changeOrders.map((c) => [c.description ? `${c.title}\n${c.description}` : c.title, fmtDay(c.approved), c.signedBy]), 8.5);
    }

    // Documents ------------------------------------------------------------------------------------
    if (data.documents.length) {
      section("Documents");
      para("These documents come with this pack. Each one is in the Download all (ZIP) file, in its Documents folder, named with its reference (for example D1).", { muted: true, size: 9 });
      table([{ header: "Ref", width: 8, keep: true }, { header: "Document", width: 64, keep: true }, { header: "Type", width: 14 }, { header: "Size", width: 14, align: "right" }],
        data.documents.map((d, i) => [`D${i + 1}`, d.filename, (path.extname(d.filename).slice(1) || "file").toUpperCase(), d.fileSize ? `${Math.max(1, Math.round(d.fileSize / 1024)).toLocaleString("en-GB")} KB` : ""]), 9);
    }
  }

  // Contents, running header and footer -------------------------------------------------------------
  doc.switchToPage(contentsPage - 1);
  doc.y = top();
  doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text("Contents", left(), doc.y);
  const cy0 = doc.y + 6;
  doc.moveTo(left(), cy0).lineTo(left() + 48, cy0).lineWidth(2.5).strokeColor(BLUE).stroke();
  let cy = cy0 + 24;
  sections.forEach((s, i) => {
    doc.font("Helvetica-Bold").fontSize(11).fillColor(BLUE).text(String(i + 1), left(), cy, { width: 24 });
    doc.font("Helvetica").fontSize(11).fillColor(INK).text(s.title, left() + 26, cy, { lineBreak: false });
    const tEnd = left() + 26 + doc.widthOfString(s.title) + 6;
    const num = String(s.page);
    const nX = left() + width() - doc.widthOfString(num);
    for (let x = tEnd; x < nX - 6; x += 4) doc.circle(x, cy + 8, 0.5).fill("#9CA3AF");
    doc.font("Helvetica").fontSize(11).fillColor(INK).text(num, nX, cy, { lineBreak: false });
    cy += 26;
  });

  const range = doc.bufferedPageRange();
  const running = [pr.name, pr.clientName].filter(Boolean).join(" · ");
  const headRight = `Handover Pack · ${docTitle}`;
  for (let i = 1; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const pw = doc.page.width, ph = doc.page.height;
    const saved = { ...doc.page.margins };
    doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    doc.font("Helvetica-Bold").fontSize(8);
    const hw = Math.min(260, doc.widthOfString(headRight) + 2);
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(running, M, 30, { width: pw - M * 2 - hw - 16, lineBreak: false, ellipsis: true });
    doc.font("Helvetica-Bold").fontSize(8).fillColor(NAVY).text(headRight, pw - M - hw, 30, { width: hw, align: "right", lineBreak: false, ellipsis: true });
    doc.moveTo(M, 44).lineTo(pw - M, 44).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.moveTo(M, ph - 40).lineTo(pw - M, ph - 40).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(pr.isDemo ? "E-Tech Systems · Sample (demo project)" : "E-Tech Systems", M, ph - 32, { width: 240, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, pw - M - 120, ph - 32, { width: 120, align: "right", lineBreak: false });
    doc.page.margins = saved;
  }
  const pages = range.count;
  doc.end();
  return done.then((pdf) => ({ pdf, pages }));
}

// --- Build, store ------------------------------------------------------------------------------

// INT-22: "KFTL - Handover pack - Access control - Warehouse CCTV upgrade - 2026-12-19.pdf" (the
// pack's build date); the ZIP of them all: "KFTL - Handover pack - Warehouse CCTV upgrade - <date>.zip".
export interface PackNaming { client: NameClient; project: string; day: string }
export const packFileName = (n: PackNaming, what: string | "zip") => what === "zip"
  ? buildFileName({ client: n.client, what: "Handover pack", subject: n.project, date: n.day, ext: "zip" })
  : buildFileName({ client: n.client, what: `Handover pack - ${what}`, subject: n.project, date: n.day, ext: "pdf" });

// One PDF of the pack, as stored (handover_packs.files).
export interface PackFile { key: "overview" | SystemKey; title: string; filename: string; url: string; bytes: number; pages: number }

const building = new Set<string>();

export class HandoverError extends Error {}

// Builds (or rebuilds) a project's pack. Returns false when another build is running.
export async function buildHandoverPack(projectId: string, opts: { by?: string } = {}): Promise<boolean> {
  if (building.has(projectId)) return false;
  building.add(projectId);
  try {
    const data = await loadPackData(projectId);
    if (!data) throw new HandoverError("Project not found");
    const fingerprint = fingerprintOf(data);
    const allPhotos = [...new Set(data.sites.flatMap((s) => s.devices.flatMap((d) => d.photos)))];
    const maxPx = allPhotos.length > 80 ? 800 : 1000;
    // Only photos that can be read and shown make it in (no empty boxes for the rest).
    const small = new Map<string, Buffer>();
    for (const u of allPhotos) {
      const buf = await readStoredFile(u);
      if (!buf) continue;
      const c = await compressPhoto(buf, maxPx);
      if (c) small.set(u, c);
    }
    const camsUrl = camsPublicUrl();
    const clientLogo = await clientReportLogo(data.project.clientId);
    const groups = systemGroups(data);

    const rendered: { key: PackFile["key"]; title: string; pdf: Buffer; pages: number }[] = [];
    for (const g of groups) {
      const r = await renderPdf({ data, system: { key: g.key, title: g.title }, sites: g.sites, photos: small, clientLogo, cams: camsUrl });
      rendered.push({ key: g.key, title: g.title, ...r });
    }
    const overview = await renderPdf({
      data, system: null, sites: data.sites, photos: small, clientLogo, cams: camsUrl,
      systemFiles: groups.map((g) => ({ title: g.title, devices: g.sites.reduce((n, s) => n + s.devices.length, 0), sites: g.sites.map((s) => s.name) })),
    });
    rendered.unshift({ key: "overview", title: "Project overview", ...overview });

    // The ZIP: every PDF and the included documents (they keep their own names, after the D1, D2
    // the pack refers to them by). No photo files (they're in the PDFs).
    const naming: PackNaming = { client: { code: data.project.clientCode, name: data.project.clientName, demo: data.project.isDemo }, project: data.project.name, day: jamaicaDay() };
    const zip = new JSZip();
    for (const r of rendered) zip.file(packFileName(naming, r.title), r.pdf);
    for (const [i, d] of data.documents.entries()) {
      const buf = await readStoredFile(d.fileUrl);
      if (buf) zip.file(`Documents/D${i + 1} - ${cleanNamePart(d.filename) || "File"}`, buf);
    }
    const zipBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });

    const target = { projectId, folder: "Close-out" as const };
    const files: PackFile[] = [];
    for (const r of rendered) {
      const filename = packFileName(naming, r.title);
      const saved = await saveGeneratedFile(r.pdf, filename, target);
      files.push({ key: r.key, title: r.title, filename, url: saved.url, bytes: r.pdf.length, pages: r.pages });
    }
    const savedZip = await saveGeneratedFile(zipBuf, packFileName(naming, "zip"), target);
    const pdfBytes = files.reduce((n, f) => n + f.bytes, 0);
    const pages = files.reduce((n, f) => n + f.pages, 0);
    const photosUsed = data.sites.reduce((n, s) => n + s.devices.reduce((m, d) => m + d.photos.filter((u) => small.has(u)).length, 0), 0);
    const old = (await pool.query(`SELECT pdf_url, zip_url, files FROM handover_packs WHERE project_id = $1`, [projectId])).rows[0];
    await pool.query(
      `INSERT INTO handover_packs (project_id, fingerprint, pdf_url, zip_url, pdf_bytes, zip_bytes, pages, photos, files, built_at, first_built_at, built_by, build_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW(), $10, NULL)
       ON CONFLICT (project_id) DO UPDATE SET fingerprint = $2, pdf_url = $3, zip_url = $4, pdf_bytes = $5, zip_bytes = $6, pages = $7, photos = $8, files = $9,
         built_at = NOW(), first_built_at = COALESCE(handover_packs.first_built_at, NOW()), built_by = $10, build_error = NULL`,
      [projectId, fingerprint, files[0].url, savedZip.url, pdfBytes, zipBuf.length, pages, photosUsed, JSON.stringify(files), opts.by || "Operations Center"]
    );
    if (old) {
      const oldUrls = new Set<string>([old.pdf_url, old.zip_url, ...(Array.isArray(old.files) ? old.files.map((f: PackFile) => f?.url) : [])].filter((u): u is string => typeof u === "string" && !!u));
      for (const u of oldUrls) await deleteStoredFile(u).catch(() => {});
    }
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Handover pack', $2, $3)`, [
      projectId, `${old?.pdf_url ? "Handover pack rebuilt" : "Handover pack built"}: ${files.length} PDFs (${files.map((f) => f.title).join(", ")}), ${pages} pages, ${(pdfBytes / 1048576).toFixed(1)} MB of PDFs, ${(zipBuf.length / 1048576).toFixed(1)} MB ZIP.`, opts.by || "Operations Center",
    ]);
    await queueReadyEmail(projectId);
    return true;
  } catch (err) {
    await pool.query(`UPDATE handover_packs SET build_error = $2 WHERE project_id = $1`, [projectId, err instanceof Error ? err.message.slice(0, 500) : "Build failed"]).catch(() => {});
    throw err;
  } finally {
    building.delete(projectId);
  }
}

export const isBuilding = (projectId: string) => building.has(projectId);

// --- Status, release, email --------------------------------------------------------------------

export interface HandoverStatus {
  complete: boolean; isDemo: boolean; auto: boolean; building: boolean; exists: boolean; released: boolean;
  builtAt: string | null; firstBuiltAt: string | null; pages: number | null; pdfBytes: number | null; zipBytes: number | null; photos: number | null;
  error: string | null; stale: boolean; emailedAt: string | null;
  // INT-19: the pack's PDFs (Project overview first, then one per system).
  files: { key: string; title: string; pages: number; bytes: number }[];
}

// The pack's PDFs as stored; a pack from before INT-19 has its single PDF as the overview.
function packFiles(h: { files?: unknown; pdf_url?: string | null; pdf_bytes?: number | null; pages?: number | null } | null | undefined): PackFile[] {
  if (!h) return [];
  if (Array.isArray(h.files) && h.files.length) return (h.files as PackFile[]).filter((f) => f && typeof f.url === "string");
  return h.pdf_url ? [{ key: "overview", title: "Project overview", filename: "", url: h.pdf_url, bytes: Number(h.pdf_bytes) || 0, pages: Number(h.pages) || 0 }] : [];
}
const fileSummary = (files: PackFile[]) => files.map((f) => ({ key: f.key, title: f.title, pages: f.pages, bytes: f.bytes }));

export async function handoverStatus(projectId: string): Promise<HandoverStatus | null> {
  const r = (await pool.query(
    `SELECT p.project_stage, p.completed_at, p.is_demo, c.is_demo AS client_demo, h.* , h.project_id AS has_pack
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN handover_packs h ON h.project_id = p.id WHERE p.id::text = $1 AND p.deleted_at IS NULL`, [projectId])).rows[0];
  if (!r) return null;
  const isDemo = !!(r.is_demo || r.client_demo);
  let stale = false;
  if (r.has_pack && r.project_stage === "complete") { const d = await loadPackData(projectId); stale = !!d && fingerprintOf(d) !== r.fingerprint; }
  return {
    complete: r.project_stage === "complete", isDemo, auto: !isDemo && !!r.completed_at && (await autoSince()) <= new Date(r.completed_at),
    building: building.has(projectId), exists: !!r.has_pack && !!r.pdf_url, released: r.has_pack ? r.released !== false : true,
    builtAt: r.built_at ? new Date(r.built_at).toISOString() : null, firstBuiltAt: r.first_built_at ? new Date(r.first_built_at).toISOString() : null,
    pages: r.pages ?? null, pdfBytes: r.pdf_bytes ?? null, zipBytes: r.zip_bytes ?? null, photos: r.photos ?? null,
    error: r.build_error || null, stale, emailedAt: r.emailed_at ? new Date(r.emailed_at).toISOString() : null,
    files: r.has_pack ? fileSummary(packFiles(r)) : [],
  };
}

export async function setHandoverReleased(projectId: string, released: boolean): Promise<boolean> {
  const r = await pool.query(
    `INSERT INTO handover_packs (project_id, released) VALUES ($1, $2) ON CONFLICT (project_id) DO UPDATE SET released = $2 RETURNING project_id`, [projectId, released]);
  if (released) await queueReadyEmail(projectId);
  return (r.rowCount ?? 0) > 0;
}

// Projects completed from this time on are built automatically (set the first time this runs).
let autoSinceCache: Date | null = null;
async function autoSince(): Promise<Date> {
  if (autoSinceCache) return autoSinceCache;
  await pool.query(`INSERT INTO app_settings (key, value) VALUES ('int14_handover_auto_since', to_jsonb(NOW()::text)) ON CONFLICT (key) DO NOTHING`);
  const v = (await pool.query(`SELECT value FROM app_settings WHERE key = 'int14_handover_auto_since'`)).rows[0]?.value;
  autoSinceCache = new Date(typeof v === "string" ? v : String(v));
  return autoSinceCache;
}

// One "ready" email per project, once it's built and released: not for demo projects, and not for
// projects that were already complete before handover packs (built on request).
async function queueReadyEmail(projectId: string): Promise<void> {
  const since = await autoSince();
  const r = (await pool.query(
    `UPDATE handover_packs h SET emailed_at = NOW() FROM projects p LEFT JOIN clients c ON c.id = p.client_id
     WHERE h.project_id = $1 AND p.id = h.project_id AND h.pdf_url IS NOT NULL AND h.released AND h.emailed_at IS NULL
       AND p.project_stage = 'complete' AND p.completed_at >= $2 AND NOT COALESCE(p.is_demo, FALSE) AND NOT COALESCE(c.is_demo, FALSE) AND c.cams_client_id IS NOT NULL
     RETURNING h.project_id`, [projectId, since])).rows;
  if (r.length) queueCams("handover-ready", projectId, "Operations Center");
}

registerCamsSender("handover-ready", async (ref, actor) => {
  const p = (await pool.query(
    `SELECT p.id, p.name, p.is_demo, p.deleted_at, p.project_stage, c.cams_client_id, c.is_demo AS client_demo, h.released, h.pdf_url
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN handover_packs h ON h.project_id = p.id WHERE p.id::text = $1`, [ref])).rows[0];
  if (!p || p.is_demo || p.client_demo || p.deleted_at || !p.cams_client_id || !p.released || !p.pdf_url || p.project_stage !== "complete") return;
  const r = await cams<{ sentTo?: string[] }>("POST", "/client-notices", { client_id: p.cams_client_id, kind: "handover-ready", project_name: p.name, title: p.name }, actor);
  const to = Array.isArray(r?.sentTo) ? r.sentTo : [];
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Client notice', $2, 'Operations Center')`, [
    p.id, to.length ? `"Your handover pack is ready" emailed to the client (${to.join(", ")}) via CAMS.` : `"Your handover pack is ready" wasn't emailed: nobody at the client gets these emails.`,
  ]);
});

// --- Automatic builds --------------------------------------------------------------------------
// Complete projects (not demo) completed since packs were added: built when there's none, rebuilt
// when the contents changed. One at a time.

export async function checkHandoverPacks(): Promise<number> {
  let built = 0;
  try {
    const since = await autoSince();
    const rows = (await pool.query(
      `SELECT p.id, h.fingerprint FROM projects p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN handover_packs h ON h.project_id = p.id
       WHERE p.deleted_at IS NULL AND p.project_stage = 'complete'
         AND ((p.completed_at >= $1 AND NOT COALESCE(p.is_demo, FALSE) AND NOT COALESCE(c.is_demo, FALSE))
           -- A pack that already exists is kept up to date too (e.g. rebuilt after a change to how packs look).
           OR h.pdf_url IS NOT NULL)
       ORDER BY p.completed_at`, [since])).rows;
    for (const r of rows) {
      const d = await loadPackData(r.id);
      if (!d || fingerprintOf(d) === r.fingerprint) continue;
      try { if (await buildHandoverPack(r.id)) built++; }
      catch (err) { console.error(`[handover] Build failed for project ${r.id}:`, err instanceof Error ? err.message : err); }
    }
  } catch (err) {
    console.error("[handover] Check failed:", err);
  }
  return built;
}

export function startHandoverPacks(): void {
  // Marks when automatic packs began (first start only), before any project can complete.
  void autoSince().catch((err) => console.error("[handover] Couldn't record the start date:", err));
  setTimeout(() => { void checkHandoverPacks(); }, 90_000);
  setInterval(() => { void checkHandoverPacks(); }, 5 * 60 * 1000);
}

// For the keyed CAMS routes: a released, built pack (null otherwise), with the CAMS sites it covers
// so CAMS can limit a client user (all the pack's sites must be theirs).
export async function clientHandover(projectId: string): Promise<{ builtAt: string; updated: boolean; pages: number; pdfBytes: number; zipBytes: number; files: { key: string; title: string; pages: number; bytes: number }[]; camsZoneIds: number[]; allSitesLinked: boolean } | null> {
  const h = (await pool.query(`SELECT * FROM handover_packs WHERE project_id::text = $1 AND released AND pdf_url IS NOT NULL`, [projectId])).rows[0];
  if (!h) return null;
  const sites = (await pool.query(
    `SELECT DISTINCT s.cams_zone_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN client_sites s ON s.id = z.site_id
     WHERE z.project_id = $1 AND d.status = 'complete' AND NOT COALESCE(z.is_quick_support, FALSE)`, [h.project_id])).rows;
  return {
    builtAt: new Date(h.built_at).toISOString(), updated: !!h.first_built_at && new Date(h.built_at).getTime() - new Date(h.first_built_at).getTime() > 60_000,
    pages: h.pages, pdfBytes: h.pdf_bytes, zipBytes: h.zip_bytes, files: fileSummary(packFiles(h)),
    camsZoneIds: sites.map((s) => s.cams_zone_id).filter((z) => z != null), allSitesLinked: sites.every((s) => s.cams_zone_id != null),
  };
}

// One of the pack's files: a PDF by its key ("overview" when none is given), or the ZIP of them all.
export async function handoverFileUrl(projectId: string, kind: "pdf" | "zip", releasedOnly: boolean, fileKey?: string | null): Promise<{ url: string; filename: string } | null> {
  const h = (await pool.query(
    `SELECT h.pdf_url, h.zip_url, h.pdf_bytes, h.pages, h.files, h.built_at, p.name, p.is_demo, c.code, COALESCE(c.name, p.client) AS client_name, COALESCE(c.is_demo, FALSE) AS client_demo
     FROM handover_packs h JOIN projects p ON p.id = h.project_id LEFT JOIN clients c ON c.id = p.client_id
     WHERE h.project_id::text = $1 ${releasedOnly ? "AND h.released" : ""}`, [projectId])).rows[0];
  if (!h) return null;
  // Named by the rule at download time (packs built before INT-22 had other names).
  const naming: PackNaming = { client: { code: h.code, name: h.client_name, demo: !!(h.is_demo || h.client_demo) }, project: h.name, day: jamaicaDay(h.built_at ? new Date(h.built_at) : new Date()) };
  if (kind === "zip") return h.zip_url ? { url: h.zip_url, filename: packFileName(naming, "zip") } : null;
  const files = packFiles(h);
  const f = files.find((x) => x.key === (fileKey || "overview"));
  return f ? { url: f.url, filename: packFileName(naming, f.title) } : null;
}
