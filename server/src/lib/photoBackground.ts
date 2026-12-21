import fs from "fs";
import path from "path";
import sharp from "sharp";

// EEST-067: a device photo's plain background taken out, the way client logos are (src/lib/logoBackground.ts,
// INT-15), here on the server with sharp. The background colour is read from the photo's edges; only
// when the edges are one even colour (white, light grey…) is it flood-filled away from the edges, so the
// same colour inside the product is kept, and the pixels along the cut are made partly see-through so the
// edge stays smooth. Photos with busy, photo or gradient backgrounds are left exactly as they are. No AI model.
//
// The original stays beside the cut-out: <name>.webp is the photo as stored, <name>.cut.png the cut-out
// (PNG with transparency). A photo found to have no plain background gets a <name>.nocut marker so it
// isn't read again.

type Rgb = [number, number, number];
const dist = (a: Buffer, i: number, c: Rgb) => Math.sqrt((a[i] - c[0]) ** 2 + (a[i + 1] - c[1]) ** 2 + (a[i + 2] - c[2]) ** 2);
// The logo tool's default strength (35 of 100).
const TOLERANCE = 8 + 0.35 * 92;

// The background colour when the edges are one plain colour, else null.
function plainBackground(a: Buffer, w: number, h: number): Rgb | null {
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x * 4, ((h - 1) * w + x) * 4);
  for (let y = 1; y < h - 1; y++) edge.push(y * w * 4, (y * w + w - 1) * 4);
  // Already see-through at the edges: nothing to take out.
  if (edge.filter((i) => a[i + 3] < 250).length > edge.length * 0.5) return null;
  const bucket = (i: number) => ((a[i] >> 4) << 8) | ((a[i + 1] >> 4) << 4) | (a[i + 2] >> 4);
  const counts = new Map<number, number>();
  for (const i of edge) counts.set(bucket(i), (counts.get(bucket(i)) ?? 0) + 1);
  let best = 0, bestN = 0;
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n; }
  let r = 0, g = 0, b = 0, n = 0;
  for (const i of edge) if (bucket(i) === best) { r += a[i]; g += a[i + 1]; b += a[i + 2]; n++; }
  const bg: Rgb = [r / n, g / n, b / n];
  // Plain: nearly all of the edge is that colour, give or take a little noise (JPEG).
  const near = edge.filter((i) => dist(a, i, bg) <= 30).length;
  return near / edge.length >= 0.9 ? bg : null;
}

// RGBA pixels with the background taken out, or null when that can't be done well.
export function cutOutPixels(src: Buffer, w: number, h: number): Buffer | null {
  const bg = plainBackground(src, w, h);
  if (!bg) return null;
  const tol = TOLERANCE;
  const a = Buffer.from(src);
  const gone = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const seed = (p: number) => { if (!gone[p] && dist(a, p * 4, bg) <= tol) { gone[p] = 1; queue[tail++] = p; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (head < tail) {
    const p = queue[head++], x = p % w, y = (p - x) / w;
    if (x > 0) seed(p - 1);
    if (x < w - 1) seed(p + 1);
    if (y > 0) seed(p - w);
    if (y < h - 1) seed(p + w);
  }
  // Nothing (or next to nothing) would be left.
  if (tail >= w * h * 0.995) return null;
  for (let p = 0; p < w * h; p++) if (gone[p]) a[p * 4 + 3] = 0;
  // Smooth edges: a pixel next to the removed background is partly the background colour; make it
  // that much see-through and take the background out of its colour.
  const ramp = tol * 2.5;
  for (let p = 0; p < w * h; p++) {
    if (gone[p]) continue;
    const x = p % w, y = (p - x) / w;
    const touches = (x > 0 && gone[p - 1]) || (x < w - 1 && gone[p + 1]) || (y > 0 && gone[p - w]) || (y < h - 1 && gone[p + w]);
    if (!touches) continue;
    const i = p * 4, dd = dist(a, i, bg);
    if (dd >= tol + ramp) continue;
    const alpha = Math.max(0.05, Math.min(1, (dd - tol * 0.5) / (tol * 0.5 + ramp)));
    for (let c = 0; c < 3; c++) a[i + c] = Math.round(Math.max(0, Math.min(255, bg[c] + (a[i + c] - bg[c]) / alpha)));
    a[i + 3] = Math.round(a[i + 3] * alpha);
  }
  return a;
}

// The cut-out PNG of an image, or null when its background isn't plain.
export async function cutOutImage(input: Buffer): Promise<Buffer | null> {
  const { data, info } = await sharp(input, { limitInputPixels: 80_000_000 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = cutOutPixels(data, info.width, info.height);
  if (!out) return null;
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}

const PHOTO = /^\/uploads\/device-library\/([a-f0-9]+)\.(webp|cut\.png)(\?.*)?$/;
export const isCutOut = (url: string | null | undefined) => !!url && /\.cut\.png(\?|$)/.test(url);
// The photo as stored, for a cut-out's URL (any other URL is returned as it is).
export function originalOf(url: string): string;
export function originalOf(url: string | null | undefined): string | null | undefined;
export function originalOf(url: string | null | undefined) {
  const m = url ? PHOTO.exec(url) : null;
  return m ? `/uploads/device-library/${m[1]}.webp` : url;
}

// For a stored photo (/uploads/device-library/<name>.webp): its cut-out's URL, made now if need be, or
// null when the photo has no plain background. "made" says whether the photo was read this time.
export async function cutOutStored(dir: string, url: string): Promise<{ url: string | null; made: boolean }> {
  const m = PHOTO.exec(url);
  if (!m) return { url: null, made: false };
  const name = m[1];
  const cut = path.join(dir, `${name}.cut.png`), none = path.join(dir, `${name}.nocut`), original = path.join(dir, `${name}.webp`);
  if (fs.existsSync(cut)) return { url: `/uploads/device-library/${name}.cut.png`, made: false };
  if (fs.existsSync(none) || !fs.existsSync(original)) return { url: null, made: false };
  const png = await cutOutImage(fs.readFileSync(original));
  if (!png) { fs.writeFileSync(none, ""); return { url: null, made: true }; }
  fs.writeFileSync(cut, png);
  return { url: `/uploads/device-library/${name}.cut.png`, made: true };
}
