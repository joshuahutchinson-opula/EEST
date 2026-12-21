// EEST-058: reading product data out of suppliers' pages, without a browser. Structured data first
// (JSON-LD schema.org Product, then Open Graph), then the page's spec tables and lists.

export type Spec = { label: string; value: string };
export type ParsedProduct = {
  model: string;
  name: string;
  manufacturer?: string;
  category?: string;          // the supplier's own word for it
  description?: string;
  partNumber?: string;
  imageUrl?: string;
  // The first large picture in the page body: used instead of imageUrl when that turns out to be
  // the supplier's logo (the same picture on most of its pages).
  bodyImageUrl?: string;
  datasheetUrl?: string;
  sourceUrl: string;
  specs: Spec[];
  endOfSale?: boolean;
};

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", deg: "°", trade: "™", reg: "®", copy: "©", ndash: "–", mdash: "—",
  hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", prime: "′", Prime: "″", times: "×", micro: "µ", plusmn: "±", frac12: "½", sup2: "²", middot: "·", bull: "•",
};
export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e] ?? NAMED[e.toLowerCase()] ?? m;
  });
}
export const clean = (s: string | null | undefined) => decode(String(s ?? "")).replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
export function textOf(html: string): string {
  return clean(html.replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " "));
}
// The page without its site-wide parts (menus, header, footer), where a product's own links are.
export function mainPart(html: string): string {
  return html.replace(/<(script|style|svg|noscript|header|nav|footer)\b[\s\S]*?<\/\1>/gi, " ");
}
export function absolute(href: string, base: string): string | null {
  try {
    const u = new URL(decode(href.trim()), base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch { return null; }
}

export function links(html: string, base: string): { url: string; text: string }[] {
  const out: { url: string; text: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = absolute(m[2], base);
    if (url) out.push({ url, text: textOf(m[3]) });
  }
  return out;
}

export function metaTags(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i)?.[2];
    if (key && content !== undefined && !(key in out)) out[key] = clean(content);
  }
  return out;
}

// Every JSON-LD object on the page, @graph flattened.
export function jsonLd(html: string): any[] {
  const out: any[] = [];
  const add = (o: any) => {
    if (Array.isArray(o)) o.forEach(add);
    else if (o && typeof o === "object") { out.push(o); if (o["@graph"]) add(o["@graph"]); }
  };
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { add(JSON.parse(m[1].trim())); } catch { /* a broken block is skipped */ }
  }
  return out;
}
const isType = (o: any, t: string) => [].concat(o?.["@type"] ?? []).some((x: any) => String(x).toLowerCase() === t.toLowerCase());
const firstString = (v: any): string | undefined => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return firstString(v[0]);
  if (v && typeof v === "object") return firstString(v.url ?? v.contentUrl ?? v.name ?? v["@id"]);
  return undefined;
};

// Label/value pairs from spec tables (two cells a row; a one-cell row heads a section), definition
// lists, and "Label: value" list items.
export function specPairs(html: string): Spec[] {
  const out: Spec[] = [];
  for (const t of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    // A row with one filled cell heads a section ("TEMPERATURE"); its rows' labels say so when vague ("Storage").
    let section = "";
    for (const r of t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
      const cells = [...r[0].matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => textOf(c[2]));
      const filled = cells.filter(Boolean);
      if (filled.length === 1 && cells.length <= 2) { section = filled[0]; continue; }
      if (cells.length !== 2) continue;
      let [label, value] = cells;
      if (!label || !value || label.length > 80 || /^property (description|value)$/i.test(label)) continue;
      label = label.replace(/:$/, "");
      if (/temperature|environment/i.test(section) && /^(operating|storage)$/i.test(label)) label = `${label} temperature`;
      out.push({ label, value });
    }
  }
  for (const dl of html.matchAll(/<dl\b[\s\S]*?<\/dl>/gi)) {
    for (const m of dl[0].matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)) {
      const label = textOf(m[1]).replace(/:$/, ""), value = textOf(m[2]);
      if (label && value && label.length <= 80) out.push({ label, value });
    }
  }
  for (const m of html.matchAll(/<li\b[^>]*>\s*<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>([\s\S]*?)<\/li>/gi)) {
    const label = textOf(m[2]).replace(/:$/, ""), value = textOf(m[3]).replace(/^[:\-–]\s*/, "");
    if (label && value && label.length <= 60) out.push({ label, value });
  }
  return dedupeSpecs(out);
}
export function dedupeSpecs(specs: Spec[]): Spec[] {
  const seen = new Set<string>();
  return specs.filter((s) => {
    const k = s.label.toLowerCase() + "\u0000" + s.value.toLowerCase();
    if (seen.has(k) || s.value === "-" || s.value === "–") return false;
    seen.add(k);
    return true;
  }).slice(0, 120);
}

// A datasheet link: a PDF called or labelled a datasheet, else the first PDF naming the model.
export const logoLike = (u?: string) => !u || /(^|[/_-])(fav(icon)?|logo|icon|site-?icon|placeholder)[^/]*$/i.test(u.split("?")[0]);
// The first picture at least 200 px wide that isn't a logo or icon (lazy-loaded ones keep it in data-src).
export function firstLargeImage(html: string): string | undefined {
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const src = m[0].match(/\sdata-(?:lazy-|orig-)?src=["']([^"']+)["']/i)?.[1] || m[0].match(/\ssrc=["']([^"']+)["']/i)?.[1];
    const w = Number(m[0].match(/\swidth=["']?(\d+)/i)?.[1] || 0);
    const h = Number(m[0].match(/\sheight=["']?(\d+)/i)?.[1] || 0);
    // A wide strip (a header logo or banner, e.g. 300×32) isn't a product photo.
    if (h && w / h > 4) continue;
    if (src && !src.startsWith("data:") && !logoLike(src) && w >= 200) return decode(src);
  }
  return undefined;
}
export function datasheetLink(html: string, base: string, model?: string): string | undefined {
  const pdfs = links(html, base).filter((l) => /\.pdf(\?|$)/i.test(l.url));
  const named = pdfs.find((l) => /data[\s_-]*sheet|spec[\s_-]*sheet/i.test(l.url + " " + l.text));
  if (named) return named.url;
  const key = model ? modelKey("", model) : "";
  return key ? pdfs.find((l) => modelKey("", l.url).includes(key))?.url : undefined;
}

// A model code in a product name: the first word with a digit in it, e.g. "C24BD" in
// "C24BD – 24″ 1080p Security CCTV Monitor".
export function modelFromName(name: string): string | undefined {
  const m = name.match(/\b([A-Z][A-Z0-9]*(?:[-/.][A-Z0-9]+)*\d[A-Z0-9]*(?:[-/.][A-Z0-9]+)*)\b/i);
  return m && /\d/.test(m[1]) && /[A-Z]/i.test(m[1]) ? m[1] : undefined;
}
// For matching: manufacturer and model with case, spaces and punctuation ignored.
export function modelKey(manufacturer: string, model: string): string {
  const mk = String(manufacturer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let k = String(model || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (mk && k.startsWith(mk) && k.length > mk.length + 1) k = k.slice(mk.length);
  return k;
}

// Any product page: structured data first, then Open Graph and the page itself.
export function parseProductPage(html: string, url: string): ParsedProduct {
  const ld = jsonLd(html);
  const product = ld.find((o) => isType(o, "Product"));
  const meta = metaTags(html);
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const title = clean(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const name = clean(product?.name) || (h1 ? textOf(h1[1]) : "") || meta["og:title"] || title.split(/\s[|–-]\s/)[0] || url;
  const specs: Spec[] = [];
  for (const p of [].concat(product?.additionalProperty ?? []) as any[]) {
    const label = clean(p?.name), value = clean(firstString(p?.value) ?? (p?.value != null ? String(p.value) : ""));
    if (label && value) specs.push({ label, value });
  }
  const main = mainPart(html);
  specs.push(...specPairs(main));
  const text = textOf(main);
  const partNumber = clean(product?.mpn || product?.sku || "") || [...text.matchAll(/\bPart (?:Number|No\.?)\s*:?\s*([A-Z0-9][A-Z0-9\-./]{2,40})/gi)].map((m) => m[1]).find((v) => /\d/.test(v));
  const model = clean(product?.model && typeof product.model === "string" ? product.model : "") || partNumber || modelFromName(name) || name;
  const brand = clean(firstString(product?.brand) ?? product?.manufacturer?.name ?? "");
  // A site's logo or icon given as the page's picture is skipped for the first large picture in the page body.
  const bodyImage = () => {
    // Themes often wrap a page's hero in <header>, so only scripts and styles are left out here.
    return firstLargeImage(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<footer\b[\s\S]*$/i, " "));
  };
  const metaImage = firstString(product?.image) || meta["og:image"] || meta["twitter:image"];
  const image = logoLike(metaImage) ? bodyImage() ?? (metaImage && !/fav(icon)?/i.test(metaImage) ? metaImage : undefined) : metaImage;
  const crumbs = ld.find((o) => isType(o, "BreadcrumbList"))?.itemListElement as any[] | undefined;
  // The breadcrumb's last link names the category: from JSON-LD, else from the page's breadcrumb list.
  const htmlCrumbs = [...(html.match(/<(?:ul|ol|nav|div)[^>]*class=["'][^"']*breadcrumb[^"']*["'][^>]*>[\s\S]*?<\/(?:ul|ol)>/i)?.[0] ?? "").matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => textOf(m[1])).filter((t) => t && !/^(home|products?)$/i.test(t));
  const crumbCategory = Array.isArray(crumbs) && crumbs.length >= 3 ? clean(firstString(crumbs[crumbs.length - 2]?.item?.name ?? crumbs[crumbs.length - 2]?.name) ?? "")
    : htmlCrumbs.length >= 2 ? htmlCrumbs[htmlCrumbs.length - 1] : "";
  return {
    model,
    name,
    manufacturer: brand || undefined,
    category: clean(product?.category) || textOf(main.match(/\bCategor(?:y|ies)\s*:\s*(?:<[^>]+>\s*)*([^<]{2,60})</i)?.[1] || "") || crumbCategory || undefined,
    description: (clean(product?.description) || meta["og:description"] || meta["description"] || "").slice(0, 600) || undefined,
    partNumber: partNumber || undefined,
    imageUrl: image ? absolute(image, url) ?? undefined : undefined,
    bodyImageUrl: ((b) => (b ? absolute(b, url) ?? undefined : undefined))(bodyImage()),
    datasheetUrl: datasheetLink(main, url, model),
    sourceUrl: url,
    specs: dedupeSpecs(specs),
  };
}

// ---------- Into the library's own columns ----------
export const SPEC_COLUMNS = ["resolution", "lens", "sensor", "nightVision", "weatherRating", "powerInput", "storage", "channels", "readers", "authentication", "frameRate", "compression", "fov", "operatingTemp"] as const;
export type SpecColumn = (typeof SPEC_COLUMNS)[number];
const COLUMN_LABELS: [SpecColumn, RegExp][] = [
  ["resolution", /^(max(imum)?\.? )?(video |image |display )?resolution\b|^resolution/i],
  ["frameRate", /frames? per second|frame rate|^fps$/i],
  ["sensor", /^image sensor$|^sensor( type)?$|^image sensor size$/i],
  ["lens", /^lens( type)?$|^focal length$|^lens and focus$/i],
  ["fov", /field of view|^fov$|^angle of view/i],
  ["nightVision", /^ir( range| illumination)?|illumination range|night vision|^optimizedir/i],
  ["weatherRating", /^(ip|ingress|weather|environmental|protection|enclosure) ?(rating|protection|class)?$|^ik rating|^nema/i],
  ["powerInput", /^power( input| supply| consumption|$)|^power \(max\)|^poe$|^dc input|^electrical ratings|^power over ethernet/i],
  ["storage", /^storage(?! temp)|capacity|^edge storage/i],
  ["channels", /channels|cameras? support|number of cameras|camera licen[cs]es/i],
  ["readers", /^readers?( support| connections)?$|^reader (interface|ports)/i],
  ["authentication", /authentication|^credentials?( technology| support)?$|^carriers?$|^card technolog/i],
  ["compression", /^(video )?compression$|^video (encoding|codec)s?$/i],
  ["operatingTemp", /^operating( temperature| conditions)?$|^operating temp/i],
];
export function columnsFromSpecs(specs: Spec[]): Partial<Record<SpecColumn, string>> {
  const out: Partial<Record<SpecColumn, string>> = {};
  for (const s of specs) {
    const hit = COLUMN_LABELS.find(([, re]) => re.test(s.label.trim()));
    if (hit && !out[hit[0]] && s.value.length <= 200 && !/^(n\/?a|none|-+|—)$/i.test(s.value.trim())) out[hit[0]] = s.value;
  }
  return out;
}

// The library's category for what a supplier calls it (falls back to the product's name).
// The words are tried in order (the supplier's category, then the name, then the description): the
// first that says what it is wins, so a monitor "for CCTV cameras" stays a monitor.
export function libraryCategory(...words: (string | undefined)[]): string {
  for (const w of words) {
    const c = w ? categoryOf(w.toLowerCase()) : "other";
    if (c !== "other") return c;
  }
  return "other";
}
function categoryOf(t: string): string {
  if (/\bmonitors?\b|display|screen/.test(t) && !/camera|software/.test(t)) return "monitor";
  if (/storage|nas\b|san\b|raid|expansion/.test(t) && !/camera/.test(t)) return "storage";
  if (/intercom|door station|entry phone/.test(t)) return "intercom";
  if (/recorder|nvr|dvr/.test(t)) return "nvr";
  if (/server|workstation|appliance/.test(t)) return "server";
  if (/switch/.test(t) && !/key ?switch/.test(t)) return "switch";
  if (/camera|dome|bullet|ptz|thermal|panoramic|lens/.test(t)) return "camera";
  if (/access|reader|controller|lock|cylinder|credential|card|fob|biometric|face|padlock|escutcheon|exit device|panic|door/.test(t)) return "access-control";
  if (/software|vms|management|analytic/.test(t)) return "analytics";
  if (/\bups\b|power supply/.test(t)) return "ups";
  return "other";
}
export function systemFor(category: string): "VSS" | "EAC" | "Intercom" {
  return category === "access-control" ? "EAC" : category === "intercom" ? "Intercom" : "VSS";
}
