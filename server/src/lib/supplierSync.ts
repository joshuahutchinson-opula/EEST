import fs from "fs";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import pool from "../db";
import { UPLOAD_ROOT } from "./uploads";
import { readFile, readPage, SiteError } from "./supplierFetch";
import {
  absolute, clean, columnsFromSpecs, dedupeSpecs, libraryCategory, links, mainPart, modelKey, parseProductPage, systemFor, textOf,
  type ParsedProduct, type Spec, SPEC_COLUMNS,
} from "./supplierParse";

// EEST-058: the monthly supplier sync. Each supplier's reader collects the products on its site;
// only when that worked does anything change here: new models wait on the "New from suppliers"
// list for an admin, models already in the library get the supplier's photo, specs and links
// (never price, nor anything an admin typed), and models gone from the site for 2 syncs, or marked
// end of sale, are flagged "Possibly discontinued" for an admin to confirm. Nothing is deleted.

export type Supplier = {
  id: string; name: string; website: string | null; method: string; reader: string; pages: string[]; categories: string[];
};
type Collected = { products: ParsedProduct[]; pagesRead: number; pageErrors: string[] };

const LOG = "[eest-058]";
const PRODUCT_REUSE_HOURS = 6 * 24;   // a product page read this week isn't asked for again
const MAX_PRODUCTS = 1500;

// ---------- Readers ----------
const sameSite = (a: string, b: string) => new URL(a).hostname.replace(/^www\./, "") === new URL(b).hostname.replace(/^www\./, "");

// Tries a product page; a page that can't be read is counted, not fatal (unless most of them fail).
async function tryProduct(url: string, out: Collected, read: () => Promise<ParsedProduct | null>) {
  try {
    const p = await read();
    if (p) out.products.push(p);
  } catch (err) {
    if (!(err instanceof SiteError)) throw err;
    out.pageErrors.push(`${url}: ${err.message}`);
  }
}

// Axis: category pages list series; series pages list models; a model page has a spec table.
async function readAxis(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const base = (s.pages[0] || "https://www.axis.com/en-us/products").replace(/\/+$/, "");
  const productLinks = (html: string, url: string) => links(mainPart(html), url).map((l) => l.url.replace(/[?#].*$/, "")).filter((u) => u.startsWith(base + "/axis-"));
  const models = new Set<string>();
  for (const cat of s.categories.length ? s.categories : ["network-cameras"]) {
    const page = await readPage(`${base}/${cat}`, productLinks);
    out.pagesRead++;
    for (const u of page.result) {
      if (!u.endsWith("-series")) { models.add(u); continue; }
      const series = await readPage(u, productLinks);
      out.pagesRead++;
      series.result.filter((m) => !m.endsWith("-series")).forEach((m) => models.add(m));
    }
  }
  for (const url of [...models].slice(0, MAX_PRODUCTS)) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl) => {
        const p = parseProductPage(html, finalUrl);
        // A model page has a spec table or a datasheet; software and accessories pages are skipped.
        if (!p.specs.length && !p.datasheetUrl) return null;
        const code = p.name.match(/^(AXIS\s+[A-Z0-9][A-Z0-9-]*(?:\s+Mk\s+[IVX]+)?)/i)?.[1];
        return { ...p, model: code ? code.replace(/^axis/i, "AXIS") : p.name, manufacturer: "Axis" };
      }, { reuseHours: PRODUCT_REUSE_HOURS });
      out.pagesRead++;
      return page.result;
    });
  }
  return out;
}

// SALTO (a Gatsby site): category and family pages link products; each page's data is published as
// /page-data/<path>/page-data.json, which a product page fills with its own record.
async function readSalto(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const origin = new URL(s.pages[0] || "https://saltosystems.com/en/products/").origin;
  const lang = (new URL(s.pages[0] || "https://saltosystems.com/en/products/").pathname.split("/")[1]) || "en";
  const catalogue = `/${lang}/products/`;
  const linksIn = (html: string, url: string) => links(mainPart(html), url).map((l) => l.url.replace(/[?#].*$/, ""))
    .filter((u) => u.startsWith(origin + catalogue) && u !== origin + catalogue);
  const seen = new Set<string>();
  const queue: { url: string; category: string; depth: number }[] = s.categories.map((c) => ({ url: `${origin}${catalogue}${c.replace(/^\/|\/$/g, "")}/`, category: c, depth: 0 }));
  const productUrls = new Map<string, string>();
  while (queue.length) {
    const { url, category, depth } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const pathName = new URL(url).pathname;
    // Is it a product? Its page data says so.
    if (depth > 0) {
      try {
        const data = await readPage(`${origin}/page-data${pathName}page-data.json`, (json) => {
          const product = JSON.parse(json)?.result?.data?.product;
          return product ? { product } : { product: null };
        }, { reuseHours: PRODUCT_REUSE_HOURS });
        out.pagesRead++;
        if (data.result.product) { productUrls.set(url, category); out.products.push(saltoProduct(data.result.product, url, category, origin)); continue; }
      } catch (err) {
        if (!(err instanceof SiteError)) throw err;
        out.pageErrors.push(`${url}: ${err.message}`);
        continue;
      }
    }
    if (depth >= 2) continue;
    const page = await readPage(url, linksIn);
    out.pagesRead++;
    for (const u of page.result) if (!seen.has(u)) queue.push({ url: u, category, depth: depth + 1 });
    if (out.products.length >= MAX_PRODUCTS) break;
  }
  return out;
}
function saltoProduct(p: any, url: string, categorySlug: string, origin: string): ParsedProduct {
  const rel = p.relationships || {};
  const pick = (src: any) => {
    const one = Array.isArray(src) ? src[0] : src;
    const sized = (one?.sizes || []).map((x: any) => x?.xl || x?.l || x?.m).find(Boolean);
    return sized || (one?.uri?.url ? new URL(one.uri.url, origin).toString() : undefined);
  };
  const items = (h: string | undefined) => [...String(h || "").matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textOf(m[1])).filter(Boolean);
  const specs: Spec[] = items(p.techCharacteristics?.processed).map((t) => {
    const m = t.match(/^([^:]{2,50}):\s*(.+)$/);
    return m ? { label: m[1], value: m[2].replace(/\.$/, "") } : { label: "Technical characteristic", value: t.replace(/\.$/, "") };
  });
  const carriers = [...new Set((rel.carriers || []).map((c: any) => clean(c?.title)).filter(Boolean))] as string[];
  if (carriers.length) specs.push({ label: "Credentials", value: carriers.join(", ") });
  const platforms = [...new Set((rel.techPlatforms || []).map((c: any) => clean(c?.title)).filter(Boolean))] as string[];
  if (platforms.length) specs.push({ label: "Platform", value: platforms.join(", ") });
  const wireless = [...new Set((rel.wirelessTech || []).map((c: any) => clean(c?.title)).filter(Boolean))] as string[];
  if (wireless.length) specs.push({ label: "Wireless technology", value: wireless.join(", ") });
  const sheet = (rel.downloadDatasheetSrc || []).find((d: any) => d?.uri?.url)?.uri?.url;
  const name = clean(p.title);
  return {
    model: name.replace(/^salto\s+/i, ""),
    name,
    manufacturer: "SALTO",
    category: categorySlug.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
    description: textOf(p.shortDescription?.processed || "").slice(0, 600) || undefined,
    imageUrl: pick(rel.finishDefaultImageSrc) || pick(rel.listImageSrc),
    datasheetUrl: sheet ? new URL(sheet, origin).toString() : undefined,
    sourceUrl: url,
    specs: dedupeSpecs(specs),
  };
}

// Rasilient: no model pages; each spec table has one column per model, its datasheet link in the
// last row. "END OF SALE" in a model's heading means end of sale.
async function readRasilient(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const byModel = new Map<string, ParsedProduct>();
  for (const url of s.pages) {
    const page = await readPage(url, (html, finalUrl) => rasilientTables(html, finalUrl));
    out.pagesRead++;
    for (const p of page.result) {
      const had = byModel.get(p.model);
      if (!had) { byModel.set(p.model, p); continue; }
      had.specs = dedupeSpecs([...had.specs, ...p.specs]);
      had.datasheetUrl = had.datasheetUrl || p.datasheetUrl;
      had.endOfSale = had.endOfSale || p.endOfSale;
    }
  }
  out.products = [...byModel.values()];
  return out;
}
export function rasilientTables(html: string, url: string): ParsedProduct[] {
  const pageTitle = textOf(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const kind = /storage/i.test(url + " " + pageTitle) ? "Storage" : "Servers";
  const out: ParsedProduct[] = [];
  for (const t of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const rows = [...t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => c[1]));
    if (rows.length < 2 || rows[0].length < 2) continue;
    const heads = rows[0].slice(1).map((c) => textOf(c));
    heads.forEach((head, i) => {
      const endOfSale = /end\s+of\s+sale/i.test(head);
      const model = clean(head.replace(/⚠?\s*end\s+of\s+sale\s*⚠?/gi, "").replace(/⚠/g, ""));
      if (!model || !/\d/.test(model)) return;
      const specs: Spec[] = [];
      let datasheetUrl: string | undefined;
      for (const r of rows.slice(1)) {
        const label = textOf(r[0] || ""), cell = r[i + 1];
        if (cell === undefined) continue;
        const pdf = [...cell.matchAll(/href\s*=\s*["']([^"']+\.pdf[^"']*)["']/gi)][0]?.[1];
        if (pdf) { datasheetUrl = absolute(pdf, url) ?? undefined; continue; }
        const value = textOf(cell.replace(/<br\s*\/?>/gi, " / "));
        if (label && value && !/^datasheet$/i.test(value)) specs.push({ label, value });
      }
      out.push({ model, name: `Rasilient ${model}`, manufacturer: "Rasilient", category: kind, sourceUrl: url, datasheetUrl, specs: dedupeSpecs(specs), endOfSale });
    });
  }
  return out;
}

// Any other site: its listing pages (and their next pages) link product pages, which are read
// with the generic product reader.
async function readGeneric(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const productUrls = new Set<string>();
  const seen = new Set<string>();
  for (const start of s.pages) {
    const startPath = new URL(start).pathname.replace(/\/?$/, "/");
    // Listing pages: the start page, its next pages, and the listings under its path (sub-categories, series).
    const queue: { url: string; depth: number }[] = [{ url: start, depth: 0 }];
    while (queue.length && seen.size < 80) {
      const { url, depth } = queue.shift()!;
      if (seen.has(url)) continue;
      seen.add(url);
      const page: { result: { products: string[]; listings: string[]; next: string | null } } = await readPage(url, (html, finalUrl) => {
        const all = links(mainPart(html), finalUrl);
        const here = new URL(finalUrl).pathname.replace(/\/+$/, "");
        const products = all.map((l) => l.url.replace(/[?#].*$/, "")).filter((u) => sameSite(u, start) && /\/products?\/[^/]+\/?$/i.test(new URL(u).pathname)
          && !/categor/i.test(new URL(u).pathname) && new URL(u).pathname.replace(/\/+$/, "") !== here);
        const listings = all.map((l) => l.url.replace(/[?#].*$/, "")).filter((u) => sameSite(u, start) && new URL(u).pathname.startsWith(startPath) && new URL(u).pathname.replace(/\/+$/, "") !== here);
        const nextLink = html.match(/<link[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i)?.[1] || html.match(/<a[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i)?.[1]
          || all.find((l) => /^(next|›|»|next page)$/i.test(l.text) && sameSite(l.url, start))?.url;
        return { products: [...new Set(products)], listings: [...new Set(listings)], next: nextLink ? absolute(nextLink, finalUrl) : null };
      });
      out.pagesRead++;
      page.result.products.forEach((u) => productUrls.add(u));
      if (page.result.next && !seen.has(page.result.next)) queue.unshift({ url: page.result.next, depth });
      if (depth < 3) for (const l of page.result.listings) if (!seen.has(l)) queue.push({ url: l, depth: depth + 1 });
    }
  }
  for (const url of [...productUrls].slice(0, MAX_PRODUCTS)) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl) => parseProductPage(html, finalUrl), { reuseHours: PRODUCT_REUSE_HOURS });
      out.pagesRead++;
      return { ...page.result, manufacturer: page.result.manufacturer || s.name };
    });
  }
  return out;
}

const READERS: Record<string, (s: Supplier) => Promise<Collected>> = { axis: readAxis, salto: readSalto, rasilient: readRasilient, generic: readGeneric };
export const READER_NAMES = Object.keys(READERS);

// ---------- Photos: copied into the app's own storage, resized ----------
const PHOTO_DIR = path.join(UPLOAD_ROOT, "device-library");
export async function storePhoto(sourceUrl: string | undefined): Promise<string | null> {
  if (!sourceUrl) return null;
  const name = crypto.createHash("sha1").update(sourceUrl).digest("hex").slice(0, 24) + ".webp";
  const file = path.join(PHOTO_DIR, name);
  if (fs.existsSync(file)) return `/uploads/device-library/${name}`;
  const got = await readFile(sourceUrl);
  if (!got) return null;
  const data = await sharp(got.data, { limitInputPixels: 80_000_000 }).rotate()
    .resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).webp({ quality: 82 }).toBuffer();
  fs.mkdirSync(PHOTO_DIR, { recursive: true });
  fs.writeFileSync(file, data);
  return `/uploads/device-library/${name}`;
}

// ---------- Applying a sync ----------
type Prepared = ParsedProduct & { key: string; libraryCategory: string; fields: Record<string, string>; photo: string | null };

const COLUMN_SQL: Record<string, string> = {
  resolution: "resolution", lens: "lens", sensor: "sensor", nightVision: "night_vision", weatherRating: "weather_rating", powerInput: "power_input",
  storage: "storage", channels: "channels", readers: "readers", authentication: "authentication", frameRate: "frame_rate", compression: "compression",
  fov: "fov", operatingTemp: "operating_temp",
};
export const columnSql = (field: string) => COLUMN_SQL[field];
// The spec columns a device already has filled in: typed by an admin (form or CSV) before any supplier link.
export const filledColumns = (row: any) => SPEC_COLUMNS.filter((f) => row[COLUMN_SQL[f]] != null && String(row[COLUMN_SQL[f]]).trim() !== "");

function prepare(s: Supplier, p: ParsedProduct): Prepared {
  const manufacturer = p.manufacturer || s.name;
  return {
    ...p,
    manufacturer,
    key: modelKey(manufacturer, p.model),
    libraryCategory: libraryCategory(p.category, p.name),
    fields: columnsFromSpecs(p.specs) as Record<string, string>,
    photo: null,
  };
}

const fmtDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Brings a library device up to date with the supplier's page. Returns what changed.
async function updateDevice(db: import("pg").PoolClient, deviceId: string, s: Supplier, p: Prepared, when: Date): Promise<string[]> {
  const row = (await db.query(`SELECT * FROM devices WHERE id = $1`, [deviceId])).rows[0];
  if (!row) return [];
  // The first time a device is linked to a supplier, what it already had is the admin's.
  const adminFields: string[] = row.source_supplier_id ? row.admin_fields || [] : [...new Set([...(row.admin_fields || []), ...filledColumns(row)])];
  const sets: string[] = [], values: unknown[] = [deviceId], changes: string[] = [];
  const set = (col: string, value: unknown) => { values.push(value); sets.push(`${col} = $${values.length}`); };
  if (p.photo && row.image_url !== p.photo && !adminFields.includes("imageUrl")) { set("image_url", p.photo); set("source_image_url", p.imageUrl ?? null); changes.push("photo"); }
  if (p.specs.length && !sameJson(row.specs, p.specs)) { set("specs", JSON.stringify(p.specs)); changes.push("specs"); }
  const specCols: string[] = [];
  for (const [field, value] of Object.entries(p.fields)) {
    const col = COLUMN_SQL[field];
    if (!col || adminFields.includes(field) || row[col] === value) continue;
    set(col, value);
    specCols.push(field);
  }
  if (specCols.length && !changes.includes("specs")) changes.push("specs");
  if (p.description && row.description !== p.description && !adminFields.includes("description")) { set("description", p.description); changes.push("description"); }
  if (p.datasheetUrl && row.datasheet_url !== p.datasheetUrl) { set("datasheet_url", p.datasheetUrl); changes.push("datasheet link"); }
  if (p.sourceUrl && row.source_url !== p.sourceUrl) { set("source_url", p.sourceUrl); changes.push("product page link"); }
  if (row.source_supplier_id !== s.id) set("source_supplier_id", s.id);
  if (!sameJson(row.admin_fields || [], adminFields)) set("admin_fields", adminFields);
  if (p.endOfSale && !row.possibly_discontinued && !row.discontinued) {
    set("possibly_discontinued", true);
    set("possibly_discontinued_reason", `Marked end of sale on ${s.name}'s site`);
    changes.push("possibly discontinued");
  }
  if (changes.length) {
    set("source_updated_at", when);
    set("supplier_change_note", `Updated from ${s.name} on ${fmtDate(when)}: ${changes.join(", ")}.`);
  }
  if (sets.length) await db.query(`UPDATE devices SET ${sets.join(", ")} WHERE id = $1`, values);
  return changes;
}

// The library device that is this model: same manufacturer and model, or the same SKU.
async function matchDevice(db: import("pg").PoolClient, p: Prepared): Promise<string | null> {
  const rows = (await db.query(
    `SELECT id, model, manufacturer, sku FROM devices
     WHERE regexp_replace(lower(coalesce(model,'')), '[^a-z0-9]', '', 'g') LIKE '%' || $1
        OR ($2::text IS NOT NULL AND lower(sku) = lower($2))`,
    [p.key, p.partNumber || p.model]
  )).rows;
  // "Axis" and "Axis Communications" are the same maker.
  const sameMaker = (a: string, b: string) => { const x = modelKey("", a), y = modelKey("", b); return !x || !y || x.startsWith(y) || y.startsWith(x); };
  const hit = rows.find((r) => modelKey(r.manufacturer || p.manufacturer || "", r.model) === p.key && sameMaker(r.manufacturer || "", p.manufacturer || ""))
    || rows.find((r) => r.sku && [p.partNumber, p.model].some((v) => v && v.toLowerCase() === String(r.sku).toLowerCase()));
  return hit?.id ?? null;
}

export async function runSupplierSync(supplierId: string): Promise<{ ok: boolean; error?: string; summary?: any }> {
  const claim = await pool.query(
    `UPDATE device_suppliers SET sync_started_at = now() WHERE id = $1 AND (sync_started_at IS NULL OR sync_started_at < now() - interval '3 hours') RETURNING *`,
    [supplierId]
  );
  const s: Supplier | undefined = claim.rows[0];
  if (!s) return { ok: false, error: "A sync of this supplier is already running." };
  const started = new Date();
  const fail = async (message: string) => {
    console.error(`${LOG} ${s.name} sync failed: ${message}`);
    await pool.query(`UPDATE device_suppliers SET sync_started_at = NULL, last_sync_at = now(), last_sync_ok = FALSE, last_sync_error = $2 WHERE id = $1`, [s.id, message]);
    return { ok: false, error: message };
  };
  try {
    const reader = READERS[s.reader] || readGeneric;
    if (!s.pages.length) return await fail("No pages to read are set for this supplier.");
    console.log(`${LOG} ${s.name}: sync started`);
    const got = await reader(s);
    const valid = got.products.filter((p) => p && p.model && p.model.length <= 120);
    if (!valid.length) {
      return await fail(got.pageErrors[0] ? `No product pages could be read (${got.pageErrors[0]}).` : "No products were found. The site's layout may have changed.");
    }
    if (got.pageErrors.length > valid.length) return await fail(`Most product pages couldn't be read (${got.pageErrors.length} of ${got.pageErrors.length + valid.length}). First: ${got.pageErrors[0]}`);
    // One entry per model.
    const prepared = new Map<string, Prepared>();
    for (const p of valid) {
      const pr = prepare(s, p);
      if (pr.key && !prepared.has(pr.key)) prepared.set(pr.key, pr);
    }
    // A part number shared by several models (or with no digit) is a misread, not an identity: it's dropped.
    const partCount = new Map<string, number>();
    for (const p of prepared.values()) if (p.partNumber) partCount.set(p.partNumber.toLowerCase(), (partCount.get(p.partNumber.toLowerCase()) ?? 0) + 1);
    for (const p of prepared.values()) if (p.partNumber && (partCount.get(p.partNumber.toLowerCase())! > 1 || !/\d/.test(p.partNumber))) p.partNumber = undefined;
    // Photos first (network), then the library in one transaction.
    let photos = 0, photoErrors = 0;
    for (const p of prepared.values()) {
      try { p.photo = await storePhoto(p.imageUrl); if (p.photo) photos++; } catch (err) {
        photoErrors++;
        if (photoErrors <= 3) console.warn(`${LOG} ${s.name}: photo for ${p.model} not copied: ${err instanceof Error ? err.message : err}`);
      }
    }
    const db = await pool.connect();
    const summary = { found: prepared.size, new: 0, updated: 0, photos, photoErrors, withSpecs: 0, possiblyDiscontinued: 0, pagesRead: got.pagesRead, pageErrors: got.pageErrors.length };
    try {
      await db.query("BEGIN");
      // A library device is linked to one model of this supplier, never several.
      const taken = new Set<string>((await db.query(`SELECT device_id FROM supplier_products WHERE supplier_id = $1 AND device_id IS NOT NULL`, [s.id])).rows.map((r) => r.device_id));
      for (const p of prepared.values()) {
        if (p.specs.length) summary.withSpecs++;
        const existing = (await db.query(`SELECT id, status, device_id FROM supplier_products WHERE supplier_id = $1 AND model_key = $2`, [s.id, p.key])).rows[0];
        let deviceId: string | null = existing?.device_id ?? null;
        let status: string = existing?.status ?? "new";
        if (!deviceId && status !== "ignored") {
          deviceId = await matchDevice(db, p);
          if (deviceId && taken.has(deviceId)) deviceId = null;
          if (deviceId) { status = "linked"; taken.add(deviceId); }
        }
        const values = [s.id, p.key, p.model, p.name, p.manufacturer, p.libraryCategory, p.category ?? null, p.description ?? null, p.partNumber ?? null,
          JSON.stringify(p.fields), JSON.stringify(p.specs), p.photo, p.imageUrl ?? null, p.datasheetUrl ?? null, p.sourceUrl, !!p.endOfSale, status, deviceId];
        await db.query(
          `INSERT INTO supplier_products (supplier_id, model_key, model, name, manufacturer, category, supplier_category, description, part_number, fields, specs,
             image_url, source_image_url, datasheet_url, source_url, end_of_sale, status, device_id, missing_syncs, last_seen_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,0,now())
           ON CONFLICT (supplier_id, model_key) DO UPDATE SET model = EXCLUDED.model, name = EXCLUDED.name, manufacturer = EXCLUDED.manufacturer,
             category = EXCLUDED.category, supplier_category = EXCLUDED.supplier_category, description = EXCLUDED.description, part_number = EXCLUDED.part_number,
             fields = EXCLUDED.fields, specs = EXCLUDED.specs, image_url = COALESCE(EXCLUDED.image_url, supplier_products.image_url),
             source_image_url = EXCLUDED.source_image_url, datasheet_url = EXCLUDED.datasheet_url, source_url = EXCLUDED.source_url,
             end_of_sale = EXCLUDED.end_of_sale, status = EXCLUDED.status, device_id = EXCLUDED.device_id, missing_syncs = 0, last_seen_at = now()`,
          values
        );
        if (!existing && status === "new") summary.new++;
        if (deviceId) {
          const changes = await updateDevice(db, deviceId, s, p, started);
          if (changes.length) summary.updated++;
          if (changes.includes("possibly discontinued")) summary.possiblyDiscontinued++;
        }
      }
      // Models no longer on the site: after 2 syncs in a row, their devices are flagged.
      const gone = (await db.query(
        `UPDATE supplier_products SET missing_syncs = missing_syncs + 1 WHERE supplier_id = $1 AND last_seen_at < $2 RETURNING device_id, missing_syncs`,
        [s.id, started]
      )).rows;
      for (const g of gone.filter((g) => g.device_id && g.missing_syncs >= 2)) {
        const r = await db.query(
          `UPDATE devices SET possibly_discontinued = TRUE, possibly_discontinued_reason = $2, source_updated_at = now(),
             supplier_change_note = $3
           WHERE id = $1 AND NOT possibly_discontinued AND NOT discontinued`,
          [g.device_id, `Not on ${s.name}'s site for ${g.missing_syncs} syncs`, `Flagged by the ${s.name} sync on ${fmtDate(started)}: no longer on the supplier's site.`]
        );
        summary.possiblyDiscontinued += r.rowCount ?? 0;
      }
      await db.query(
        `UPDATE device_suppliers SET sync_started_at = NULL, last_sync_at = now(), last_sync_ok = TRUE, last_sync_error = NULL,
           last_sync_summary = $2, sync_count = sync_count + 1 WHERE id = $1`,
        [s.id, JSON.stringify({ ...summary, missing: gone.length })]
      );
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
    console.log(`${LOG} ${s.name}: ${summary.found} models (${summary.new} new, ${summary.updated} library devices updated), ${photos} photos, ${got.pagesRead} pages read`);
    return { ok: true, summary };
  } catch (err) {
    return await fail(err instanceof SiteError ? err.message : `Something went wrong reading the site (${err instanceof Error ? err.message : String(err)}).`);
  }
}

// Each 'sync' supplier once a month (checked hourly), one after another.
let running = false;
export async function runDueSupplierSyncs() {
  if (running) return;
  running = true;
  try {
    const due = (await pool.query(
      `SELECT id FROM device_suppliers WHERE method = 'sync' AND (last_sync_at IS NULL OR last_sync_at < now() - interval '1 month') ORDER BY sort_order, name`
    )).rows;
    for (const d of due) await runSupplierSync(d.id);
  } catch (err) {
    console.error(`${LOG} monthly supplier sync failed:`, err);
  } finally {
    running = false;
  }
}
export function startSupplierSyncs() {
  setTimeout(() => { void runDueSupplierSyncs(); }, 10 * 60 * 1000);
  setInterval(() => { void runDueSupplierSyncs(); }, 60 * 60 * 1000);
}

// ---------- Add from link ----------
// What a product page says, as a draft for the Add form. A supplier's own reader is used when the
// link is on its site (SALTO's page data, Axis's model code); anything else is read generically.
export async function draftFromLink(url: string): Promise<any> {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new SiteError("That isn't a web address. Paste the product page's link."); }
  const suppliers: Supplier[] = (await pool.query(`SELECT * FROM device_suppliers`)).rows;
  const supplier = suppliers.find((s) => s.website && sameSite(s.website, u.toString())) || null;
  let p: ParsedProduct | null = null;
  if (supplier?.reader === "salto") {
    const data = await readPage(`${u.origin}/page-data${u.pathname.replace(/\/?$/, "/")}page-data.json`, (json) => ({ product: JSON.parse(json)?.result?.data?.product ?? null }));
    if (data.result.product) p = saltoProduct(data.result.product, u.toString(), "", u.origin);
  }
  if (!p) {
    const page = await readPage(u.toString(), (html, finalUrl) => {
      if (supplier?.reader === "rasilient") return rasilientTables(html, finalUrl)[0] ?? parseProductPage(html, finalUrl);
      return parseProductPage(html, finalUrl);
    });
    p = page.result;
    if (supplier?.reader === "axis") {
      const code = p.name.match(/^(AXIS\s+[A-Z0-9][A-Z0-9-]*)/i)?.[1];
      if (code) p.model = code.toUpperCase().replace(/^AXIS/, "AXIS");
    }
  }
  const manufacturer = p.manufacturer || supplier?.name || clean(u.hostname.replace(/^(www|en)\./, "").split(".")[0]);
  let photo: string | null = null;
  try { photo = await storePhoto(p.imageUrl); } catch (err) { console.warn(`${LOG} photo from ${u.hostname} not copied:`, err instanceof Error ? err.message : err); }
  const category = libraryCategory(p.category, p.name, p.description);
  return {
    model: p.model, name: p.name, manufacturer, category, system: systemFor(category), description: p.description ?? "", sku: p.partNumber ?? "",
    specs: p.specs, ...columnsFromSpecs(p.specs), datasheetUrl: p.datasheetUrl ?? "", sourceUrl: p.sourceUrl, sourceImageUrl: p.imageUrl ?? null,
    photo, supplierId: supplier?.id ?? null, supplierName: supplier?.name ?? null, supplierCategory: p.category ?? null,
  };
}

// Adds supplier_products rows to the library (the "Add" and "Add all" buttons).
export async function addSupplierProducts(ids: string[]): Promise<number> {
  let added = 0;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    for (const id of ids) {
      const r = (await db.query(
        `SELECT sp.*, s.name AS supplier_name FROM supplier_products sp JOIN device_suppliers s ON s.id = sp.supplier_id WHERE sp.id = $1 AND sp.status = 'new' FOR UPDATE OF sp`,
        [id]
      )).rows[0];
      if (!r) continue;
      // Already there under another supplier or by hand: link instead of adding twice.
      const match = await matchDevice(db, { key: r.model_key, model: r.model, partNumber: r.part_number, manufacturer: r.manufacturer } as Prepared);
      let deviceId = match;
      if (!deviceId) {
        const fields = r.fields || {};
        const skuTaken = r.part_number ? (await db.query(`SELECT 1 FROM devices WHERE lower(sku) = lower($1)`, [r.part_number])).rowCount : 0;
        const cols = ["model", "manufacturer", "category", "system", "description", "specs", "image_url", "source_image_url", "datasheet_url", "source_url",
          "source_supplier_id", "source_updated_at", "supplier_change_note", "possibly_discontinued", "possibly_discontinued_reason", "sku"];
        const flagged = r.end_of_sale || r.missing_syncs >= 2;
        const vals: unknown[] = [r.model, r.manufacturer || r.supplier_name, r.category || "other", systemFor(r.category || "other"), r.description, JSON.stringify(r.specs || []),
          r.image_url, r.source_image_url, r.datasheet_url, r.source_url, r.supplier_id, new Date(), `Added from ${r.supplier_name} on ${fmtDate(new Date())}.`,
          !!flagged, flagged ? (r.end_of_sale ? `Marked end of sale on ${r.supplier_name}'s site` : `Not on ${r.supplier_name}'s site for ${r.missing_syncs} syncs`) : null,
          skuTaken ? null : r.part_number || null];
        for (const [field, value] of Object.entries(fields)) {
          const col = COLUMN_SQL[field];
          if (col && typeof value === "string" && value) { cols.push(col); vals.push(value); }
        }
        deviceId = (await db.query(`INSERT INTO devices (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, vals)).rows[0].id;
        added++;
      }
      await db.query(`UPDATE supplier_products SET status = $2, device_id = $3 WHERE id = $1`, [id, match ? "linked" : "added", deviceId]);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
  return added;
}
