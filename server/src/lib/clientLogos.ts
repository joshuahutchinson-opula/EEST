import zlib from "zlib";
import pool from "../db";

// Client logos (INT-7), added once and shown the same in EEST and CAMS. A client has up to four PNG
// files (the full logo and the icon, each a light-theme and an optional dark-theme version) and,
// for each logo and theme, how it shows: original, dark (the dark-theme file, dark theme only),
// invert, recolour (one colour, keeping shape and transparency) or backing (the original on a
// rounded backing colour). The files are never changed; the choice is applied when shown. They
// sync with the linked CAMS client both ways, latest change wins (logos_updated_at).

export const LOGO_MAX_BYTES = 400 * 1024;
export const LOGO_MODES = ["original", "dark", "invert", "recolour", "backing"] as const;
export type LogoMode = (typeof LOGO_MODES)[number];
export interface LogoChoice { mode: LogoMode; color?: string }
export interface LogoDisplay { full?: { light?: LogoChoice; dark?: LogoChoice }; icon?: { light?: LogoChoice; dark?: LogoChoice } }
export interface ClientLogos {
  full: string | null; fullDark: string | null; icon: string | null; iconDark: string | null;
  display: LogoDisplay | null; updatedAt: string | null;
  // INT-15: which files have the uploaded original kept beside them (background removed).
  originals?: Partial<Record<FileKey, true>>;
}

const COLUMNS = { full: "logo_full", fullDark: "logo_full_dark", icon: "logo_icon", iconDark: "logo_icon_dark" } as const;
type FileKey = keyof typeof COLUMNS;
export const LOGO_FILE_KEYS = Object.keys(COLUMNS) as FileKey[];

export class LogoError extends Error {}

// A PNG data URL of at most 400 KB, or null. Anything else is refused.
export function cleanLogoFile(v: unknown, label: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  const m = typeof v === "string" && v.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) throw new LogoError(`${label} must be a PNG image`);
  const bytes = Math.floor((m[1].length * 3) / 4) - (m[1].endsWith("==") ? 2 : m[1].endsWith("=") ? 1 : 0);
  if (bytes > LOGO_MAX_BYTES) throw new LogoError(`${label} is too large: logos must be at most 400 KB`);
  return v as string;
}

export function cleanLogoDisplay(v: unknown): LogoDisplay | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw new LogoError("Logo display isn't valid");
  const out: LogoDisplay = {};
  for (const kind of ["full", "icon"] as const) {
    const k = (v as any)[kind];
    if (k === undefined || k === null) continue;
    if (typeof k !== "object") throw new LogoError("Logo display isn't valid");
    out[kind] = {};
    for (const theme of ["light", "dark"] as const) {
      const d = k[theme];
      if (d === undefined || d === null) continue;
      if (typeof d !== "object" || !LOGO_MODES.includes(d.mode) || (theme === "light" && d.mode === "dark")) throw new LogoError("Logo display isn't valid");
      if (d.color != null && !/^#[0-9a-fA-F]{6}$/.test(String(d.color))) throw new LogoError("Logo colours must be like #ffffff");
      out[kind]![theme] = { mode: d.mode, ...((d.mode === "recolour" || d.mode === "backing") && d.color ? { color: String(d.color).toLowerCase() } : {}) };
    }
  }
  return out;
}

// The choice for one logo on one theme. Defaults: light = original; dark = the dark version if
// there is one, else on a white backing. "dark" without a dark file shows the original.
export function logoChoice(display: LogoDisplay | null | undefined, kind: "full" | "icon", theme: "light" | "dark", hasDark: boolean): LogoChoice {
  let d = display?.[kind]?.[theme];
  if (!d?.mode) d = theme === "dark" ? (hasDark ? { mode: "dark" } : { mode: "backing", color: "#ffffff" }) : { mode: "original" };
  if (d.mode === "dark" && (theme !== "dark" || !hasDark)) d = { mode: "original" };
  return d;
}

export const mapLogos = (r: any): ClientLogos => {
  const originals: Partial<Record<FileKey, true>> = {};
  for (const key of LOGO_FILE_KEYS) if (r[`${COLUMNS[key]}_original`] && r[COLUMNS[key]]) originals[key] = true;
  return {
    full: r.logo_full || null, fullDark: r.logo_full_dark || null, icon: r.logo_icon || null, iconDark: r.logo_icon_dark || null,
    display: r.logo_display || null, updatedAt: r.logos_updated_at ? new Date(r.logos_updated_at).toISOString() : null,
    ...(Object.keys(originals).length ? { originals } : {}),
  };
};

// For lists: whether each original is there, without sending the files themselves.
export const LOGO_ORIGINAL_FLAGS = LOGO_FILE_KEYS.map((k) => `(${COLUMNS[k]}_original IS NOT NULL) AS ${COLUMNS[k]}_original`).join(", ");

// INT-15: the kept originals, for an admin switching a logo back. Only those still kept.
export async function clientLogoOriginals(clientId: string): Promise<Partial<Record<FileKey, string>> | null> {
  const r = (await pool.query(`SELECT ${LOGO_FILE_KEYS.map((k) => `${COLUMNS[k]}, ${COLUMNS[k]}_original`).join(", ")} FROM clients WHERE id::text = $1`, [clientId])).rows[0];
  if (!r) return null;
  const out: Partial<Record<FileKey, string>> = {};
  for (const key of LOGO_FILE_KEYS) if (r[COLUMNS[key]] && r[`${COLUMNS[key]}_original`]) out[key] = r[`${COLUMNS[key]}_original`];
  return out;
}
export const hasLogos = (l: ClientLogos) => !!(l.full || l.fullDark || l.icon || l.iconDark);

// Saves a client's logos from EEST's form (stamped now). Returns the saved set.
export async function saveClientLogos(clientId: string, input: any): Promise<ClientLogos | null> {
  const sets: string[] = [], values: unknown[] = [clientId];
  const labels: Record<FileKey, string> = { full: "The full logo (light)", fullDark: "The full logo (dark)", icon: "The icon (light)", iconDark: "The icon (dark)" };
  for (const key of LOGO_FILE_KEYS) {
    if (!(key in (input ?? {}))) continue;
    const file = cleanLogoFile(input[key], labels[key]);
    values.push(file);
    sets.push(`${COLUMNS[key]} = $${values.length}`);
    // INT-15: a new file replaces the kept original; the original comes along only when the new
    // file is the original with its background removed.
    const orig = file && input.originals && typeof input.originals === "object" ? cleanLogoFile(input.originals[key], `${labels[key]}, as uploaded,`) : null;
    values.push(orig);
    sets.push(`${COLUMNS[key]}_original = $${values.length}`);
  }
  if ("display" in (input ?? {})) {
    const d = cleanLogoDisplay(input.display);
    values.push(d ? JSON.stringify(d) : null);
    sets.push(`logo_display = $${values.length}`);
  }
  if (!sets.length) throw new LogoError("Nothing to save");
  const r = (await pool.query(`UPDATE clients SET ${sets.join(", ")}, logos_updated_at = NOW(), updated_at = NOW() WHERE id::text = $1 RETURNING *`, values)).rows[0];
  return r ? mapLogos(r) : null;
}

// --- Sync with CAMS (its names: full, full_dark, icon, icon_dark, display, updated_at) ---------

export const logosForCams = (l: ClientLogos) => ({ full: l.full, full_dark: l.fullDark, icon: l.icon, icon_dark: l.iconDark, display: l.display, updated_at: l.updatedAt });

// A set from CAMS, applied only when it's newer than EEST's (or EEST has none). Bad files are skipped.
export async function applyCamsLogos(clientId: string, logos: any): Promise<boolean> {
  if (!logos || typeof logos !== "object") return false;
  const at = logos.updated_at ? new Date(logos.updated_at) : null;
  if (!at || Number.isNaN(at.getTime())) return false;
  let files: string[];
  let display: LogoDisplay | null;
  try {
    files = [cleanLogoFile(logos.full, "full"), cleanLogoFile(logos.full_dark, "full_dark"), cleanLogoFile(logos.icon, "icon"), cleanLogoFile(logos.icon_dark, "icon_dark")] as string[];
    display = cleanLogoDisplay(logos.display);
  } catch { return false; }
  const r = await pool.query(
    `UPDATE clients SET logo_full = $2, logo_full_dark = $3, logo_icon = $4, logo_icon_dark = $5, logo_display = $6, logos_updated_at = $7,
       logo_full_original = NULL, logo_full_dark_original = NULL, logo_icon_original = NULL, logo_icon_dark_original = NULL
     WHERE id = $1 AND (logos_updated_at IS NULL OR logos_updated_at < $7)`,
    [clientId, ...files, display ? JSON.stringify(display) : null, at]
  );
  return (r.rowCount ?? 0) > 0;
}

// --- Reports and exports ------------------------------------------------------------------------
// Client-facing files print on white, so the light-theme choice is used. The full logo, else the
// icon; null when the client has neither.

export async function clientReportLogo(clientId: string | null | undefined): Promise<Buffer | null> {
  if (!clientId) return null;
  const r = (await pool.query(`SELECT logo_full, logo_full_dark, logo_icon, logo_icon_dark, logo_display, logos_updated_at FROM clients WHERE id::text = $1`, [clientId]).catch(() => ({ rows: [] as any[] }))).rows[0];
  if (!r) return null;
  const l = mapLogos(r);
  const kind = l.full ? "full" : l.icon ? "icon" : null;
  if (!kind) return null;
  const png = Buffer.from(String(kind === "full" ? l.full : l.icon).split(",")[1], "base64");
  const choice = logoChoice(l.display, kind, "light", false);
  if (choice.mode === "original" || choice.mode === "dark") return png;
  try { return transformPng(png, choice) ?? png; } catch { return png; }
}

// A client's logo for a report, looked up by project.
export async function projectClientLogo(projectId: string | null | undefined): Promise<Buffer | null> {
  if (!projectId) return null;
  const p = (await pool.query(`SELECT client_id FROM projects WHERE id::text = $1`, [projectId]).catch(() => ({ rows: [] as any[] }))).rows[0];
  return clientReportLogo(p?.client_id);
}

// Invert, recolour or put on a backing an 8-bit RGBA, non-interlaced PNG (what both apps' logo
// processing makes). null for any other kind of PNG (the caller then uses the original).
function transformPng(png: Buffer, choice: LogoChoice): Buffer | null {
  const SIG = png.subarray(0, 8);
  if (!SIG.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return null;
  let pos = 8, width = 0, height = 0;
  const idat: Buffer[] = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos), type = png.toString("latin1", pos + 4, pos + 8), data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) return null; // 8-bit RGBA, not interlaced
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!width || !height) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const px = Buffer.alloc(stride * height);
  // Undo the per-row filters.
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? px[y * stride + x - 4] : 0, b = y > 0 ? px[(y - 1) * stride + x] : 0, c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v & 255;
    }
  }
  const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  let outW = width, outH = height, out = px;
  if (choice.mode === "invert") {
    for (let i = 0; i < px.length; i += 4) { px[i] = 255 - px[i]; px[i + 1] = 255 - px[i + 1]; px[i + 2] = 255 - px[i + 2]; }
  } else if (choice.mode === "recolour") {
    const [r, g, b] = hex(choice.color || "#000000");
    for (let i = 0; i < px.length; i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; }
  } else if (choice.mode === "backing") {
    // The logo on a solid backing with a margin (the rounded corners don't matter on paper).
    const [r, g, b] = hex(choice.color || "#ffffff");
    const pad = Math.max(4, Math.round(Math.min(width, height) * 0.12));
    outW = width + pad * 2; outH = height + pad * 2;
    out = Buffer.alloc(outW * outH * 4);
    for (let i = 0; i < out.length; i += 4) { out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255; }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4, d = ((y + pad) * outW + x + pad) * 4, al = px[s + 3] / 255;
      for (let k = 0; k < 3; k++) out[d + k] = Math.round(px[s + k] * al + out[d + k] * (1 - al));
    }
  }
  // Re-encode with no filters.
  const rows = Buffer.alloc((outW * 4 + 1) * outH);
  for (let y = 0; y < outH; y++) out.copy(rows, y * (outW * 4 + 1) + 1, y * outW * 4, (y + 1) * outW * 4);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(outW, 0); ihdr.writeUInt32BE(outH, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

let CRC_TABLE: number[] | null = null;
function crc32(buf: Buffer): number {
  if (!CRC_TABLE) {
    CRC_TABLE = [];
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE.push(c >>> 0); }
  }
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
