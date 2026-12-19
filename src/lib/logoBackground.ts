// INT-15: removing a logo's plain background in the browser when it's uploaded.
//
// Raster images: the background colour is read from the image's edges; when the edges are one
// plain colour, the background is flood-filled away from the edges (so the same colour inside the
// logo, like the counter of an "O" or white text, is kept), and the pixels along the cut are made
// partly see-through so the edge stays smooth. Photo or gradient backgrounds aren't touched.
// SVGs: only a full-size background rectangle is taken out, before the SVG is turned into a PNG.

export const LOGO_MAX_BYTES = 400 * 1024;
const dataUrlBytes = (u: string) => Math.floor(((u.length - u.indexOf(",") - 1) * 3) / 4);

export const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onerror = () => reject(new Error("The image couldn't be read"));
  img.onload = () => resolve(img);
  img.src = src;
});

// Draws an image as a PNG of at most 400 KB (and 1600 px), scaled down if it has to be.
export function fitPng(img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width: number; height: number }): string {
  let w = img.naturalWidth || img.width || 1024, h = img.naturalHeight || img.height || 512;
  const scale0 = Math.min(1, 1600 / Math.max(w, h));
  w = Math.max(1, Math.round(w * scale0)); h = Math.max(1, Math.round(h * scale0));
  for (let i = 0; i < 8; i++) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    c.getContext("2d")!.drawImage(img, 0, 0, w, h);
    const url = c.toDataURL("image/png");
    if (dataUrlBytes(url) <= LOGO_MAX_BYTES) return url;
    w = Math.max(1, Math.round(w * 0.75)); h = Math.max(1, Math.round(h * 0.75));
  }
  throw new Error("The image is too large: logos must be at most 400 KB");
}

export async function pixelsOf(png: string): Promise<ImageData> {
  const img = await loadImage(png);
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

// True when the image already has see-through pixels (it's then left as it is).
export function hasTransparency(d: ImageData): boolean {
  const a = d.data;
  for (let i = 3; i < a.length; i += 4) if (a[i] < 250) return true;
  return false;
}

type Rgb = [number, number, number];
const dist = (a: Uint8ClampedArray, i: number, c: Rgb) => Math.sqrt((a[i] - c[0]) ** 2 + (a[i + 1] - c[1]) ** 2 + (a[i + 2] - c[2]) ** 2);

// The background colour when the edges are one plain colour, else null (a photo or gradient).
export function plainBackground(d: ImageData): Rgb | null {
  const { width: w, height: h, data: a } = d;
  const edge: number[] = [];
  for (let x = 0; x < w; x++) { edge.push(x * 4, ((h - 1) * w + x) * 4); }
  for (let y = 1; y < h - 1; y++) { edge.push(y * w * 4, (y * w + w - 1) * 4); }
  // The commonest colour along the edges (to 16 levels a channel), then its average.
  const counts = new Map<number, number>();
  for (const i of edge) { const k = ((a[i] >> 4) << 8) | ((a[i + 1] >> 4) << 4) | (a[i + 2] >> 4); counts.set(k, (counts.get(k) ?? 0) + 1); }
  let best = 0, bestN = 0;
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n; }
  let r = 0, g = 0, b = 0, n = 0;
  for (const i of edge) {
    if ((((a[i] >> 4) << 8) | ((a[i + 1] >> 4) << 4) | (a[i + 2] >> 4)) !== best) continue;
    r += a[i]; g += a[i + 1]; b += a[i + 2]; n++;
  }
  const bg: Rgb = [r / n, g / n, b / n];
  // Plain: nearly all of the edge is that colour, give or take a little noise (JPEG).
  const near = edge.filter((i) => dist(a, i, bg) <= 30).length;
  return near / edge.length >= 0.9 ? bg : null;
}

// Strength 0 (less) to 100 (more) → how far a colour may be from the background and still go.
export const toleranceOf = (strength: number) => 8 + (Math.max(0, Math.min(100, strength)) / 100) * 92;
export const DEFAULT_STRENGTH = 35;

// The image with its background removed, or null when that can't be done well (not a plain
// background, or nothing would be left).
export function removeBackground(d: ImageData, strength: number): ImageData | null {
  const bg = plainBackground(d);
  if (!bg) return null;
  const tol = toleranceOf(strength);
  const { width: w, height: h } = d;
  const a = new Uint8ClampedArray(d.data);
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
  return new ImageData(a, w, h);
}

export function imageDataPng(d: ImageData): string {
  const c = document.createElement("canvas");
  c.width = d.width; c.height = d.height;
  c.getContext("2d")!.putImageData(d, 0, 0);
  return fitPng(c);
}

// An SVG without a full-size background rectangle (its first shape, covering the whole picture,
// filled), or null when it has none.
export function svgWithoutBackground(text: string): string | null {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== "svg" || doc.getElementsByTagName("parsererror").length) return null;
  const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const size = vb.length === 4 && vb.every(Number.isFinite) ? { x: vb[0], y: vb[1], w: vb[2], h: vb[3] } : { x: 0, y: 0, w: parseFloat(svg.getAttribute("width") || ""), h: parseFloat(svg.getAttribute("height") || "") };
  const skip = new Set(["defs", "title", "desc", "metadata", "style", "script"]);
  let first: Element | null = null;
  for (const el of Array.from(svg.children)) if (!skip.has(el.localName.toLowerCase())) { first = el; break; }
  if (!first || first.localName.toLowerCase() !== "rect" || first.getAttribute("transform")) return null;
  const num = (attr: string, whole: number) => {
    const v = (first!.getAttribute(attr) || "0").trim();
    return v.endsWith("%") ? (parseFloat(v) / 100) * whole : parseFloat(v);
  };
  const close = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(0.5, Math.abs(b) * 0.005);
  const x = num("x", size.w), y = num("y", size.h), rw = num("width", size.w), rh = num("height", size.h);
  const covers = (close(x, size.x) || x <= size.x) && (close(y, size.y) || y <= size.y) && (close(x + rw, size.x + size.w) || x + rw >= size.x + size.w) && (close(y + rh, size.y + size.h) || y + rh >= size.y + size.h);
  const styleFill = /(?:^|;)\s*fill\s*:\s*([^;]+)/.exec(first.getAttribute("style") || "")?.[1]?.trim();
  const fill = (styleFill || first.getAttribute("fill") || "black").toLowerCase();
  if (!covers || !Number.isFinite(size.w) || !size.w || fill === "none" || fill === "transparent" || first.getAttribute("opacity") === "0") return null;
  first.remove();
  return new XMLSerializer().serializeToString(doc);
}

export const svgDataUrl = (text: string) => `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(text)))}`;
