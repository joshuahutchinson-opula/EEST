import { pathToFileURL } from "url";

// EEST-058: a model's photo from its datasheet PDF, for suppliers whose pages have none (Rasilient).
// The largest picture on the first two pages that is at least 300 px wide; logos and icons (small,
// or repeated on both pages) and line drawings (mostly white) are skipped. Read with pdf.js, without a browser or canvas.

export type PdfPicture = { data: Buffer; width: number; height: number; channels: 1 | 3 | 4; page: number };

const MIN_WIDTH = 300;
const MIN_HEIGHT = 120;
const MAX_PIXELS = 60_000_000;
const OBJECT_TIMEOUT_MS = 15_000;
// A dimension drawing is thin lines on white: under this share of non-white pixels it isn't a photo.
const MIN_INK = 0.075;

// The share of pixels that aren't (near) white or transparent, from a sample of them.
function inkShare(data: Uint8Array | Uint8ClampedArray, pixels: number, channels: 3 | 4): number {
  const step = Math.max(1, Math.floor(pixels / 200_000));
  let ink = 0, seen = 0;
  for (let i = 0; i < pixels; i += step) {
    const o = i * channels;
    seen++;
    if (channels === 4 && data[o + 3] < 32) continue;
    if (Math.min(data[o], data[o + 1], data[o + 2]) < 200) ink++;
  }
  return seen ? ink / seen : 0;
}

// pdf.js is an ES module; a real import() (which TypeScript's CommonJS output would turn into require).
const importEsm = new Function("specifier", "return import(specifier)") as (s: string) => Promise<any>;
let pdfjs: Promise<any> | null = null;
function loadPdfjs() {
  pdfjs ??= importEsm(pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href);
  return pdfjs;
}

type Candidate = { id: string; page: number; width: number; height: number };

export async function largestPicture(pdf: Buffer): Promise<PdfPicture | null> {
  const lib = await loadPdfjs();
  const doc = await lib.getDocument({
    data: new Uint8Array(pdf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0, stopAtErrors: false,
  }).promise;
  try {
    const pages = Math.min(2, doc.numPages);
    const found: Candidate[] = [];
    const pageObjs = new Map<number, any>();
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      pageObjs.set(n, page);
      const ops = await page.getOperatorList();
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (ops.fnArray[i] !== lib.OPS.paintImageXObject) continue;
        const [id, width, height] = ops.argsArray[i] as [string, number, number];
        if (typeof id === "string") found.push({ id, page: n, width: Number(width) || 0, height: Number(height) || 0 });
      }
    }
    // On both pages (a shared object, or the same size twice): a header logo or a border, not the product.
    const sizesByPage = new Map<string, Set<number>>();
    for (const c of found) {
      const k = `${c.width}x${c.height}`;
      if (!sizesByPage.has(k)) sizesByPage.set(k, new Set());
      sizesByPage.get(k)!.add(c.page);
    }
    const candidates = found
      .filter((c) => !c.id.startsWith("g_") && (pages < 2 || sizesByPage.get(`${c.width}x${c.height}`)!.size < 2))
      .filter((c) => c.width >= MIN_WIDTH && c.height >= MIN_HEIGHT && c.width * c.height <= MAX_PIXELS)
      .filter((c) => c.width / c.height <= 6 && c.height / c.width <= 6)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    for (const c of candidates) {
      const page = pageObjs.get(c.page);
      const img: any = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), OBJECT_TIMEOUT_MS);
        try { page.objs.get(c.id, (v: any) => { clearTimeout(timer); resolve(v); }); } catch { clearTimeout(timer); resolve(null); }
      });
      // kind 1: 1 bit per pixel (line art, not a photo); 2: RGB; 3: RGBA.
      if (!img?.data || !img.width || !img.height || (img.kind !== 2 && img.kind !== 3)) continue;
      const channels = img.kind === 3 ? 4 : 3;
      if (img.data.length < img.width * img.height * channels) continue;
      if (inkShare(img.data, img.width * img.height, channels) < MIN_INK) continue;
      return { data: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), width: img.width, height: img.height, channels, page: c.page };
    }
    return null;
  } finally {
    await doc.destroy().catch(() => {});
  }
}
