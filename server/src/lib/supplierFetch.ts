import { AsyncLocalStorage } from "async_hooks";
import dns from "dns/promises";
import net from "net";
import fs from "fs";
import path from "path";
import pool from "../db";

// EEST-058: how the Device Library reads suppliers' websites. Politely: the app names itself in the
// user agent, robots.txt is respected, at most one request per second goes to a site, and pages
// already read are cached (supplier_page_cache) and asked for again with their validators. A site
// whose robots.txt asks for a longer Crawl-delay gets that instead. Sites built by JavaScript (a
// supplier marked "needs a browser") are rendered in headless Chromium under the same rules.

export const USER_AGENT = "EEST-OperationsCenter-DeviceLibrary/1.0 (E-Tech Systems Operations Center; reads product pages for its device library)";
const ROBOTS_TOKEN = "eest-operationscenter-devicelibrary";
const MIN_GAP_MS = 1000;
const TIMEOUT_MS = 30_000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_CRAWL_DELAY_MS = 30_000;

// A problem worth showing an admin as it is ("Last sync failed: <message>").
export class SiteError extends Error {}
// A sync that ran past its time limit: not one page's problem, so readers don't skip past it.
export class SyncStopped extends Error {}

// ---------- One sync run ----------
// What the reads of one supplier's sync share: its time limit, its progress, and the sites' sitemaps.
export type SyncRun = {
  deadline: number;
  stopped?: string;
  stopMessage: string;
  progress: { done: number; total: number };
  // Pages not asked for again because the sitemap says they haven't changed, and pages asked for.
  skipped: number; requests: number;
  sitemaps: Map<string, Promise<Map<string, number>>>;
  revalidations: Map<string, number>;
};
export const syncRun = new AsyncLocalStorage<SyncRun>();
export function newSyncRun(limitMs: number, stopMessage: string): SyncRun {
  return { deadline: Date.now() + limitMs, stopMessage, progress: { done: 0, total: 0 }, skipped: 0, requests: 0, sitemaps: new Map(), revalidations: new Map() };
}
export function checkRun() {
  const run = syncRun.getStore();
  if (run && (run.stopped || Date.now() > run.deadline)) throw new SyncStopped(run.stopped || run.stopMessage);
}
// Work the progress counts ("Syncing · 87 of 152").
export function addWork(n: number) { const run = syncRun.getStore(); if (run) run.progress.total += n; }
export function workDone(n = 1) { const run = syncRun.getStore(); if (run) run.progress.done = Math.min(run.progress.total, run.progress.done + n); }

// ---------- One request per second per site ----------
const nextSlot = new Map<string, number>();
const crawlDelay = new Map<string, number>();   // host -> ms, from robots.txt
async function waitForTurn(host: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(host) ?? 0);
  nextSlot.set(host, at + Math.max(MIN_GAP_MS, crawlDelay.get(host) ?? 0));
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

// ---------- Only public addresses (an admin can paste any link) ----------
function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}
// Addresses are looked up once every 5 minutes per host, not for every request (several syncs at
// once would otherwise flood the resolver).
const dnsCache = new Map<string, { at: number; addresses: { address: string }[] }>();
async function lookup(hostname: string): Promise<{ address: string }[]> {
  const hit = dnsCache.get(hostname);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.addresses;
  let addresses: { address: string }[] | undefined;
  for (let attempt = 0; !addresses; attempt++) {
    try { addresses = await dns.lookup(hostname, { all: true }); } catch (err) {
      if (attempt >= 1) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  dnsCache.set(hostname, { at: Date.now(), addresses });
  return addresses;
}
async function checkAddress(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new SiteError("Only http and https links can be read.");
  if (url.username || url.password) throw new SiteError("Links with a user name or password can't be read.");
  let addresses: { address: string }[];
  try {
    addresses = await lookup(url.hostname);
  } catch (err: any) {
    throw new SiteError(`Couldn't reach ${url.hostname} (${err?.code || "no address"}).`);
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new SiteError(`${url.hostname} isn't a public website.`);
}

// ---------- robots.txt ----------
type Rule = { allow: boolean; path: string };
const robotsCache = new Map<string, { at: number; rules: Rule[]; sitemaps: string[] }>();

export function parseRobots(text: string): Rule[] {
  // Groups: consecutive User-agent lines, then their rules. Ours if it names us, else "*".
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!current) continue;
      if ((key === "allow" || key === "disallow") && value) current.rules.push({ allow: key === "allow", path: value });
    }
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== "*" && ROBOTS_TOKEN.includes(a)));
  const chosen = ours.length ? ours : groups.filter((g) => g.agents.includes("*"));
  return chosen.flatMap((g) => g.rules);
}
// Crawl-delay (seconds) for us or "*"; also honoured when it comes before any User-agent line.
export function parseCrawlDelay(text: string): number {
  let agents: string[] = [], lastWasAgent = false, delay = 0, ours = -1;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === "user-agent") { if (!lastWasAgent) agents = []; agents.push(value.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (key !== "crawl-delay") continue;
    const secs = Number(value);
    if (!Number.isFinite(secs) || secs <= 0) continue;
    if (agents.some((a) => a !== "*" && ROBOTS_TOKEN.includes(a))) ours = secs;
    else if (!agents.length || agents.includes("*")) delay = Math.max(delay, secs);
  }
  return ours >= 0 ? ours : delay;
}
function ruleMatches(rulePath: string, path: string): boolean {
  const anchored = rulePath.endsWith("$");
  const body = (anchored ? rulePath.slice(0, -1) : rulePath).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp("^" + body + (anchored ? "$" : "")).test(path);
}
export function robotsAllows(rules: Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}
async function robotsFor(url: URL): Promise<Rule[]> {
  return (await robotsEntry(url)).rules;
}
async function robotsEntry(url: URL): Promise<{ rules: Rule[]; sitemaps: string[] }> {
  const hit = robotsCache.get(url.origin);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit;
  let rules: Rule[] = [];
  let sitemaps: string[] = [];
  try {
    await waitForTurn(url.host);
    const res = await fetch(url.origin + "/robots.txt", { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
    // A missing robots.txt allows everything; one the site won't serve (401/403) means stay out.
    if (res.status === 401 || res.status === 403) {
      const text = await res.text();
      if (isChallenge(res.status, text)) throw new SiteError(`${url.hostname} blocks automated readers (a Cloudflare "Just a moment…" check), so it can't be read.`);
      rules = [{ allow: false, path: "/" }];
    } else if (res.ok) {
      const text = await res.text();
      // A site that answers every address with its app page (no robots.txt) has no rules.
      if (!/^\s*</.test(text)) {
        rules = parseRobots(text);
        sitemaps = [...text.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
        crawlDelay.set(url.host, Math.min(MAX_CRAWL_DELAY_MS, parseCrawlDelay(text) * 1000));
      }
    }
  } catch (err) {
    if (err instanceof SiteError) throw err;
    throw new SiteError(`Couldn't reach ${url.hostname} (${networkCode(err)}).`);
  }
  const entry = { at: Date.now(), rules, sitemaps };
  robotsCache.set(url.origin, entry);
  return entry;
}

function isChallenge(status: number, body: string): boolean {
  return (status === 403 || status === 503 || status === 429) && /Just a moment|cf_chl_opt|challenge-platform|Attention Required/i.test(body.slice(0, 20000));
}
function networkCode(err: unknown): string {
  const e = err as any;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "no answer in 30 seconds";
  return e?.cause?.code || e?.code || e?.message || "network error";
}

// ---------- Requests ----------
type Fetched = { status: number; url: string; body: Buffer; headers: Headers };

async function request(input: string, opts: { headers?: Record<string, string>; maxBytes: number }): Promise<Fetched> {
  let url: URL;
  try { url = new URL(input); } catch { throw new SiteError(`That isn't a web address: ${input}`); }
  for (let hop = 0; hop < 6; hop++) {
    checkRun();
    await checkAddress(url);
    const rules = await robotsFor(url);
    if (!robotsAllows(rules, url.pathname + url.search)) throw new SiteError(`${url.hostname}'s robots.txt doesn't allow reading ${url.pathname}.`);
    await waitForTurn(url.host);
    checkRun();
    const run = syncRun.getStore();
    if (run) run.requests++;
    let res: Response | undefined;
    // A connection that fails outright (reset, refused, timed out before connecting) is tried once more.
    for (let attempt = 0; !res; attempt++) {
      try {
        res = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.8", ...opts.headers }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (err) {
        const code = networkCode(err);
        if (attempt >= 1 || !/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET/.test(code)) throw new SiteError(`Couldn't reach ${url.hostname} (${code}).`);
        await new Promise((r) => setTimeout(r, 2000));
        await waitForTurn(url.host);
        checkRun();
      }
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    const body = await readLimited(res, opts.maxBytes);
    if (isChallenge(res.status, body.toString("utf8"))) throw new SiteError(`${url.hostname} blocks automated readers (a Cloudflare "Just a moment…" check), so it can't be read.`);
    return { status: res.status, url: url.toString(), body, headers: res.headers };
  }
  throw new SiteError(`Too many redirects from ${input}.`);
}
async function readLimited(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw new SiteError(`A page was larger than ${Math.round(max / 1048576)} MB.`); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
function statusError(f: Fetched): SiteError {
  const u = new URL(f.url);
  return new SiteError(f.status === 404 ? `${u.hostname}${u.pathname} no longer exists (404).` : `${u.hostname} answered ${f.status} for ${u.pathname}.`);
}

export type PageResult<T> = { result: T; url: string; fromCache: boolean };

// Reads a page and returns what parse takes from it. The result is cached with the page's ETag and
// Last-Modified: a page that hasn't changed (304) isn't parsed again. reuseHours > 0 skips the
// request altogether when the page was read that recently (product pages during one week).
// Bump when a reader changes what it takes from a page.
const PARSE_VERSION = 3;
const unwrap = <T>(stored: any): T => stored.value as T;
export type Rendered = { frames: { url: string; html: string }[]; opened: string[] };
type ReadOpts = {
  reuseHours?: number;
  // What the parse takes: a page read as a listing and as a product keeps one result for each.
  kind?: string;
  // Render the page in headless Chromium first (a site built by JavaScript).
  browser?: { waitFor?: string; captureClick?: string };
  // Don't consult the sitemap (reading the sitemap itself).
  noSitemap?: boolean;
};
export async function readPage<T>(url: string, parse: (html: string, finalUrl: string, rendered?: Rendered) => T, opts: ReadOpts = {}): Promise<PageResult<T>> {
  const kind = opts.kind ?? "page";
  const key = kind === "page" ? url : `${kind}:${url}`;
  const cached = (await pool.query(`SELECT etag, last_modified, fetched_at, result FROM supplier_page_cache WHERE url = $1`, [key])).rows[0];
  // A result kept by an older reader is read again, so a reader fix reaches cached pages.
  const current = cached?.result?.__v === PARSE_VERSION;
  if (cached && current && opts.reuseHours && Date.now() - new Date(cached.fetched_at).getTime() < opts.reuseHours * 3600_000) {
    return { result: unwrap<T>(cached.result), url, fromCache: true };
  }
  checkRun();
  // The site's sitemap says the page hasn't changed since it was read: not asked for again.
  if (cached && current && !opts.browser && !opts.noSitemap) {
    const lastmod = await sitemapLastmod(url);
    if (lastmod !== undefined && lastmod <= new Date(cached.fetched_at).getTime()) {
      const run = syncRun.getStore();
      if (run) run.skipped++;
      return { result: unwrap<T>(cached.result), url, fromCache: true };
    }
  }
  if (opts.browser) {
    const r = await renderPage(url, opts.browser);
    const result = parse(r.html, r.url, { frames: r.frames, opened: r.opened });
    await saveCache(key, null, null, result);
    return { result, url: r.url, fromCache: false };
  }
  const headers: Record<string, string> = { Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8" };
  if (current && cached?.etag) headers["If-None-Match"] = cached.etag;
  if (current && cached?.last_modified) headers["If-Modified-Since"] = cached.last_modified;
  const f = await request(url, { headers, maxBytes: MAX_PAGE_BYTES });
  if (f.status === 304 && cached && current) {
    await pool.query(`UPDATE supplier_page_cache SET fetched_at = now() WHERE url = $1`, [key]);
    return { result: unwrap<T>(cached.result), url, fromCache: true };
  }
  if (f.status !== 200) throw statusError(f);
  const result = parse(f.body.toString("utf8"), f.url);
  await saveCache(key, f.headers.get("etag"), f.headers.get("last-modified"), result);
  return { result, url: f.url, fromCache: false };
}
async function saveCache(key: string, etag: string | null, lastModified: string | null, result: unknown) {
  await pool.query(
    `INSERT INTO supplier_page_cache (url, etag, last_modified, fetched_at, result) VALUES ($1,$2,$3,now(),$4)
     ON CONFLICT (url) DO UPDATE SET etag = EXCLUDED.etag, last_modified = EXCLUDED.last_modified, fetched_at = now(), result = EXCLUDED.result`,
    [key, etag, lastModified, JSON.stringify({ __v: PARSE_VERSION, value: result })]
  );
}
// ---------- Sitemaps: when each page last changed ----------
// Loaded once per sync and site, and only when it saves work: after a few cached pages of that site
// have needed asking again. Sitemap files are themselves read with their validators.
const SITEMAP_AFTER = 5;
const MAX_SITEMAP_FILES = 20;
const pageKey = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, "").toLowerCase()}${x.pathname.replace(/\/+$/, "")}${x.search}`;
  } catch { return u; }
};
async function sitemapLastmod(url: string): Promise<number | undefined> {
  const run = syncRun.getStore();
  if (!run) return undefined;
  let origin: string;
  try { origin = new URL(url).origin; } catch { return undefined; }
  if (!run.sitemaps.has(origin)) {
    const seen = (run.revalidations.get(origin) ?? 0) + 1;
    run.revalidations.set(origin, seen);
    if (seen < SITEMAP_AFTER) return undefined;
    run.sitemaps.set(origin, loadSitemaps(origin, new URL(url).pathname).catch(() => new Map()));
  }
  return (await run.sitemaps.get(origin)!).get(pageKey(url));
}
async function loadSitemaps(origin: string, pagePath: string): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  const robots = await robotsEntry(new URL(origin)).catch(() => ({ sitemaps: [] as string[] }));
  let listed = robots.sitemaps;
  // One sitemap per language or region (/en-us/sitemap.xml, /de-de/…): only the one for this section.
  const dir = (u: string) => { try { return new URL(u).pathname.replace(/[^/]*$/, ""); } catch { return "/"; } };
  const ours = listed.filter((u) => dir(u) !== "/" && pagePath.startsWith(dir(u)));
  if (listed.length > 2 && ours.length) listed = ours;
  const queue = listed.length ? [...listed] : [`${origin}/sitemap.xml`];
  const seen = new Set<string>();
  const host = new URL(origin).hostname.replace(/^www\./, "");
  while (queue.length && seen.size < MAX_SITEMAP_FILES) {
    const file = queue.shift()!;
    if (seen.has(file) || /\.gz$/i.test(file)) continue;
    try { if (new URL(file).hostname.replace(/^www\./, "") !== host) continue; } catch { continue; }
    seen.add(file);
    try {
      const page = await readPage(file, (xml) => {
        const entries: [string, number][] = [];
        const children: string[] = [];
        const isIndex = /<sitemapindex\b/i.test(xml);
        for (const m of xml.matchAll(/<(url|sitemap)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
          const loc = m[2].match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i)?.[1]?.replace(/&amp;/g, "&");
          if (!loc) continue;
          if (isIndex || m[1].toLowerCase() === "sitemap") { children.push(loc); continue; }
          const when = Date.parse(m[2].match(/<lastmod>\s*([^<\s]+)/i)?.[1] || "");
          if (Number.isFinite(when)) entries.push([loc, when]);
        }
        return { entries, children };
      }, { kind: "sitemap-dates", noSitemap: true });
      for (const [loc, when] of page.result.entries) dates.set(pageKey(loc), when);
      queue.push(...page.result.children);
    } catch (err) {
      if (err instanceof SyncStopped) throw err;
      /* no sitemap, or one that can't be read: pages are asked for as usual */
    }
  }
  return dates;
}

// What was remembered about a URL (e.g. "this datasheet has no photo"), if newer than maxHours.
export async function remembered<T>(kind: string, url: string, maxHours: number): Promise<{ value: T } | null> {
  const r = (await pool.query(`SELECT fetched_at, result FROM supplier_page_cache WHERE url = $1`, [`${kind}:${url}`])).rows[0];
  if (!r || r.result?.__v !== PARSE_VERSION || Date.now() - new Date(r.fetched_at).getTime() > maxHours * 3600_000) return null;
  return { value: unwrap<T>(r.result) };
}
export const remember = (kind: string, url: string, value: unknown) => saveCache(`${kind}:${url}`, null, null, value);

// A file (a product photo, or a datasheet PDF), under the same rules. Returns null when it isn't there any more.
export async function readFile(url: string, what: "image" | "pdf" = "image"): Promise<{ data: Buffer; type: string } | null> {
  const accept = what === "pdf" ? "application/pdf,*/*;q=0.5" : "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8";
  const f = await request(url, { headers: { Accept: accept }, maxBytes: what === "pdf" ? MAX_PDF_BYTES : MAX_FILE_BYTES });
  if (f.status === 404 || f.status === 410) return null;
  if (f.status !== 200) throw statusError(f);
  return { data: f.body, type: f.headers.get("content-type") || "" };
}

// ---------- Headless Chromium, for suppliers marked "needs a browser" ----------
// Started only while such a supplier syncs (holdBrowser), and closed when the last one finishes.
// Railway installs Chromium in the build (server/nixpacks.toml); CHROMIUM_PATH can point at another.
type Browser = import("playwright-core").Browser;
let browser: Promise<Browser> | null = null;
let holders = 0;
function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const names = process.platform === "win32" ? ["chrome.exe", "chromium.exe"] : ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"];
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const n of names) if (fs.existsSync(path.join(dir, n))) return path.join(dir, n);
  }
  return undefined;
}
export function holdBrowser(): () => Promise<void> {
  holders++;
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    if (--holders > 0 || !browser) return;
    const b = browser;
    browser = null;
    await (await b.catch(() => null))?.close().catch(() => {});
  };
}
async function getBrowser(): Promise<Browser> {
  if (!holders) throw new Error("renderPage needs holdBrowser()");
  if (!browser) {
    browser = (async () => {
      const { chromium } = await import("playwright-core");
      const executablePath = chromiumPath();
      try {
        return await chromium.launch({ executablePath, headless: true, args: ["--disable-dev-shm-usage", "--no-first-run"] });
      } catch (err) {
        throw new SiteError(`This supplier's site needs a browser to read, and Chromium couldn't start on the server (${executablePath ? (err instanceof Error ? err.message.split("\n")[0] : String(err)) : "none installed; set CHROMIUM_PATH"}).`);
      }
    })();
    browser.catch(() => { browser = null; });
  }
  return browser;
}
// A host the page's own scripts may call: public addresses only.
const hostOk = new Map<string, Promise<boolean>>();
function publicHost(hostname: string): Promise<boolean> {
  let hit = hostOk.get(hostname);
  if (!hit) {
    hit = dns.lookup(hostname, { all: true }).then((a) => a.length > 0 && !a.some((x) => isPrivateAddress(x.address))).catch(() => false);
    hostOk.set(hostname, hit);
  }
  return hit;
}
type RenderResult = { status: number; url: string; html: string; frames: { url: string; html: string }[]; opened: string[] };
// Renders a page: the same robots.txt, address and one-a-second rules as a plain read. Pictures,
// fonts and media aren't loaded (only their links are wanted). captureClick: a button whose
// window.open() link is wanted (e.g. "Download Datasheet").
export async function renderPage(input: string, opts: { waitFor?: string; captureClick?: string } = {}): Promise<RenderResult> {
  let url: URL;
  try { url = new URL(input); } catch { throw new SiteError(`That isn't a web address: ${input}`); }
  checkRun();
  await checkAddress(url);
  if (!robotsAllows(await robotsFor(url), url.pathname + url.search)) throw new SiteError(`${url.hostname}'s robots.txt doesn't allow reading ${url.pathname}.`);
  const b = await getBrowser();
  await waitForTurn(url.host);
  checkRun();
  const run = syncRun.getStore();
  if (run) run.requests++;
  const context = await b.newContext({ userAgent: USER_AGENT, locale: "en-US", serviceWorkers: "block", acceptDownloads: false });
  try {
    await context.addInitScript(() => {
      (window as any).__eestOpened = [];
      window.open = ((u?: string | URL) => { (window as any).__eestOpened.push(String(u ?? "")); return null; }) as typeof window.open;
    });
    await context.route("**/*", async (route) => {
      const req = route.request();
      if (["image", "media", "font"].includes(req.resourceType())) return route.abort();
      let u: URL;
      try { u = new URL(req.url()); } catch { return route.abort(); }
      if (u.protocol === "data:" || u.protocol === "blob:") return route.continue();
      if ((u.protocol !== "https:" && u.protocol !== "http:") || !(await publicHost(u.hostname))) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    let res;
    try {
      res = await page.goto(url.toString(), { waitUntil: "load", timeout: TIMEOUT_MS * 1.5 });
    } catch (err) {
      throw new SiteError(`Couldn't load ${url.hostname}${url.pathname} in the browser (${err instanceof Error ? err.message.split("\n")[0] : String(err)}).`);
    }
    const status = res?.status() ?? 200;
    if (status >= 400) {
      const fake = { status, url: page.url(), body: Buffer.alloc(0), headers: new Headers() };
      throw statusError(fake);
    }
    if (opts.waitFor) await page.waitForSelector(opts.waitFor, { timeout: 20_000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    let opened: string[] = [];
    if (opts.captureClick) {
      const button = page.getByRole("button", { name: opts.captureClick });
      if (await button.count().catch(() => 0)) {
        await button.first().click({ timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(500);
        opened = await page.evaluate(() => (window as any).__eestOpened as string[]).catch(() => []);
      }
    }
    const html = await page.content();
    const frames: { url: string; html: string }[] = [];
    for (const f of page.frames()) {
      if (f === page.mainFrame() || !/^https?:/.test(f.url())) continue;
      frames.push({ url: f.url(), html: await f.content().catch(() => "") });
    }
    return { status, url: page.url(), html, frames, opened };
  } finally {
    await context.close().catch(() => {});
  }
}
