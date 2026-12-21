import fs from "fs";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import pool from "../db";
import { cutOutStored, originalOf } from "./photoBackground";
import { UPLOAD_ROOT } from "./uploads";
import { addWork, checkRun, holdBrowser, newSyncRun, readFile, readPage, remember, remembered, SiteError, SyncStopped, syncRun, workDone, type SyncRun } from "./supplierFetch";
import {
  absolute, clean, columnsFromSpecs, decode, dedupeSpecs, firstLargeImage, jsonLd, libraryCategory, links, logoLike, mainPart, metaTags, modelKey,
  parseProductPage, systemFor, textOf, type ParsedProduct, type Spec, SPEC_COLUMNS,
} from "./supplierParse";
import { largestPicture } from "./datasheetPhoto";

// EEST-058: the monthly supplier sync. Each supplier's reader collects the products on its site;
// only when that worked does anything change here: new models wait on the "New from suppliers"
// list for an admin, models already in the library get the supplier's photo, specs and links
// (never price, nor anything an admin typed), and models gone from the site for 2 syncs, or marked
// end of sale, are flagged "Possibly discontinued" for an admin to confirm. Nothing is deleted.

export type Supplier = {
  id: string; name: string; website: string | null; method: string; reader: string; pages: string[]; categories: string[]; needs_browser?: boolean;
};
type Collected = { products: ParsedProduct[]; pagesRead: number; pageErrors: string[] };

const LOG = "[eest-058]";
const PRODUCT_REUSE_HOURS = 6 * 24;   // a product page read in the last 6 days isn't asked for again
export const SYNC_EVERY_DAYS = 30;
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
  } finally {
    workDone();
  }
}
// The product pages a reader is about to read, counted for the progress ("Syncing · 87 of 152").
function counted<T>(list: T[]): T[] { addWork(list.length); return list; }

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
  for (const url of counted([...models].slice(0, MAX_PRODUCTS))) {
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
  addWork(queue.length);
  while (queue.length) {
    const { url, category, depth } = queue.shift()!;
    workDone();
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
    for (const u of page.result) if (!seen.has(u)) { queue.push({ url: u, category, depth: depth + 1 }); addWork(1); }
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
  for (const url of counted(s.pages)) {
    const page = await readPage(url, (html, finalUrl) => rasilientTables(html, finalUrl));
    out.pagesRead++;
    workDone();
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
// parsePage: how a product page is read (a supplier's own reader); kind keeps its results apart in the cache.
// wholePage: take listing links from the whole page, menu included (some sites list their products only there).
async function readGeneric(s: Supplier, parsePage: (html: string, url: string) => ParsedProduct | null = parseProductPage, kind = "page", wholePage = false): Promise<Collected> {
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
        const isProduct = (u: string) => /\/products?\/[^/]+\/?$/i.test(new URL(u).pathname) && !/categor/i.test(new URL(u).pathname);
        const all = links(wholePage ? html : mainPart(html), finalUrl);
        const here = new URL(finalUrl).pathname.replace(/\/+$/, "");
        const products = all.map((l) => l.url.replace(/[?#].*$/, "")).filter((u) => sameSite(u, start) && isProduct(u) && new URL(u).pathname.replace(/\/+$/, "") !== here);
        // Listings under the start page: sub-categories and series, not the product pages themselves.
        const listings = all.map((l) => l.url.replace(/[?#].*$/, "")).filter((u) => sameSite(u, start) && new URL(u).pathname.startsWith(startPath)
          && new URL(u).pathname.replace(/\/+$/, "") !== here && !(isProduct(u) && new URL(u).pathname.replace(/\/+$/, "") !== startPath.replace(/\/+$/, "")));
        const nextLink = html.match(/<link[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i)?.[1] || html.match(/<a[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i)?.[1]
          || all.find((l) => /^(next|›|»|next page)$/i.test(l.text) && sameSite(l.url, start))?.url;
        return { products: [...new Set(products)], listings: [...new Set(listings)], next: nextLink ? absolute(nextLink, finalUrl) : null };
      }, { kind: wholePage ? "listing-all" : "listing" });
      out.pagesRead++;
      page.result.products.forEach((u) => productUrls.add(u));
      if (page.result.next && !seen.has(page.result.next)) queue.unshift({ url: page.result.next, depth });
      if (depth < 3) for (const l of page.result.listings) if (!seen.has(l)) queue.push({ url: l, depth: depth + 1 });
    }
  }
  for (const url of counted([...new Set([...productUrls].map((u) => u.replace(/\/+$/, "/")))].slice(0, MAX_PRODUCTS))) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl) => parsePage(html, finalUrl), { reuseHours: PRODUCT_REUSE_HOURS, kind });
      out.pagesRead++;
      return page.result ? { ...page.result, manufacturer: page.result.manufacturer || s.name } : null;
    });
  }
  return out;
}

// NASCENT: product pages under /products/; the name is the first part of the page title
// ("SYNAPSE™ AGS | Automated Gate System | NASCENT Technology"); the headline features are specs.
// Its products page shows two products; the full list is in the site menu.
const readNascent = (s: Supplier) => readGeneric(s, nascentPage, "nascent", true);
export function nascentPage(html: string, url: string): ParsedProduct {
  const p = parseProductPage(html, url);
  const meta = metaTags(html);
  const titled = clean((meta["og:title"] || "").split("|")[0]);
  const name = titled || p.name;
  const main = mainPart(html);
  // Its pages state their key points as headings and short lists.
  const points = [...main.matchAll(/<(h3|h4|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => textOf(m[2])).filter((t) => t.length >= 4 && t.length <= 160);
  const specs = p.specs.length ? p.specs : points.slice(0, 20).map((t) => ({ label: "Feature", value: t }));
  // Its og:image is the site logo on every page; the product's picture is the first large one in the page.
  // Some pictures point at its WP Engine mirror (nascent.wpengine.com, closed to robots); the same file is on nascent.com.
  const photo = (firstLargeImage(main) || firstLargeImage(html))?.replace(/^https?:\/\/nascent\.wpengine\.com\//i, "https://nascent.com/");
  return { ...p, model: name, name, manufacturer: "NASCENT", specs: dedupeSpecs(specs), imageUrl: photo ? absolute(photo, url) ?? p.imageUrl : p.imageUrl };
}

// INEX: category pages with several models each. A model is a page-builder row whose heading starts
// with its code ("IZR600M – Radar-Equipped …"), with its own photo, description and datasheet PDF.
// A processing unit's heading has no code; its datasheet's file name does (IZIDPUG-Technical-Datasheet…).
async function readInex(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  for (const url of counted(s.pages)) {
    try {
      const page = await readPage(url, (html, finalUrl) => inexModels(html, finalUrl), { kind: "inex" });
      out.pagesRead++;
      out.products.push(...page.result);
    } catch (err) {
      if (!(err instanceof SiteError)) throw err;
      out.pageErrors.push(`${url}: ${err.message}`);
    } finally {
      workDone();
    }
  }
  return out;
}
const MODEL_CODE = /^(?:[Nn][Ee][Ww]!?\s*)?([A-Z]{2,}[A-Z0-9]*\d[A-Z0-9]*)\b/;
export function inexModels(html: string, url: string): ParsedProduct[] {
  const body = html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<footer\b[\s\S]*$/i, " ");
  const category = textOf(body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  const rows = body.split(/<div class="et_pb_row\b/i).slice(1);
  const out: ParsedProduct[] = [];
  let current: (ParsedProduct & { pdfs: { url: string; text: string }[] }) | null = null;
  const finish = () => {
    if (!current) return;
    const sheet = current.pdfs.find((l) => /datasheet/i.test(l.url + " " + l.text) && !/quick|guide|install/i.test(l.url + " " + l.text))
      || current.pdfs.find((l) => !/quick|guide|install|brochure/i.test(l.url + " " + l.text)) || current.pdfs[0];
    current.datasheetUrl = sheet?.url;
    const { pdfs: _pdfs, ...p } = current;
    out.push(p);
    current = null;
  };
  const headingOf = (row: string) => [...row.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => textOf(m[2]).replace(/\ufffd/g, "–")).find(Boolean) || "";
  const pdfsOf = (row: string) => links(row, url).filter((l) => /\.pdf(\?|$)/i.test(l.url));
  rows.forEach((row, i) => {
    const heading = headingOf(row);
    const pdfs = pdfsOf(row);
    let code = heading.match(MODEL_CODE)?.[1];
    if (!code && /appliance|processing unit|processor/i.test(heading)) {
      // A processing unit's heading has no code; its datasheet (here or in the rows after) is named after it.
      const following = rows.slice(i + 1, i + 4);
      const end = following.findIndex((r) => headingOf(r));
      const near = [...pdfs, ...following.slice(0, end < 0 ? undefined : end).flatMap(pdfsOf)];
      code = near.map((l) => decodeURIComponent(l.url.split("/").pop() || "").match(/^([A-Z]{2,}[A-Z0-9]{2,})[-_](?:technical|datasheet)/i)?.[1]).find(Boolean)?.toUpperCase();
    }
    if (code && heading) {
      finish();
      // Several codes in one heading ("IZS2DFC/IZS3DFC") are one product line; the first names it.
      const title = clean(heading.replace(/^new!?\s*/i, ""));
      // Feature lines: paragraphs (split at small icons or line breaks), list items and the smaller headings.
      const blocks = [...row.matchAll(/<(p|li|h[2-6])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]);
      const lines = blocks.flatMap((b) => b.split(/<br\s*\/?>|<img\b[^>]*>/i)).map((t) => textOf(t).replace(/\ufffd/g, "").trim())
        .filter((t) => t.length >= 6 && t.length <= 200 && t !== heading.replace(/\ufffd/g, "").trim());
      // A tagline in capitals ("UP TO 70 FT CAPTURE DISTANCE, ALPR AI SYSTEM ON BOARD") is highlights, not description.
      const tagline = lines[0] && !/[a-z]/.test(lines[0]) ? lines.shift()! : "";
      const specs: Spec[] = [];
      const range = tagline.match(/UP TO (\d+)\s*(FT|M)\b[^,]*DISTANCE/i);
      if (range) specs.push({ label: "Capture distance", value: `Up to ${range[1]} ${range[2].toLowerCase()}` });
      if (tagline) specs.push({ label: "Highlights", value: tagline });
      const description = lines.slice(0, 2).join(". ").replace(/\.\./g, ".").slice(0, 600) || undefined;
      current = {
        model: code, name: `INEX ${title}`, manufacturer: "INEX Technologies", category: category || undefined, description,
        imageUrl: ((u) => (u ? absolute(u, url) ?? undefined : undefined))(firstLargeImage(row)),
        sourceUrl: url, specs: dedupeSpecs([...specs, ...lines.slice(2).map((t) => ({ label: "Feature", value: t }))]), pdfs,
      };
      return;
    }
    // Rows after a model's heading row (its downloads) belong to it until the next model.
    if (current) {
      current.pdfs.push(...pdfs);
      // Features some models show as captions under icons, in the next row.
      // A caption can wrap onto two lines ("Speed up to<br>80 mph"); the icons and blocks separate captions.
      const extra = row.replace(/^[^<]*>/, "").replace(/<br\s*\/?>/gi, " ").split(/<img\b[^>]*>|<\/?(?:p|div|li|h\d)\b[^>]*>/i).map((t) => textOf(t).replace(/\ufffd/g, "").trim())
        .filter((t) => t.length >= 6 && t.length <= 200 && !/guide|datasheet|manual|brochure|download|\bview\b|\.pdf/i.test(t));
      current.specs = dedupeSpecs([...(current.specs ?? []), ...extra.map((t) => ({ label: "Feature", value: t }))]);
      if (!current.imageUrl) current.imageUrl = ((u) => (u ? absolute(u, url) ?? undefined : undefined))(firstLargeImage(row));
    }
  });
  finish();
  return out;
}

// Janus Fire Systems: one product per page under /products/. Its downloads are published in the
// page as data (sheet number, description, file per language); the first datasheet is the link.
const readJanus = (s: Supplier) => readGeneric(s, janusPage, "janus");
export function janusPage(html: string, url: string): ParsedProduct {
  const p = parseProductPage(html, url);
  const meta = metaTags(html);
  const name = clean((meta["og:title"] || p.name).replace(/^janus products\s*[–-]\s*/i, ""));
  const model = name.replace(/\s+(fire\s+)?suppression\s+systems?$/i, "").trim() || name;
  const specs: Spec[] = [];
  const main = mainPart(html);
  for (const m of main.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    // Not the "Skip to content" links for screen readers.
    if (/^\s*<a\b[^>]*href=["']#/i.test(m[1])) continue;
    const t = textOf(m[1]).replace(/^[•·\-\s]+/, "");
    if (t.length >= 6 && t.length <= 200 && !/^skip to\b/i.test(t)) specs.push({ label: "Feature", value: t });
  }
  let datasheetUrl: string | undefined;
  const sheets = new Set<string>();
  const data = html.match(/const data = (\{[\s\S]*?\});\s*(?:\n|const|var|let|function|\$)/)?.[1];
  if (data) {
    try {
      const groups = Object.values(JSON.parse(data)).flat() as any[];
      for (const g of groups) for (const r of g?.records || []) {
        const eng = (r.downloads || []).find((d: any) => d.lang === "ENG") || (r.downloads || [])[0];
        // One entry per sheet: the same sheet is listed under several system groups.
        if (!eng?.url || sheets.has(clean(r.sno))) continue;
        sheets.add(clean(r.sno));
        // A catalogue page lists a hundred sheets; the first 30 are kept, the rest are on the page.
        if (sheets.size > 30) continue;
        if (!datasheetUrl && /^DS/i.test(String(r.sno))) datasheetUrl = eng.url;
        specs.push({ label: `Download ${clean(r.sno)}`, value: `${clean(g.title)}: ${clean(r.description)}` });
      }
    } catch { /* the page changed; the rest still stands */ }
    if (sheets.size > 30) specs.push({ label: "More downloads", value: `${sheets.size - 30} more datasheets and manuals on the product page` });
  }
  return { ...p, model, name: `Janus ${name}`, manufacturer: "Janus Fire Systems", category: "Fire suppression", datasheetUrl: datasheetUrl || p.datasheetUrl, specs: dedupeSpecs(specs) };
}

// SDC Security: category pages list product series; each series page is one entry. Its JSON-LD has a
// Product per family (45, 45F) with properties; its shipQUICK table lists the stocked model numbers.
async function readSdc(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const index = s.pages[0] || "https://www.sdcsecurity.com/products/";
  const origin = new URL(index).origin;
  const productLinks = (html: string, base: string) => [...new Set(links(mainPart(html), base).map((l) => l.url.replace(/[?#].*$/, "").replace(/\/?$/, "/"))
    .filter((u) => sameSite(u, index) && /^\/products\/[^/]+\/$/.test(new URL(u).pathname)))];
  const categories = new Set((await readPage(index, productLinks, { kind: "listing" })).result);
  out.pagesRead++;
  const series = new Map<string, string>();
  for (const cat of s.categories) {
    const catUrl = `${origin}/products/${cat.replace(/^\/|\/$/g, "")}/`;
    try {
      const page = await readPage(catUrl, productLinks, { kind: "listing" });
      out.pagesRead++;
      for (const u of page.result) if (!categories.has(u) && !series.has(u)) series.set(u, cat);
    } catch (err) {
      if (!(err instanceof SiteError)) throw err;
      out.pageErrors.push(`${catUrl}: ${err.message}`);
    }
  }
  for (const [url, cat] of counted([...series].slice(0, MAX_PRODUCTS))) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl) => sdcSeries(html, finalUrl, cat), { reuseHours: PRODUCT_REUSE_HOURS, kind: "sdc" });
      out.pagesRead++;
      return page.result;
    });
  }
  return out;
}
export function sdcSeries(html: string, url: string, categorySlug: string): ParsedProduct | null {
  const products = jsonLd(html).filter((o) => String(o?.["@type"]).toLowerCase() === "product");
  if (!products.length) return null;
  const meta = metaTags(html);
  const h1 = textOf(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  const series = clean(h1.split(/\s+-\s+/)[0]) || clean(products[0].name);
  const specs: Spec[] = [];
  for (const prod of products) {
    for (const a of [].concat(prod.additionalProperty ?? []) as any[]) {
      const label = clean(a?.name), value = clean(String(a?.value ?? ""));
      if (label && value) specs.push({ label, value });
    }
  }
  for (const prod of products) specs.push({ label: `Model ${clean(prod.mpn || prod.name)}`, value: clean(prod.description || "") || clean(prod.name) });
  // The series' stocked variants (shipQUICK): model number and what it is.
  for (const t of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    for (const r of t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
      const cells = [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => textOf(c[1]));
      if (cells.length >= 2 && /^[A-Z0-9][A-Z0-9-]{2,}$/i.test(cells[0]) && /\d/.test(cells[0])) specs.push({ label: `Variant ${cells[0]}`, value: cells[1] });
    }
  }
  const about = textOf(html.match(/<h2\b[^>]*>\s*About[\s\S]*?<\/h2>([\s\S]*?)<h2\b/i)?.[1]?.replace(/<style\b[\s\S]*?<\/style>/gi, " ") || "");
  const docs = links(html, url).filter((l) => /\.pdf(\?|$)/i.test(l.url));
  const sheet = docs.find((l) => /\/DS-[^/]+\.pdf/i.test(l.url)) || docs.find((l) => /\/PS-[^/]+\.pdf/i.test(l.url));
  return {
    model: series, name: `SDC ${h1 || series}`, manufacturer: "SDC", category: clean(products[0].category) || categorySlug.replace(/-/g, " "),
    description: (about || clean(products[0].description) || meta["og:description"] || "").slice(0, 600) || undefined,
    imageUrl: ((u) => (u ? absolute(u, url) ?? undefined : undefined))(meta["og:image"] || (typeof products[0].image === "string" ? products[0].image : undefined)),
    datasheetUrl: sheet?.url, sourceUrl: url, specs: dedupeSpecs(specs),
  };
}

// BioConnect: its own readers (Arc Rex, Arc Vision, Arc Touch, and any EyeLock page it adds) are found
// in its sitemap and on its readers page; the Suprema readers it sells are headings on one page, each
// with its BioConnect model number ("Model: BC-BNA").
async function readBioconnect(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const origin = new URL(s.pages[0] || "https://bioconnect.com/").origin;
  const isReaderPage = (u: string) => { try { const x = new URL(u); return sameSite(u, origin) && !x.pathname.startsWith("/blog") && /^\/(arc-[a-z0-9-]+|[a-z0-9-]*eyelock[a-z0-9-]*)\/?$/i.test(x.pathname); } catch { return false; } };
  const pages = new Set<string>();
  try {
    const map = await readPage(`${origin}/sitemap.xml`, (xml) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1])), { kind: "sitemap" });
    out.pagesRead++;
    map.result.filter(isReaderPage).forEach((u) => pages.add(u.replace(/\/$/, "")));
  } catch (err) {
    if (!(err instanceof SiteError)) throw err;
    out.pageErrors.push(`${origin}/sitemap.xml: ${err.message}`);
  }
  for (const start of s.pages) {
    const page = await readPage(start, (html, finalUrl) => ({
      links: links(html, finalUrl).map((l) => l.url.replace(/[?#].*$/, "")).filter(isReaderPage),
      suprema: /suprema/i.test(finalUrl) ? supremaReaders(html, finalUrl) : [],
    }), { kind: "bioconnect" });
    out.pagesRead++;
    page.result.links.forEach((u) => pages.add(u.replace(/\/$/, "")));
    out.products.push(...page.result.suprema);
  }
  for (const url of counted([...pages].slice(0, MAX_PRODUCTS))) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl) => {
        const p = parseProductPage(html, finalUrl);
        const name = clean(textOf(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "") || p.name.split(/\s[—|]\s/)[0]);
        const eyelock = /eyelock/i.test(finalUrl + " " + name);
        // Its pages state their features as headings.
        const points = [...mainPart(html).matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => textOf(m[1])).filter((t) => t.length >= 4 && t.length <= 120);
        const brochure = links(html, finalUrl).find((l) => /\.pdf(\?|$)/i.test(l.url))?.url;
        return {
          ...p, model: name, name: eyelock ? name : `BioConnect ${name}`, manufacturer: eyelock ? "EyeLock" : "BioConnect", category: "Biometric readers",
          datasheetUrl: p.datasheetUrl || brochure, specs: p.specs.length ? p.specs : dedupeSpecs(points.map((t) => ({ label: "Feature", value: t }))),
        };
      }, { reuseHours: PRODUCT_REUSE_HOURS, kind: "bioconnect-reader" });
      out.pagesRead++;
      return page.result;
    });
  }
  return out;
}
export function supremaReaders(html: string, url: string): ParsedProduct[] {
  const body = html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ");
  const out: ParsedProduct[] = [];
  const heads = [...body.matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  heads.forEach((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index! : body.length;
    const section = body.slice(h.index! + h[0].length, end);
    const text = textOf(section);
    const number = text.match(/\bModel:\s*(BC-[A-Z0-9-]+)/i)?.[1];
    if (!number) return;
    const name = textOf(h[2]);
    // The credentials line ("Fingerprint + Card + PIN") comes just before the heading.
    const before = textOf(body.slice(Math.max(0, h.index! - 600), h.index!).split(/<\/h[12]>/i).pop() || "");
    const modes = before.match(/((?:Face|Fingerprint|Card|PIN|Mobile|QR)(?:\s*\+\s*(?:Face|Fingerprint|Card|PIN|Mobile|QR))+)\s*$/i)?.[1];
    const description = clean(text.split(/\bModel:/i)[0]).replace(/\s*(?:Face|Fingerprint|Card|PIN)(?:\s*\+\s*\w+)*\s*$/i, "");
    const specs: Spec[] = [{ label: "BioConnect model", value: number }];
    if (modes) specs.push({ label: "Credentials", value: modes });
    out.push({ model: name, name: `Suprema ${name}`, manufacturer: "Suprema", category: "Biometric readers", partNumber: number, description: description.slice(0, 600) || undefined, sourceUrl: url, specs });
  });
  return out;
}

// BST Security: its products are an app embedded in its Google Sites page, built by JavaScript, so
// pages are rendered in headless Chromium. The start page's embedded app lists product families;
// a family page lists models; a model page has its photo, description and a Download Datasheet button.
// The app's families (?family=…) and the categories the Suppliers list shows for them.
const BST_FAMILY: Record<string, string> = { "ai-analytics": "AI analytics", "standard-ip": "Standard IP cameras", thermal: "Thermal cameras", vms: "VMS" };
async function readBst(s: Supplier): Promise<Collected> {
  const out: Collected = { products: [], pagesRead: 0, pageErrors: [] };
  const appLinks = (html: string, base: string) => links(html, base).map((l) => l.url.replace(/#.*$/, ""));
  const families = new Set<string>();
  for (const start of s.pages) {
    const page = await readPage(start, (html, finalUrl, rendered) => {
      // The products live in an embedded frame (another site of BST's); its family links are what's wanted.
      const all = [{ url: finalUrl, html }, ...(rendered?.frames ?? [])].flatMap((f) => appLinks(f.html, f.url));
      return all.filter((u) => /\/products\?family=/.test(u));
    }, { kind: "bst-start", browser: {} });
    out.pagesRead++;
    page.result.forEach((u) => families.add(u));
  }
  const models = new Map<string, string>();
  for (const fam of families) {
    try {
      const page = await readPage(fam, (html, finalUrl) => ({
        family: BST_FAMILY[new URL(finalUrl).searchParams.get("family") || ""] || clean((new URL(finalUrl).searchParams.get("family") || "").replace(/-/g, " ")),
        models: appLinks(html, finalUrl).filter((u) => /\/product\/[^/]+\/[^/?]+$/.test(new URL(u).pathname)),
      }), { kind: "bst-family", browser: { waitFor: "a[href*='/product/']" } });
      out.pagesRead++;
      for (const u of page.result.models) if (!models.has(u)) models.set(u, page.result.family);
    } catch (err) {
      if (!(err instanceof SiteError)) throw err;
      out.pageErrors.push(`${fam}: ${err.message}`);
    }
  }
  for (const [url, family] of counted([...models].slice(0, MAX_PRODUCTS))) {
    await tryProduct(url, out, async () => {
      const page = await readPage(url, (html, finalUrl, rendered) => bstModel(html, finalUrl, family, rendered?.opened ?? []),
        { reuseHours: PRODUCT_REUSE_HOURS, kind: "bst-model", browser: { waitFor: "h1.model-title", captureClick: "Download Datasheet" } });
      out.pagesRead++;
      // The family comes from the listing it was found in (a page read earlier may be reused).
      return page.result ? { ...page.result, category: family || page.result.category } : null;
    });
  }
  return out;
}
export function bstModel(html: string, url: string, family: string, opened: string[]): ParsedProduct | null {
  // The model's own heading; the app's banner is an h1 too ("BSTsecurity Products").
  const model = textOf(html.match(/<h1\b[^>]*class="[^"]*model-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  if (!model) return null;
  const description = textOf(html.match(/<p\b[^>]*class="[^"]*description[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || "");
  const img = html.match(/<img\b[^>]*class="[^"]*product-image[^"]*"[^>]*>/i)?.[0] || html.match(/<img\b[^>]*alt="[^"]*"[^>]*>/i)?.[0] || "";
  const src = decode(img.match(/\ssrc="([^"]+)"/i)?.[1] || "");
  return {
    model, name: `BST ${model}`, manufacturer: "BST Security", category: family || undefined, description: description.slice(0, 600) || undefined,
    imageUrl: src && !logoLike(src) ? absolute(src, url) ?? undefined : undefined,
    datasheetUrl: opened.find((u) => /^https?:/.test(u)), sourceUrl: url, specs: specsFromText(description),
  };
}
// A camera's key figures, when a page only gives them in a sentence ("8MP … 1/2.8\" CMOS … 40m IR").
export function specsFromText(t: string): Spec[] {
  const specs: Spec[] = [];
  const add = (label: string, re: RegExp, fmt: (m: RegExpMatchArray) => string = (m) => m[0]) => { const m = t.match(re); if (m) specs.push({ label, value: clean(fmt(m)) }); };
  add("Resolution", /\b(\d+(?:\.\d+)?)\s?MP\b/i, (m) => `${m[1]}MP`);
  add("Image sensor", /\b1\/\d(?:\.\d+)?"?\s*(?:progressive scan\s+)?CMOS\b/i);
  add("Lens", /\b\d+(?:\.\d+)?\s?[–-]\s?\d+(?:\.\d+)?\s?mm(?:\s+(?:motorized|varifocal|motorized varifocal)(?:\s+(?:zoom|lens))?)?|\b\d+(?:\.\d+)?\s?mm(?:\s+fixed)?\s+lens\b/i);
  add("IR range", /\b(\d+)\s?m\s+(?:smart\s+)?IR\b|\bIR\s+(?:range\s+)?(?:of\s+|up to\s+)?(\d+)\s?m\b|\bsmart IR up to (\d+)\s?m\b/i, (m) => `${m[1] || m[2] || m[3]} m`);
  add("Minimum illumination", /\b0\.\d+\s?Lux\b/i);
  add("WDR", /\b(\d+)\s?dB\s+(?:true\s+)?WDR\b/i, (m) => `${m[1]} dB`);
  add("Thermal resolution", /\b\d{3}\s?[x×]\s?\d{3}\b/);
  add("Ingress protection", /\bIP6\d\b/);
  add("Vandal resistance", /\bIK\d{2}\b/);
  add("Edge storage", /microSD[^,.;]*?(?:up to\s+)?\d+\s?(?:GB|TB)/i);
  return specs;
}

const READERS: Record<string, (s: Supplier) => Promise<Collected>> = {
  axis: readAxis, salto: readSalto, rasilient: readRasilient, inex: readInex, bst: readBst, janus: readJanus, sdc: readSdc,
  bioconnect: readBioconnect, nascent: readNascent, generic: (s) => readGeneric(s),
};
export const READER_NAMES = Object.keys(READERS);

// ---------- Photos: copied into the app's own storage, resized ----------
const PHOTO_DIR = path.join(UPLOAD_ROOT, "device-library");
// source: the photo's web address; or, with picture, where it was taken from (a datasheet).
type RawPicture = { data: Buffer; width: number; height: number; channels: 1 | 3 | 4 };
export async function storePhoto(sourceUrl: string | undefined, picture?: RawPicture): Promise<string | null> {
  if (!sourceUrl) return null;
  const name = crypto.createHash("sha1").update(picture ? `${sourceUrl}#datasheet` : sourceUrl).digest("hex").slice(0, 24) + ".webp";
  const file = path.join(PHOTO_DIR, name);
  if (fs.existsSync(file)) return withCutOut(`/uploads/device-library/${name}`);
  let input: sharp.Sharp;
  if (picture) input = sharp(picture.data, { raw: { width: picture.width, height: picture.height, channels: picture.channels }, limitInputPixels: 80_000_000 });
  else {
    const got = await readFile(sourceUrl);
    if (!got) return null;
    input = sharp(got.data, { limitInputPixels: 80_000_000 }).rotate();
  }
  const data = await input.resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).webp({ quality: 82 }).toBuffer();
  fs.mkdirSync(PHOTO_DIR, { recursive: true });
  fs.writeFileSync(file, data);
  return withCutOut(`/uploads/device-library/${name}`);
}

// EEST-067: a stored photo with its plain background taken out (lib/photoBackground.ts), or as it is
// when the background isn't plain or the cut-out fails. The original stays beside it.
export async function withCutOut(url: string): Promise<string> {
  try { return (await cutOutStored(PHOTO_DIR, url)).url ?? url; } catch (err) {
    console.error("[eest-067] background not removed:", url, err instanceof Error ? err.message : err);
    return url;
  }
}
export const photoDir = () => PHOTO_DIR;

// A photo from the model's datasheet PDF (never from another website). A datasheet found to have
// none isn't read again while its link stays the same (up to a year).
export async function photoFromDatasheet(datasheetUrl: string): Promise<string | null> {
  const name = crypto.createHash("sha1").update(`${datasheetUrl}#datasheet`).digest("hex").slice(0, 24) + ".webp";
  if (fs.existsSync(path.join(PHOTO_DIR, name))) return withCutOut(`/uploads/device-library/${name}`);
  if (await remembered<null>("datasheet-photo", datasheetUrl, 365 * 24)) return null;
  const pdf = await readFile(datasheetUrl, "pdf");
  const picture = pdf && pdf.data.subarray(0, 5).toString("latin1") === "%PDF-" ? await largestPicture(pdf.data) : null;
  if (!picture) { await remember("datasheet-photo", datasheetUrl, null); return null; }
  return storePhoto(datasheetUrl, picture);
}

// ---------- Applying a sync ----------
type Prepared = ParsedProduct & { key: string; libraryCategory: string; fields: Record<string, string>; photo: string | null; photoSource: "page" | "datasheet" | null; logoDropped?: boolean };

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
    photoSource: null,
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
  // EEST-067: an admin who chose the original photo keeps getting originals.
  const photo = p.photo && row.photo_original ? originalOf(p.photo) : p.photo;
  if (photo && row.image_url !== photo && !adminFields.includes("imageUrl")) {
    set("image_url", photo); set("source_image_url", p.imageUrl ?? null); set("photo_source", p.photoSource); changes.push("photo");
  }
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

// A sync is stopped after 30 minutes. A claim older than SYNC_STALE_MINUTES is from a server that
// stopped mid-sync, so another sync may start.
const SYNC_LIMIT_MINUTES = Math.min(30, Number(process.env.SUPPLIER_SYNC_LIMIT_MINUTES) || 30);
const SYNC_LIMIT_MS = SYNC_LIMIT_MINUTES * 60_000;
export const SYNC_STALE_MINUTES = 35;
const STOPPED = `Stopped after ${SYNC_LIMIT_MINUTES >= 1 ? `${Math.round(SYNC_LIMIT_MINUTES)} minutes` : `${Math.round(SYNC_LIMIT_MINUTES * 60)} seconds`}: the site was too slow to read in time.`;
type SyncResult = { ok: boolean; error?: string; summary?: any };

export async function runSupplierSync(supplierId: string): Promise<SyncResult> {
  const claim = await pool.query(
    `UPDATE device_suppliers SET sync_started_at = now(), sync_queued_at = NULL, sync_progress = NULL
     WHERE id = $1 AND (sync_started_at IS NULL OR sync_started_at < now() - make_interval(mins => ${SYNC_STALE_MINUTES})) RETURNING *`,
    [supplierId]
  );
  const s: Supplier | undefined = claim.rows[0];
  if (!s) {
    await pool.query(`UPDATE device_suppliers SET sync_queued_at = NULL WHERE id = $1`, [supplierId]);
    return { ok: false, error: "A sync of this supplier is already running." };
  }
  const run = newSyncRun(SYNC_LIMIT_MS, STOPPED);
  const started = new Date();
  const ms = () => Date.now() - started.getTime();
  // The first outcome (finished, failed, or stopped at 30 minutes) is the one recorded.
  let settled = false;
  const fail = async (message: string): Promise<SyncResult> => {
    if (settled) return { ok: false, error: message };
    settled = true;
    console.error(`${LOG} ${s.name} sync failed after ${Math.round(ms() / 1000)} s: ${message}`);
    await pool.query(
      `UPDATE device_suppliers SET sync_started_at = NULL, sync_progress = NULL, last_sync_at = now(), last_sync_ok = FALSE, last_sync_error = $2, last_sync_ms = $3 WHERE id = $1`,
      [s.id, message, ms()]
    );
    return { ok: false, error: message };
  };
  // Progress for the Suppliers list, written every 2 seconds while it changes.
  let written = "";
  const ticker = setInterval(() => {
    const v = JSON.stringify(run.progress);
    if (settled || v === written) return;
    written = v;
    pool.query(`UPDATE device_suppliers SET sync_progress = $2 WHERE id = $1 AND sync_started_at IS NOT NULL`, [s.id, v]).catch(() => {});
  }, 2000);
  // A site built by JavaScript: one Chromium for the whole run, started now and closed at the end.
  const releaseBrowser = s.needs_browser ? holdBrowser() : null;
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<SyncResult>((resolve) => {
    timer = setTimeout(() => {
      run.stopped = STOPPED;
      resolve(fail(run.stopped));
    }, SYNC_LIMIT_MS + 5_000);
  });
  try {
    return await Promise.race([syncRun.run(run, () => syncSupplier(s, run, started, fail, () => { if (settled) return false; settled = true; return true; }, ms)), stopped]);
  } finally {
    clearTimeout(timer);
    clearInterval(ticker);
    await releaseBrowser?.();
  }
}

async function syncSupplier(s: Supplier, run: SyncRun, started: Date, fail: (m: string) => Promise<SyncResult>, settle: () => boolean, ms: () => number): Promise<SyncResult> {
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
    // The same "photo" on most of a supplier's pages is its logo: each page's own picture is used instead.
    const imageUses = new Map<string, number>();
    for (const p of prepared.values()) if (p.imageUrl) imageUses.set(p.imageUrl, (imageUses.get(p.imageUrl) ?? 0) + 1);
    for (const p of prepared.values()) {
      const uses = p.imageUrl ? imageUses.get(p.imageUrl)! : 0;
      if (uses >= 3 && uses > prepared.size / 2) {
        p.imageUrl = p.bodyImageUrl && p.bodyImageUrl !== p.imageUrl ? p.bodyImageUrl : undefined;
        // A logo copied by an earlier sync is cleared too, unless a real photo replaces it below.
        p.logoDropped = true;
      }
    }
    // Photos first (network), then the library in one transaction. A model whose photo link is the one
    // already copied keeps that copy; only new models and changed links are downloaded, and a datasheet
    // is read for a photo only when the model has none. Four at a time (each site still gets one a second).
    const had = new Map<string, { image_url: string | null; source_image_url: string | null; photo_source: string | null }>(
      (await pool.query(`SELECT model_key, image_url, source_image_url, photo_source FROM supplier_products WHERE supplier_id = $1`, [s.id])).rows.map((r) => [r.model_key, r])
    );
    let photos = 0, photoErrors = 0, datasheetPhotos = 0, photosCopied = 0;
    const list = [...prepared.values()];
    addWork(list.length);
    const photoFor = async (p: Prepared) => {
      const old = had.get(p.key);
      if (old?.image_url && old.photo_source !== "datasheet" && p.imageUrl && old.source_image_url === p.imageUrl) {
        p.photo = old.image_url; p.photoSource = "page"; photos++; return;
      }
      if (p.imageUrl) {
        try { p.photo = await storePhoto(p.imageUrl); if (p.photo) { photos++; photosCopied++; p.photoSource = "page"; } } catch (err) {
          if (err instanceof SyncStopped) throw err;
          photoErrors++;
          if (photoErrors <= 3) console.warn(`${LOG} ${s.name}: photo for ${p.model} not copied: ${err instanceof Error ? err.message : err}`);
        }
      }
      // No photo on the page: the largest picture in its datasheet, if it has one.
      if (!p.photo && p.datasheetUrl) {
        if (old?.image_url && old.photo_source === "datasheet" && old.source_image_url === p.datasheetUrl) {
          p.photo = old.image_url; p.photoSource = "datasheet"; p.imageUrl = p.datasheetUrl; photos++; datasheetPhotos++; return;
        }
        try {
          p.photo = await photoFromDatasheet(p.datasheetUrl!);
          if (p.photo) { photos++; photosCopied++; datasheetPhotos++; p.photoSource = "datasheet"; p.imageUrl = p.datasheetUrl; }
        } catch (err) {
          if (err instanceof SyncStopped) throw err;
          photoErrors++;
          if (photoErrors <= 3) console.warn(`${LOG} ${s.name}: datasheet photo for ${p.model} not taken: ${err instanceof Error ? err.message : err}`);
        }
      }
    };
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => {
      while (next < list.length) { const p = list[next++]; try { await photoFor(p); } finally { workDone(); } }
    }));
    checkRun();
    const db = await pool.connect();
    const summary = { found: prepared.size, new: 0, updated: 0, photos, photosCopied, datasheetPhotos, photoErrors, withSpecs: 0, possiblyDiscontinued: 0, pagesRead: got.pagesRead, pageErrors: got.pageErrors.length };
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
          JSON.stringify(p.fields), JSON.stringify(p.specs), p.photo, p.imageUrl ?? null, p.datasheetUrl ?? null, p.sourceUrl, !!p.endOfSale, status, deviceId, p.photoSource, !!p.logoDropped];
        await db.query(
          `INSERT INTO supplier_products (supplier_id, model_key, model, name, manufacturer, category, supplier_category, description, part_number, fields, specs,
             image_url, source_image_url, datasheet_url, source_url, end_of_sale, status, device_id, photo_source, missing_syncs, last_seen_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,0,now())
           ON CONFLICT (supplier_id, model_key) DO UPDATE SET model = EXCLUDED.model, name = EXCLUDED.name, manufacturer = EXCLUDED.manufacturer,
             category = EXCLUDED.category, supplier_category = EXCLUDED.supplier_category, description = EXCLUDED.description, part_number = EXCLUDED.part_number,
             fields = EXCLUDED.fields, specs = EXCLUDED.specs,
             image_url = CASE WHEN EXCLUDED.image_url IS NULL AND $20 THEN NULL ELSE COALESCE(EXCLUDED.image_url, supplier_products.image_url) END,
             photo_source = CASE WHEN EXCLUDED.image_url IS NULL AND $20 THEN NULL WHEN EXCLUDED.image_url IS NULL THEN supplier_products.photo_source ELSE EXCLUDED.photo_source END,
             source_image_url = CASE WHEN EXCLUDED.image_url IS NULL AND $20 THEN NULL WHEN EXCLUDED.image_url IS NULL THEN supplier_products.source_image_url ELSE EXCLUDED.source_image_url END, datasheet_url = EXCLUDED.datasheet_url, source_url = EXCLUDED.source_url,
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
      // Models no longer on the site: after 2 syncs in a row, their devices are flagged. Models imported
      // from the web were never read from the site, so a sync that doesn't find them says nothing.
      const gone = (await db.query(
        `UPDATE supplier_products SET missing_syncs = missing_syncs + 1 WHERE supplier_id = $1 AND last_seen_at < $2 AND import_source IS NULL
         RETURNING device_id, missing_syncs`,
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
      // Stopped at 30 minutes meanwhile: nothing of this run is kept.
      checkRun();
      if (!settle()) throw new SyncStopped("This sync was already stopped.");
      await db.query(
        `UPDATE device_suppliers SET sync_started_at = NULL, sync_progress = NULL, last_sync_at = now(), last_sync_ok = TRUE, last_sync_error = NULL,
           last_sync_summary = $2, last_sync_ms = $3, sync_count = sync_count + 1 WHERE id = $1`,
        [s.id, JSON.stringify({ ...summary, missing: gone.length, requests: run.requests, unchangedSkipped: run.skipped }), ms()]
      );
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
    console.log(`${LOG} ${s.name}: ${summary.found} models (${summary.new} new, ${summary.updated} library devices updated), ${photos} photos (${photosCopied} copied, ${datasheetPhotos} from datasheets), ${got.pagesRead} pages read, ${run.requests} requests, ${run.skipped} unchanged pages skipped, ${Math.round(ms() / 1000)} s`);
    return { ok: true, summary };
  } catch (err) {
    return await fail(err instanceof SiteError || err instanceof SyncStopped ? err.message : `Something went wrong reading the site (${err instanceof Error ? err.message : String(err)}).`);
  }
}

// ---------- The queue: up to 6 suppliers at once, never one supplier twice ----------
// Each site still gets at most one request a second (supplierFetch), whoever asks.
const MAX_PARALLEL = 6;
const queue: string[] = [];
const active = new Set<string>();
export async function queueSupplierSyncs(ids: string[]): Promise<string[]> {
  const added = [...new Set(ids)].filter((id) => !queue.includes(id) && !active.has(id));
  if (!added.length) return [];
  await pool.query(`UPDATE device_suppliers SET sync_queued_at = now() WHERE id = ANY($1::uuid[])`, [added]);
  queue.push(...added);
  pump();
  return added;
}
export const isSyncQueuedOrRunning = (id: string) => queue.includes(id) || active.has(id);
function pump() {
  while (active.size < MAX_PARALLEL && queue.length) {
    const id = queue.shift()!;
    active.add(id);
    runSupplierSync(id)
      .catch((err) => console.error(`${LOG} sync failed:`, err))
      .finally(() => { active.delete(id); pump(); });
  }
}

// Each 'sync' supplier every 30 days (checked hourly).
export async function runDueSupplierSyncs() {
  try {
    const due = (await pool.query(
      `SELECT id FROM device_suppliers WHERE method = 'sync' AND (last_sync_at IS NULL OR last_sync_at < now() - make_interval(days => ${SYNC_EVERY_DAYS})) ORDER BY sort_order, name`
    )).rows;
    await queueSupplierSyncs(due.map((d) => d.id));
  } catch (err) {
    console.error(`${LOG} monthly supplier sync failed:`, err);
  }
}
export function startSupplierSyncs() {
  // Syncs queued before a restart are queued again (the queue lives in this process).
  setTimeout(() => {
    pool.query(`SELECT id FROM device_suppliers WHERE sync_queued_at IS NOT NULL AND method = 'sync' ORDER BY sync_queued_at`)
      .then((r) => queueSupplierSyncs(r.rows.map((x) => x.id)))
      .catch((err) => console.error(`${LOG} queued syncs not restarted:`, err));
  }, 5_000);
  setTimeout(() => { void runDueSupplierSyncs(); }, 10 * 60 * 1000);
  setInterval(() => { void runDueSupplierSyncs(); }, 60 * 60 * 1000);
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
          "source_supplier_id", "source_updated_at", "supplier_change_note", "possibly_discontinued", "possibly_discontinued_reason", "sku", "photo_source"];
        const flagged = r.end_of_sale || r.missing_syncs >= 2;
        const vals: unknown[] = [r.model, r.manufacturer || r.supplier_name, r.category || "other", systemFor(r.category || "other"), r.description, JSON.stringify(r.specs || []),
          r.image_url, r.source_image_url, r.datasheet_url, r.source_url, r.supplier_id, new Date(), `Added from ${r.supplier_name} on ${fmtDate(new Date())}.`,
          !!flagged, flagged ? (r.end_of_sale ? `Marked end of sale on ${r.supplier_name}'s site` : `Not on ${r.supplier_name}'s site for ${r.missing_syncs} syncs`) : null,
          skuTaken ? null : r.part_number || null, r.image_url ? r.photo_source : null];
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
