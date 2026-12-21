import dns from "dns/promises";
import net from "net";
import pool from "../db";

// EEST-058: how the Device Library reads suppliers' websites. Politely: the app names itself in the
// user agent, robots.txt is respected, at most one request per second goes to a site, and pages
// already read are cached (supplier_page_cache) and asked for again with their validators.

export const USER_AGENT = "EEST-OperationsCenter-DeviceLibrary/1.0 (E-Tech Systems Operations Center; reads product pages for its device library)";
const ROBOTS_TOKEN = "eest-operationscenter-devicelibrary";
const MIN_GAP_MS = 1000;
const TIMEOUT_MS = 30_000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

// A problem worth showing an admin as it is ("Last sync failed: <message>").
export class SiteError extends Error {}

// ---------- One request per second per site ----------
const nextSlot = new Map<string, number>();
async function waitForTurn(host: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(host) ?? 0);
  nextSlot.set(host, at + MIN_GAP_MS);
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
async function checkAddress(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new SiteError("Only http and https links can be read.");
  if (url.username || url.password) throw new SiteError("Links with a user name or password can't be read.");
  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(url.hostname, { all: true });
  } catch (err: any) {
    throw new SiteError(`Couldn't reach ${url.hostname} (${err?.code || "no address"}).`);
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new SiteError(`${url.hostname} isn't a public website.`);
}

// ---------- robots.txt ----------
type Rule = { allow: boolean; path: string };
const robotsCache = new Map<string, { at: number; rules: Rule[] }>();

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
  const hit = robotsCache.get(url.origin);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.rules;
  let rules: Rule[] = [];
  try {
    await waitForTurn(url.host);
    const res = await fetch(url.origin + "/robots.txt", { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
    // A missing robots.txt allows everything; one the site won't serve (401/403) means stay out.
    if (res.status === 401 || res.status === 403) {
      const text = await res.text();
      if (isChallenge(res.status, text)) throw new SiteError(`${url.hostname} blocks automated readers (a Cloudflare "Just a moment…" check), so it can't be read.`);
      rules = [{ allow: false, path: "/" }];
    } else if (res.ok) rules = parseRobots(await res.text());
  } catch (err) {
    if (err instanceof SiteError) throw err;
    throw new SiteError(`Couldn't reach ${url.hostname} (${networkCode(err)}).`);
  }
  robotsCache.set(url.origin, { at: Date.now(), rules });
  return rules;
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
    await checkAddress(url);
    const rules = await robotsFor(url);
    if (!robotsAllows(rules, url.pathname + url.search)) throw new SiteError(`${url.hostname}'s robots.txt doesn't allow reading ${url.pathname}.`);
    await waitForTurn(url.host);
    let res: Response;
    try {
      res = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.8", ...opts.headers }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new SiteError(`Couldn't reach ${url.hostname} (${networkCode(err)}).`);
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
const PARSE_VERSION = 2;
const unwrap = <T>(stored: any): T => stored.value as T;
export async function readPage<T>(url: string, parse: (html: string, finalUrl: string) => T, opts: { reuseHours?: number } = {}): Promise<PageResult<T>> {
  const cached = (await pool.query(`SELECT etag, last_modified, fetched_at, result FROM supplier_page_cache WHERE url = $1`, [url])).rows[0];
  // A result kept by an older reader is read again, so a reader fix reaches cached pages.
  const current = cached?.result?.__v === PARSE_VERSION;
  if (cached && current && opts.reuseHours && Date.now() - new Date(cached.fetched_at).getTime() < opts.reuseHours * 3600_000) {
    return { result: unwrap<T>(cached.result), url, fromCache: true };
  }
  const headers: Record<string, string> = { Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8" };
  if (current && cached?.etag) headers["If-None-Match"] = cached.etag;
  if (current && cached?.last_modified) headers["If-Modified-Since"] = cached.last_modified;
  const f = await request(url, { headers, maxBytes: MAX_PAGE_BYTES });
  if (f.status === 304 && cached && current) {
    await pool.query(`UPDATE supplier_page_cache SET fetched_at = now() WHERE url = $1`, [url]);
    return { result: unwrap<T>(cached.result), url, fromCache: true };
  }
  if (f.status !== 200) throw statusError(f);
  const result = parse(f.body.toString("utf8"), f.url);
  await pool.query(
    `INSERT INTO supplier_page_cache (url, etag, last_modified, fetched_at, result) VALUES ($1,$2,$3,now(),$4)
     ON CONFLICT (url) DO UPDATE SET etag = EXCLUDED.etag, last_modified = EXCLUDED.last_modified, fetched_at = now(), result = EXCLUDED.result`,
    [url, f.headers.get("etag"), f.headers.get("last-modified"), JSON.stringify({ __v: PARSE_VERSION, value: result })]
  );
  return { result, url: f.url, fromCache: false };
}

// A file (a product photo), under the same rules. Returns null when it isn't there any more.
export async function readFile(url: string): Promise<{ data: Buffer; type: string } | null> {
  const f = await request(url, { headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8" }, maxBytes: MAX_FILE_BYTES });
  if (f.status === 404 || f.status === 410) return null;
  if (f.status !== 200) throw statusError(f);
  return { data: f.body, type: f.headers.get("content-type") || "" };
}
