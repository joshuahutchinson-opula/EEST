import fs from "fs";
import path from "path";
import sharp from "sharp";
import pool from "../db";

// EEST-067 / EEST-068: a device photo's plain background taken out, precisely, or the original kept.
//
// 1. The background colour is the median of the photo's edge pixels, in Lab. The edge must be one plain
//    colour (90% of it close to that median); the tolerance comes from how much the edge colour actually
//    varies: 3 × its standard deviation (ΔE, CIE76), clamped to 6–18.
// 2. Edges are found first (a Sobel gradient of the photo's lightness, the greyscale read with sharp). The
//    fill from the photo's border only takes pixels within the tolerance of the background and never
//    crosses a clear edge, so a light product's outline stops it even when its colour is close.
// 3. Only a 1 px band on the background side of the cut is softened (pixels within the tolerance, next to
//    the removed background). Product pixels are never changed and never made see-through.
// 4. Soft shadows aren't background (they're darker than the tolerance) and stay as they are.
// 5. The original is kept, with a reason, when the cut wouldn't be clean: more than 80% or less than 5%
//    removed; the product left in several separate pieces; the fill reaching inside the product's outline
//    (narrow inlets); or the product's colour close to the background along much of its outline (white on
//    white, or a fading shadow or reflection the cut would run through).
//
// Files: <name>.webp is the photo as stored (the original), <name>.cutv2.png the cut-out (PNG with
// transparency). Each photo's result is kept in photo_cutouts (cut, or kept with its reason).

export const ALGO = 2;
const MAX_REMOVED = 0.8, MIN_REMOVED = 0.05;
const PIECE_SHARE = 0.001;       // a separate piece counts when it's at least 0.1% of the product (a cut-through reflection too)
const INLET_RADIUS = 5;          // background reaching into a gap narrower than ~11 px is "inside the outline"
const MAX_INLET_SHARE = 0.015;   // … allowed up to 1.5% of the product's area
const MAX_CLOSE_OUTLINE = 0.1;   // white on white: over 10% of the cut with the product still faint 3 px inside

// ---------- Lab ----------
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
function toLab(px: Buffer, n: number) {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const r = LIN[px[p * 4]], g = LIN[px[p * 4 + 1]], b = LIN[px[p * 4 + 2]];
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    L[p] = 116 * y - 16; A[p] = 500 * (x - y); B[p] = 200 * (y - z);
  }
  return { L, A, B };
}
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };

export type CutResult = { status: "cut"; png: Buffer; removedShare: number } | { status: "kept"; reason: string; removedShare?: number };

// A square max filter (dilation) of a 0/1 mask, separable.
function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (m[y * w + x]) last = x; t[y * w + x] = x - last <= r ? 1 : 0; } last = 1e9; for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) last = x; if (last - x <= r) t[y * w + x] = 1; } }
  for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (t[y * w + x]) last = y; o[y * w + x] = y - last <= r ? 1 : 0; } last = 1e9; for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) last = y; if (last - y <= r) o[y * w + x] = 1; } }
  return o;
}
const invert = (m: Uint8Array) => m.map((v) => (v ? 0 : 1)) as Uint8Array;

// Connected pieces (8-connected) of a mask: the size of each, and each pixel's piece.
function pieces(m: Uint8Array, w: number, h: number) {
  const id = new Int32Array(w * h).fill(-1), sizes: number[] = [], stack = new Int32Array(w * h);
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || id[s] >= 0) continue;
    const k = sizes.length; let top = 0, n = 0; stack[top++] = s; id[s] = k;
    while (top) {
      const p = stack[--top]; n++; const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx; if (m[q] && id[q] < 0) { id[q] = k; stack[top++] = q; }
      }
    }
    sizes.push(n);
  }
  return { id, sizes };
}

// The cut-out of RGBA pixels, or the reason the original should be kept.
export function cutOutPixels(px: Buffer, w: number, h: number, grey: Buffer): CutResult {
  const n = w * h;
  const { L, A, B } = toLab(px, n);
  const ring: number[] = [];
  for (let x = 0; x < w; x++) ring.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) ring.push(y * w, y * w + w - 1);
  if (ring.filter((p) => px[p * 4 + 3] < 250).length > ring.length * 0.5) return { status: "kept", reason: "The photo already has a see-through background" };
  // 1. Background colour and tolerance.
  const bg = [median(ring.map((p) => L[p])), median(ring.map((p) => A[p])), median(ring.map((p) => B[p]))];
  const de = (p: number) => Math.sqrt((L[p] - bg[0]) ** 2 + (A[p] - bg[1]) ** 2 + (B[p] - bg[2]) ** 2);
  const near = ring.filter((p) => de(p) <= 10);
  if (near.length < ring.length * 0.9) return { status: "kept", reason: "The background isn't one plain colour" };
  const sd = Math.sqrt(near.reduce((s, p) => s + de(p) ** 2, 0) / near.length);
  const tol = Math.min(18, Math.max(6, 3 * sd));
  const sdL = Math.sqrt(near.reduce((s, p) => s + (L[p] - bg[0]) ** 2, 0) / near.length);
  // 2. Clear edges: the Sobel gradient of the greyscale, in grey levels per pixel.
  const edgeAt = Math.min(12, Math.max(5, 4 * sdL * 2.55));
  const mag = new Float32Array(n), dir = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const g = (dx: number, dy: number) => grey[(y + dy) * w + x + dx];
    const gx = g(1, -1) + 2 * g(1, 0) + g(1, 1) - g(-1, -1) - 2 * g(-1, 0) - g(-1, 1);
    const gy = g(-1, 1) + 2 * g(0, 1) + g(1, 1) - g(-1, -1) - 2 * g(0, -1) - g(1, -1);
    mag[y * w + x] = Math.sqrt(gx * gx + gy * gy) / 4;
    // The gradient's direction, to the nearest 45°: 0 across x, 1 diagonal, 2 across y, 3 the other diagonal.
    const a = ((Math.atan2(gy, gx) * 180) / Math.PI + 180) % 180;
    dir[y * w + x] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3;
  }
  // Thin the edges to their strongest pixel across the edge (non-maximum suppression), so the line is one
  // pixel wide and the background-coloured pixel beside it isn't mistaken for the outline.
  const STEP = [[1, 0], [1, 1], [0, 1], [-1, 1]];
  const edge = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, m = mag[p];
    if (m <= edgeAt) continue;
    const [dx, dy] = STEP[dir[p]];
    if (m > mag[p - dy * w - dx] && m >= mag[p + dy * w + dx]) edge[p] = 1;
  }
  // The fill from the border.
  // 4. Shadows stay: a pixel noticeably darker than the background without a shift in colour is a shadow or
  // reflection (or a light grey product face) and is never taken, however close its colour.
  const shadeAt = Math.max(2, 2 * sdL);
  const shade = (p: number) => bg[0] - L[p] > shadeAt && Math.hypot(A[p] - bg[1], B[p] - bg[2]) <= Math.max(4, tol / 2);
  const close = new Uint8Array(n);
  for (let p = 0; p < n; p++) close[p] = de(p) <= tol && !shade(p) ? 1 : 0;
  const gone = new Uint8Array(n), queue = new Int32Array(n);
  let head = 0, tail = 0;
  const seed = (p: number) => { if (!gone[p] && close[p] && !edge[p]) { gone[p] = 1; queue[tail++] = p; } };
  for (const p of ring) seed(p);
  while (head < tail) {
    const p = queue[head++], x = p % w, y = (p - x) / w;
    if (x > 0) seed(p - 1); if (x < w - 1) seed(p + 1); if (y > 0) seed(p - w); if (y < h - 1) seed(p + w);
  }
  // 3. The band: background-coloured pixels the fill stopped at (an edge), touching the removed background.
  const band = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (gone[p] || !close[p]) continue;
    const x = p % w, y = (p - x) / w;
    if ((x > 0 && gone[p - 1]) || (x < w - 1 && gone[p + 1]) || (y > 0 && gone[p - w]) || (y < h - 1 && gone[p + w])) band[p] = 1;
  }
  // Specks of background colour left in the background (noise the edge finder caught) go too.
  let product = new Uint8Array(n);
  for (let p = 0; p < n; p++) product[p] = gone[p] || band[p] ? 0 : 1;
  {
    const { id, sizes } = pieces(product, w, h);
    const speck = Math.max(25, n * 0.0005), sum = new Float64Array(sizes.length);
    for (let p = 0; p < n; p++) if (id[p] >= 0) sum[id[p]] += de(p);
    for (let p = 0; p < n; p++) {
      const k = id[p];
      if (k >= 0 && sizes[k] < speck && sum[k] / sizes[k] <= tol) { product[p] = 0; gone[p] = 1; band[p] = 0; }
    }
  }
  const removed = gone.reduce((s, v) => s + v, 0) + band.reduce((s, v) => s + v, 0) * 0.5;
  const share = removed / n;
  // 5. Safety checks.
  if (share > MAX_REMOVED) return { status: "kept", reason: "More than 80% of the photo would be removed", removedShare: share };
  if (share < MIN_REMOVED) return { status: "kept", reason: "Less than 5% of the photo would be removed", removedShare: share };
  const area = product.reduce((s, v) => s + v, 0);
  const big = pieces(product, w, h).sizes.filter((s) => s >= area * PIECE_SHARE).length;
  if (big > 1) return { status: "kept", reason: `The product would be left in ${big} separate pieces`, removedShare: share };
  // Inside the outline: removed background in gaps narrower than the closing radius (a leak through the outline).
  const closed = invert(dilate(invert(dilate(product, w, h, INLET_RADIUS)), w, h, INLET_RADIUS));
  let inlet = 0;
  for (let p = 0; p < n; p++) if (gone[p] && closed[p]) inlet++;
  if (inlet > area * MAX_INLET_SHARE) return { status: "kept", reason: "The background fill reached inside the product's outline", removedShare: share };
  // White on white: along the cut, look 3 px into the product. Past a real outline the product is solid; where
  // the product's colour is close to the background (a white product, or a fading shadow or reflection the cut
  // would run through) it's still within twice the tolerance there. Too much of that and the cut isn't clean.
  let outline = 0, alike = 0;
  for (let p = 0; p < n; p++) {
    if (!product[p]) continue;
    const x = p % w, y = (p - x) / w;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || product[ny * w + nx]) continue;
      const ix = x - 3 * dx, iy = y - 3 * dy;
      if (ix < 0 || iy < 0 || ix >= w || iy >= h) break;
      outline++;
      if (de(iy * w + ix) <= tol * 2) alike++;
      break;
    }
  }
  if (outline && alike / outline > MAX_CLOSE_OUTLINE) return { status: "kept", reason: "The product's colour is too close to the background along its outline (white on white, or a fading shadow or reflection)", removedShare: share };
  // The cut-out: removed background see-through, the band partly so, the product exactly as it was.
  const out = Buffer.from(px);
  for (let p = 0; p < n; p++) {
    if (gone[p]) out[p * 4 + 3] = 0;
    else if (band[p]) out[p * 4 + 3] = Math.round(px[p * 4 + 3] * Math.min(1, de(p) / (tol * 2)));
  }
  return { status: "cut", png: out, removedShare: share };
}

export async function cutOutImage(input: Buffer): Promise<CutResult> {
  const img = sharp(input, { limitInputPixels: 80_000_000 });
  const { data, info } = await img.clone().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const grey = await img.clone().greyscale().raw().toBuffer();
  const r = cutOutPixels(data, info.width, info.height, grey);
  if (r.status !== "cut") return r;
  return { ...r, png: await sharp(r.png, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer() };
}

// ---------- Stored photos ----------
const PHOTO = /^\/uploads\/device-library\/([a-f0-9]+)\.(webp|cut\.png|cutv2\.png)(\?.*)?$/;
export const isCutOut = (url: string | null | undefined) => !!url && /\.cut(v2)?\.png(\?|$)/.test(url);
export const photoName = (url: string | null | undefined) => (url ? PHOTO.exec(url)?.[1] ?? null : null);
export const cutUrlOf = (name: string) => `/uploads/device-library/${name}.cutv2.png`;
// The photo as stored, for a cut-out's URL (any other URL is returned as it is).
export function originalOf(url: string): string;
export function originalOf(url: string | null | undefined): string | null | undefined;
export function originalOf(url: string | null | undefined) {
  const name = photoName(url);
  return name ? `/uploads/device-library/${name}.webp` : url;
}

export type StoredCut = { url: string | null; made: boolean; status: "cut" | "kept" | null; reason: string | null };

// For a stored photo (any of its URLs): the cut-out's URL, made now from the original if this version
// hasn't looked at it yet, or null with the reason the original is kept. redo: look again even so.
export async function cutOutStored(dir: string, url: string, redo = false): Promise<StoredCut> {
  const name = photoName(url);
  if (!name) return { url: null, made: false, status: null, reason: null };
  const original = path.join(dir, `${name}.webp`), cut = path.join(dir, `${name}.cutv2.png`);
  if (!redo) {
    const had = (await pool.query(`SELECT status, reason FROM photo_cutouts WHERE name = $1 AND algo = $2`, [name, ALGO])).rows[0];
    if (had && (had.status === "kept" || fs.existsSync(cut))) return { url: had.status === "cut" ? cutUrlOf(name) : null, made: false, status: had.status, reason: had.reason };
  }
  if (!fs.existsSync(original)) return { url: null, made: false, status: null, reason: null };
  const r = await cutOutImage(fs.readFileSync(original));
  if (r.status === "cut") fs.writeFileSync(cut, r.png);
  else if (fs.existsSync(cut)) fs.unlinkSync(cut);
  await pool.query(
    `INSERT INTO photo_cutouts (name, status, reason, removed_share, algo, checked_at) VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (name) DO UPDATE SET status = EXCLUDED.status, reason = EXCLUDED.reason, removed_share = EXCLUDED.removed_share, algo = EXCLUDED.algo, checked_at = NOW()`,
    [name, r.status, r.status === "kept" ? r.reason : null, r.removedShare ?? null, ALGO]
  );
  return { url: r.status === "cut" ? cutUrlOf(name) : null, made: true, status: r.status, reason: r.status === "kept" ? r.reason : null };
}
