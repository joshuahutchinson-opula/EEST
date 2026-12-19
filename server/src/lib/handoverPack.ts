import crypto from "crypto";
import path from "path";
import PDFDocument from "pdfkit";
import JSZip from "jszip";
import sharp from "sharp";
import pool from "../db";
import { LOGO_FULL_COLOR, BRAND_COLORS } from "./branding";
import { clientReportLogo } from "./clientLogos";
import { fmtMoney } from "./money";
import { siteLabel } from "./installSites";
import { deleteStoredFile, readStoredFile, saveGeneratedFile } from "./storage";
import { slaRunning, ymd } from "./sla";
import { queueCams, registerCamsSender } from "./camsSync";
import { cams } from "./cams";

// INT-14: the Handover Pack for a completed project — a client-facing PDF and a ZIP (the photos at
// full size and the documents staff marked "Include in handover"). Everything in it is picked field
// by field: never money (except a change order whose cost was shown to the client, EEST-020),
// internal files, suppliers, orders, notes, camera logins or contractor names.
//
// Built automatically when a project becomes Complete and rebuilt when what's in it changes (a
// fingerprint of the contents is compared every few minutes); demo projects only when an admin asks.
// Projects already complete when this was added are built on request only. Released to the client
// (CAMS) by default; the client's contact gets one "ready" email (through CAMS, with their email
// settings), never for demo projects.

const SUPPORT_EMAIL = "support@e-techsystemsja.com";
const TZ = "America/Jamaica";
// Bump to rebuild every pack after a change to how they look.
const PACK_VERSION = 1;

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

// --- The contents ---------------------------------------------------------------------------

interface PackDevice {
  id: string; name: string; type: string; system: string; make: string; model: string; serial: string; mac: string; ip: string;
  location: string; installedOn: string | null; warrantyEnds: string | null; photos: string[];
}
interface PackSite { name: string; camsZoneId: number | null; devices: PackDevice[] }
interface PackData {
  project: { id: string; name: string; isDemo: boolean; clientId: string | null; clientCode: string; clientName: string; lead: string; started: string | null; installFrom: string | null; installTo: string | null; completed: string | null };
  sites: PackSite[];
  changeOrders: { title: string; description: string; approved: string | null; signedBy: string; cost: number | null }[];
  documents: { id: string; filename: string; fileUrl: string; fileType: string; fileSize: number }[];
  sla: { running: boolean; visitsPerYear: number; start: string | null; end: string | null } | null;
  logosAt: string | null;
}

const TYPE_LABELS: Record<string, string> = { camera: "Camera", nvr: "NVR", door: "Door", reader: "Reader", controller: "Controller", switch: "Switch", other: "Other" };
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
              ${siteLabel("z")} AS site, s.cams_zone_id, z.sort_order, pa.system AS asset_system, dv.system AS lib_system, dv.manufacturer, dv.model
       FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
       LEFT JOIN client_sites s ON s.id = z.site_id
       LEFT JOIN project_assets pa ON pa.id = d.project_asset_id
       LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref
       WHERE z.project_id = $1 AND d.status = 'complete' AND NOT COALESCE(z.is_quick_support, FALSE)
       ORDER BY z.sort_order, z.name, d.name, d.id`, [p.id]),
    pool.query(
      `SELECT co.title, co.description, co.client_cost_shown, co.client_cost_seen, a.signer_name, a.approved_at, co.updated_at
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
      id: d.id, name: d.name || "", type: label(d.type), system: String(d.asset_system || d.lib_system || label(d.type) || "Other"),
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
      cost: c.client_cost_shown && c.client_cost_seen != null ? Number(c.client_cost_seen) : null,
    })),
    documents: docs.rows.map((d) => ({ id: d.id, filename: d.filename, fileUrl: d.file_url, fileType: d.file_type || "", fileSize: Number(d.file_size) || 0 })),
    sla,
    logosAt: p.logos_updated_at ? new Date(p.logos_updated_at).toISOString() : null,
  };
}

const fingerprintOf = (d: PackData) => crypto.createHash("sha256").update(JSON.stringify({ v: PACK_VERSION, d })).digest("hex");

// --- Photos ------------------------------------------------------------------------------------
// Sharp but small: at most 1400 px (1100 px for big packs), JPEG quality 72, turned upright.

async function compressPhoto(buf: Buffer, maxPx: number): Promise<Buffer | null> {
  try {
    return await sharp(buf, { failOn: "none" }).rotate().resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
  } catch { return null; }
}

// --- The PDF -----------------------------------------------------------------------------------

const NAVY = `#${BRAND_COLORS.navy}`;
const BLUE = `#${BRAND_COLORS.lightBlue}`;
const INK = "#1F2937";
const MUTED = "#6B7280";
const RULE = "#E5E7EB";
const STRIPE = "#F4F7FB";
const M = 54; // margins

type Doc = InstanceType<typeof PDFDocument>;
// rich: a cell's first line in bold and the rest (a description) muted below it.
interface Col { header: string; width: number; align?: "left" | "right" | "center"; rich?: boolean }

function renderPdf(data: PackData, photos: Map<string, Buffer>, clientLogo: Buffer | null, cams: string | null): Promise<{ pdf: Buffer; pages: number }> {
  const doc: Doc = new PDFDocument({ size: "A4", margin: M, bufferPages: true, autoFirstPage: false, info: { Title: `Handover Pack: ${data.project.name}`, Author: "E-Tech Systems", Subject: data.project.clientName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const pr = data.project;
  const allDevices = data.sites.flatMap((s) => s.devices);
  const left = () => doc.page.margins.left;
  const width = () => doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const top = () => doc.page.margins.top + 18; // below the running header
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
    if (doc.y + need > bottom()) newPage(doc.page.width > doc.page.height ? "landscape" : "portrait");
    doc.font("Helvetica-Bold").fontSize(12).fillColor(NAVY).text(title, left(), doc.y, { width: width(), continued: !!note });
    if (note) doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`   ${note}`);
    doc.moveDown(0.4);
  };
  const para = (text: string, opts: { muted?: boolean; size?: number; bold?: boolean; gap?: number } = {}) => {
    doc.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(opts.size ?? 10).fillColor(opts.muted ? MUTED : INK);
    const h = doc.heightOfString(text, { width: width(), lineGap: 2 });
    if (doc.y + h > bottom()) newPage(doc.page.width > doc.page.height ? "landscape" : "portrait");
    doc.text(text, left(), doc.y, { width: width(), lineGap: 2 });
    doc.moveDown(opts.gap ?? 0.6);
  };

  // A table: the header repeats on every page and a row never splits across pages.
  const table = (cols: Col[], rows: string[][], size = 8.5) => {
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
    const layout = doc.page.width > doc.page.height ? "landscape" : "portrait";
    if (doc.y + rowH(head, true) + (rows[0] ? rowH(rows[0], false) : 0) > bottom()) newPage(layout);
    draw(head, "head", false);
    rows.forEach((r, i) => {
      if (doc.y + rowH(r, false) > bottom()) { newPage(layout); draw(head, "head", false); }
      draw(r, "row", i % 2 === 1);
    });
    doc.moveDown(1);
  };

  // 1. Cover -------------------------------------------------------------------------------------
  doc.addPage({ size: "A4", layout: "portrait", margin: M });
  const W = doc.page.width, H = doc.page.height;
  doc.rect(0, 0, W, 8).fill(BLUE);
  if (LOGO_FULL_COLOR) doc.image(LOGO_FULL_COLOR, M, 56, { fit: [170, 66] });
  if (clientLogo) { try { doc.image(clientLogo, W - M - 170, 56, { fit: [170, 66], align: "right", valign: "center" }); } catch { /* not a usable image: left out */ } }
  doc.font("Helvetica-Bold").fontSize(11).fillColor(BLUE).text("HANDOVER PACK", M, 250, { characterSpacing: 3 });
  doc.moveDown(0.4).font("Helvetica-Bold").fontSize(30).fillColor(NAVY).text(pr.name, M, doc.y, { width: W - M * 2, lineGap: 2 });
  doc.moveDown(0.5).font("Helvetica").fontSize(14).fillColor(INK).text([pr.clientName, pr.clientCode && pr.clientCode !== pr.clientName ? `(${pr.clientCode})` : ""].filter(Boolean).join(" "), M, doc.y, { width: W - M * 2 });
  const siteNames = data.sites.map((s) => s.name);
  const facts: [string, string][] = [
    ...(siteNames.length ? [[siteNames.length === 1 ? "Site" : "Sites", siteNames.join(", ")] as [string, string]] : []),
    ...(pr.completed ? [["Completed", fmtDay(pr.completed)] as [string, string]] : []),
  ];
  let fy = doc.y + 34;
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

  // 2. Summary -----------------------------------------------------------------------------------
  section("Summary");
  const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  para(`This pack records what E-Tech Systems installed for ${pr.clientName || "you"}${siteNames.length ? ` at ${andList(siteNames)}` : ""}${pr.completed ? `, handed over on ${fmtDay(pr.completed)}` : ""}. Keep it with your site records.`);
  // Key figures.
  const photoCount = allDevices.reduce((s, d) => s + d.photos.filter((u) => photos.has(u)).length, 0);
  const tiles: [string, string][] = [["Devices installed", String(allDevices.length)], [siteNames.length === 1 ? "Site" : "Sites", String(siteNames.length)], ...(allDevices.some((d) => d.warrantyEnds) ? [["Warranties listed", String(allDevices.filter((d) => d.warrantyEnds).length)] as [string, string]] : []), ...(photoCount ? [["Photos", String(photoCount)] as [string, string]] : [])];
  const tw = (width() - 10 * (tiles.length - 1)) / tiles.length;
  const ty = doc.y + 4;
  tiles.forEach(([k, v], i) => {
    const x = left() + i * (tw + 10);
    doc.roundedRect(x, ty, tw, 58, 6).fill(STRIPE);
    doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text(v, x + 12, ty + 10, { width: tw - 24 });
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(k, x + 12, ty + 37, { width: tw - 24 });
  });
  doc.x = left(); doc.y = ty + 78;
  if (allDevices.length) {
    sub("What was installed");
    const systems = [...new Set(allDevices.map((d) => d.system))].sort();
    if (data.sites.length <= 4) {
      const cols: Col[] = [{ header: "System", width: 30 }, ...data.sites.map((s) => ({ header: s.name, width: 52 / data.sites.length, align: "right" as const })), { header: "Total", width: 18, align: "right" }];
      table(cols, systems.map((sys) => [sys, ...data.sites.map((s) => String(s.devices.filter((d) => d.system === sys).length || "")), String(allDevices.filter((d) => d.system === sys).length)]), 9);
    } else {
      table([{ header: "System", width: 40 }, { header: "Site", width: 40 }, { header: "Devices", width: 20, align: "right" }],
        systems.flatMap((sys) => data.sites.filter((s) => s.devices.some((d) => d.system === sys)).map((s) => [sys, s.name, String(s.devices.filter((d) => d.system === sys).length)])), 9);
    }
  }
  const dates: [string, string][] = [
    ...(pr.started ? [["Project started", fmtDay(pr.started)] as [string, string]] : []),
    ...(pr.installFrom ? [["Installation", pr.installTo && pr.installTo !== pr.installFrom ? `${fmtDay(pr.installFrom)} to ${fmtDay(pr.installTo)}` : fmtDay(pr.installFrom)] as [string, string]] : []),
    ...(pr.completed ? [["Completed", fmtDay(pr.completed)] as [string, string]] : []),
  ];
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
  if (dates.length) { sub("Key dates", undefined, 40 + dates.length * 18); pairs(dates); }
  sub("Your contacts at E-Tech", undefined, 60);
  pairs([...(pr.lead ? [["Project lead", pr.lead] as [string, string]] : []), ["Support", SUPPORT_EMAIL]]);

  // 3. Installed equipment, by site (landscape: wide tables) ---------------------------------------
  if (allDevices.length) {
    section("Installed equipment", "landscape");
    para("Every device installed, by site. Camera and system logins are not included in this pack; ask E-Tech support if you need them.", { muted: true, size: 9 });
    const cols: Col[] = [
      { header: "Device", width: 15 }, { header: "Location", width: 11 }, { header: "Type", width: 8 }, { header: "Make", width: 9 }, { header: "Model", width: 11 },
      { header: "Serial", width: 11 }, { header: "MAC", width: 11 }, { header: "IP", width: 8 }, { header: "Installed", width: 8 }, { header: "Warranty ends", width: 8 },
    ];
    for (const s of data.sites) {
      sub(s.name, `${s.devices.length} device${s.devices.length === 1 ? "" : "s"}`, 90);
      table(cols, s.devices.map((d) => [d.name, d.location, d.type, d.make, d.model, d.serial, d.mac, d.ip, fmtDay(d.installedOn), fmtDay(d.warrantyEnds)]), 7.5);
    }
  }

  // 4. As-installed photos -----------------------------------------------------------------------
  const photoSites = data.sites.map((s) => ({ name: s.name, items: s.devices.flatMap((d) => d.photos.filter((u) => photos.has(u)).map((u) => ({ d, u }))) })).filter((s) => s.items.length);
  if (photoSites.length) {
    section("As-installed photos");
    const per = 3, gap = 12;
    for (const s of photoSites) {
      const cw = (width() - gap * (per - 1)) / per, ch = cw * 0.75, cap = 30;
      sub(s.name, `${s.items.length} photo${s.items.length === 1 ? "" : "s"}`, ch + cap + 40);
      for (let i = 0; i < s.items.length; i += per) {
        if (doc.y + ch + cap > bottom()) newPage();
        const y = doc.y;
        s.items.slice(i, i + per).forEach(({ d, u }, j) => {
          const x = left() + j * (cw + gap);
          doc.rect(x, y, cw, ch).fill("#F3F4F6");
          try { doc.image(photos.get(u)!, x, y, { fit: [cw, ch], align: "center", valign: "center" }); } catch { /* unreadable: the grey box stays */ }
          doc.font("Helvetica-Bold").fontSize(8).fillColor(INK).text(d.name, x, y + ch + 4, { width: cw, lineBreak: false, ellipsis: true });
          if (d.location) doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(d.location, x, y + ch + 15, { width: cw, lineBreak: false, ellipsis: true });
        });
        doc.x = left(); doc.y = y + ch + cap + 6;
      }
      doc.moveDown(0.6);
    }
  }

  // 5. Warranty schedule -------------------------------------------------------------------------
  const warranties = data.sites.flatMap((s) => s.devices.filter((d) => d.warrantyEnds).map((d) => ({ s, d }))).sort((a, b) => a.d.warrantyEnds!.localeCompare(b.d.warrantyEnds!) || a.d.name.localeCompare(b.d.name));
  if (warranties.length) {
    section("Warranty schedule");
    para("Every warranty recorded for this installation, soonest to end first.", { muted: true, size: 9 });
    table([{ header: "Warranty ends", width: 15 }, { header: "Device", width: 22 }, { header: "Site", width: 18 }, { header: "Make and model", width: 24 }, { header: "Serial", width: 21 }],
      warranties.map(({ s, d }) => [fmtDay(d.warrantyEnds), d.name, s.name, [d.make, d.model].filter(Boolean).join(" "), d.serial]), 8.5);
  }

  // 6. Change orders -----------------------------------------------------------------------------
  if (data.changeOrders.length) {
    section("Change orders");
    para("Changes to the original scope that you approved.", { muted: true, size: 9 });
    const withCost = data.changeOrders.some((c) => c.cost !== null);
    table([{ header: "Change order", width: withCost ? 46 : 56, rich: true }, { header: "Approved", width: 16 }, { header: "Signed by", width: 22 }, ...(withCost ? [{ header: "Cost", width: 16, align: "right" as const }] : [])],
      data.changeOrders.map((c) => [c.description ? `${c.title}\n${c.description}` : c.title, fmtDay(c.approved), c.signedBy, ...(withCost ? [c.cost !== null ? fmtMoney(c.cost) : ""] : [])]), 8.5);
  }

  // 7. Documents ---------------------------------------------------------------------------------
  if (data.documents.length) {
    section("Documents");
    para("These documents come with this pack. Each one is in the photos and documents download (ZIP), in its Documents folder, named with its reference (for example D1).", { muted: true, size: 9 });
    table([{ header: "Ref", width: 8 }, { header: "Document", width: 64 }, { header: "Type", width: 14 }, { header: "Size", width: 14, align: "right" }],
      data.documents.map((d, i) => [`D${i + 1}`, d.filename, (path.extname(d.filename).slice(1) || "file").toUpperCase(), d.fileSize ? `${Math.max(1, Math.round(d.fileSize / 1024)).toLocaleString("en-GB")} KB` : ""]), 9);
  }

  // 8. Support and service -----------------------------------------------------------------------
  section("Support and service");
  sub("Raising a service request");
  para(`Sign in to CAMS${cams ? ` (${cams})` : ""} and choose New service request on your dashboard, or open Service Requests. Pick the site and the equipment, describe what's wrong, and add a photo if you can. We'll reply in CAMS and by email.`);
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
    para("The equipment's warranties end on the dates in the Warranty schedule. If something develops a fault, raise a service request in CAMS and we'll check whether it's covered and tell you what happens next.");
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
  for (let i = 1; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const pw = doc.page.width, ph = doc.page.height;
    const saved = { ...doc.page.margins };
    doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(running, M, 30, { width: pw - M * 2 - 120, lineBreak: false, ellipsis: true });
    doc.font("Helvetica-Bold").fontSize(8).fillColor(NAVY).text("Handover Pack", pw - M - 120, 30, { width: 120, align: "right", lineBreak: false });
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

const safe = (s: string) => String(s || "").replace(/[\\/:*?"<>|#%~&{}]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 100) || "File";
export const packFileName = (projectName: string, kind: "pdf" | "zip") => kind === "pdf" ? `Handover Pack - ${safe(projectName)}.pdf` : `Handover Pack - ${safe(projectName)} - photos and documents.zip`;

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
    const maxPx = allPhotos.length > 80 ? 1100 : 1400;
    const originals = new Map<string, Buffer>();
    const small = new Map<string, Buffer>();
    for (const u of allPhotos) {
      const buf = await readStoredFile(u);
      if (!buf) continue;
      originals.set(u, buf);
      const c = await compressPhoto(buf, maxPx);
      if (c) small.set(u, c);
    }
    const camsUrl = (process.env.CAMS_APP_URL || process.env.CAMS_API_URL || "").replace(/\/+$/, "").replace(/\/api$/, "") || null;
    const { pdf, pages } = await renderPdf(data, small, await clientReportLogo(data.project.clientId), camsUrl);

    const zip = new JSZip();
    zip.file(packFileName(data.project.name, "pdf"), pdf);
    for (const s of data.sites) {
      for (const d of s.devices) {
        d.photos.filter((u) => originals.has(u)).forEach((u, i, list) => {
          const ext = (path.extname(u.split("?")[0]) || ".jpg").toLowerCase();
          zip.file(`Photos/${safe(s.name)}/${safe(d.name || "Device")}${list.length > 1 ? ` (${i + 1})` : ""}${d.location ? ` - ${safe(d.location)}` : ""} [${d.id.slice(0, 4)}]${ext}`, originals.get(u)!);
        });
      }
    }
    for (const [i, d] of data.documents.entries()) {
      const buf = await readStoredFile(d.fileUrl);
      if (buf) zip.file(`Documents/D${i + 1} - ${safe(d.filename)}`, buf);
    }
    const zipBuf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });

    const target = { projectId, folder: "Close-out" as const };
    const savedPdf = await saveGeneratedFile(pdf, packFileName(data.project.name, "pdf"), target);
    const savedZip = await saveGeneratedFile(zipBuf, packFileName(data.project.name, "zip"), target);
    const old = (await pool.query(`SELECT pdf_url, zip_url FROM handover_packs WHERE project_id = $1`, [projectId])).rows[0];
    await pool.query(
      `INSERT INTO handover_packs (project_id, fingerprint, pdf_url, zip_url, pdf_bytes, zip_bytes, pages, photos, built_at, first_built_at, built_by, build_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW(), $9, NULL)
       ON CONFLICT (project_id) DO UPDATE SET fingerprint = $2, pdf_url = $3, zip_url = $4, pdf_bytes = $5, zip_bytes = $6, pages = $7, photos = $8,
         built_at = NOW(), first_built_at = COALESCE(handover_packs.first_built_at, NOW()), built_by = $9, build_error = NULL`,
      [projectId, fingerprint, savedPdf.url, savedZip.url, pdf.length, zipBuf.length, pages, small.size, opts.by || "Operations Center"]
    );
    if (old) { for (const u of [old.pdf_url, old.zip_url]) if (u) await deleteStoredFile(u).catch(() => {}); }
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Handover pack', $2, $3)`, [
      projectId, `${old ? "Handover pack rebuilt" : "Handover pack built"}: ${pages} pages, ${(pdf.length / 1048576).toFixed(1)} MB PDF, ${(zipBuf.length / 1048576).toFixed(1)} MB ZIP.`, opts.by || "Operations Center",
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
}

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
       WHERE p.deleted_at IS NULL AND p.project_stage = 'complete' AND p.completed_at >= $1 AND NOT COALESCE(p.is_demo, FALSE) AND NOT COALESCE(c.is_demo, FALSE)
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
export async function clientHandover(projectId: string): Promise<{ builtAt: string; updated: boolean; pages: number; pdfBytes: number; zipBytes: number; camsZoneIds: number[]; allSitesLinked: boolean } | null> {
  const h = (await pool.query(`SELECT * FROM handover_packs WHERE project_id::text = $1 AND released AND pdf_url IS NOT NULL`, [projectId])).rows[0];
  if (!h) return null;
  const sites = (await pool.query(
    `SELECT DISTINCT s.cams_zone_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN client_sites s ON s.id = z.site_id
     WHERE z.project_id = $1 AND d.status = 'complete' AND NOT COALESCE(z.is_quick_support, FALSE)`, [h.project_id])).rows;
  return {
    builtAt: new Date(h.built_at).toISOString(), updated: !!h.first_built_at && new Date(h.built_at).getTime() - new Date(h.first_built_at).getTime() > 60_000,
    pages: h.pages, pdfBytes: h.pdf_bytes, zipBytes: h.zip_bytes,
    camsZoneIds: sites.map((s) => s.cams_zone_id).filter((z) => z != null), allSitesLinked: sites.every((s) => s.cams_zone_id != null),
  };
}

export async function handoverFileUrl(projectId: string, kind: "pdf" | "zip", releasedOnly: boolean): Promise<{ url: string; filename: string } | null> {
  const h = (await pool.query(
    `SELECT h.pdf_url, h.zip_url, p.name FROM handover_packs h JOIN projects p ON p.id = h.project_id WHERE h.project_id::text = $1 ${releasedOnly ? "AND h.released" : ""}`, [projectId])).rows[0];
  const url = h && (kind === "pdf" ? h.pdf_url : h.zip_url);
  return url ? { url, filename: packFileName(h.name, kind) } : null;
}

