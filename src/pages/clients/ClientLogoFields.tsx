import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Eraser, RotateCcw, Trash2, Upload, X } from "lucide-react";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { DEFAULT_STRENGTH, fitPng, hasTransparency, imageDataPng, loadImage, pixelsOf, removeBackground, svgDataUrl, svgWithoutBackground } from "../../lib/logoBackground";
import { LogoView, logoChoice } from "../../components/ClientLogo";
import type { ClientLogos, ClientLogosInput, LogoChoice, LogoDisplay, LogoMode } from "../../types";

// The Logos section of the client form (INT-7): the full logo and the icon, each with a
// light-theme file and an optional dark-theme file, and for each logo and theme how it shows.
// The same files and choices are used by CAMS (they sync with the linked CAMS client).

export type LogoFiles = { full: string | null; fullDark: string | null; icon: string | null; iconDark: string | null };
type FileKey = keyof LogoFiles;
// INT-15: originals holds, for a file changed here, the upload its background was removed from;
// kept says which saved files have their original kept on the server.
export interface LogoDraft { files: LogoFiles; display: LogoDisplay; changed: Partial<Record<FileKey | "display", true>>; originals: Partial<Record<FileKey, string | null>>; kept: Partial<Record<FileKey, true>> }

export const logoDraftOf = (l?: ClientLogos): LogoDraft => ({
  files: { full: l?.full ?? null, fullDark: l?.fullDark ?? null, icon: l?.icon ?? null, iconDark: l?.iconDark ?? null },
  display: l?.display ?? {},
  changed: {},
  originals: {},
  kept: { ...(l?.originals ?? {}) },
});

// Only what changed, for PUT /clients/:id/logos; null when nothing did.
export function logoInputOf(d: LogoDraft): ClientLogosInput | null {
  const out: ClientLogosInput = {};
  for (const k of ["full", "fullDark", "icon", "iconDark"] as const) {
    if (!d.changed[k]) continue;
    out[k] = d.files[k];
    if (d.files[k] && d.originals[k]) out.originals = { ...out.originals, [k]: d.originals[k] };
  }
  if (d.changed.display) out.display = d.display;
  return Object.keys(out).length ? out : null;
}

// What an upload becomes: the file as a PNG (at most 400 KB), and when its background can come
// off, what's needed to offer that (INT-15).
type Upload = { original: string; pixels?: ImageData; svgCleaned?: string };

const readAs = (file: File, how: "text" | "url") => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(new Error("The file couldn't be read"));
  reader.onload = () => resolve(reader.result as string);
  if (how === "text") reader.readAsText(file); else reader.readAsDataURL(file);
});

// Any PNG, JPEG, SVG or WebP becomes a PNG of at most 400 KB (scaled down if it has to be). An
// image that already has a transparent background is left as it is (no pixels to offer).
async function prepare(file: File): Promise<Upload> {
  if (!/^image\/(png|jpeg|svg\+xml|webp)$/.test(file.type)) throw new Error("Use a PNG, JPEG, SVG or WebP image");
  if (file.type === "image/svg+xml") {
    const text = await readAs(file, "text");
    const original = fitPng(await loadImage(svgDataUrl(text)));
    const stripped = svgWithoutBackground(text);
    return stripped ? { original, svgCleaned: fitPng(await loadImage(svgDataUrl(stripped))) } : { original };
  }
  const original = fitPng(await loadImage(await readAs(file, "url")));
  return fromPng(original);
}

async function fromPng(original: string): Promise<Upload> {
  const pixels = await pixelsOf(original);
  return hasTransparency(pixels) ? { original } : { original, pixels };
}

const PREVIEW_BG = { light: "#ffffff", dark: "#0d1117" } as const;

// INT-15: Before and After on a light and a dark background, a switch (on), and for images a
// Less/More slider. A photo or gradient background is left alone, with a note.
function BackgroundDialog({ label, upload, onUse, onClose }: { label: string; upload: Upload; onUse: (file: string, original: string | null) => void; onClose: () => void }) {
  const [on, setOn] = useState(true);
  const [strength, setStrength] = useState(DEFAULT_STRENGTH);
  const [cleaned, setCleaned] = useState<string | null | undefined>(upload.svgCleaned);
  useEffect(() => {
    if (!upload.pixels) return;
    const t = setTimeout(() => {
      try { const d = removeBackground(upload.pixels!, strength); setCleaned(d ? imageDataPng(d) : null); }
      catch { setCleaned(null); }
    }, 120);
    return () => clearTimeout(t);
  }, [upload, strength]);
  const failed = cleaned === null;
  const use = on && cleaned ? cleaned : upload.original;
  const tile = (src: string | null | undefined, theme: "light" | "dark") => (
    <div className="h-24 rounded-lg flex items-center justify-center p-2" style={{ background: PREVIEW_BG[theme], border: "1px solid rgba(255,255,255,0.08)" }}>
      {src ? <img src={src} alt="" className="max-w-full max-h-full object-contain" /> : <span className="text-[#8b949e] text-meta">Working…</span>}
    </div>
  );
  return createPortal(
    <div className="fixed inset-0 z-[500] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Remove background" className="relative z-10 w-full max-w-[560px] max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-3" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-white text-[16px] font-extrabold">Remove background</h3><p className="text-[#8b949e] text-meta">{label}</p></div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        {failed && <p className="rounded-lg px-3 py-2 text-amber-300 text-meta" style={{ background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.25)" }}>Couldn't remove this background automatically. The original is kept.</p>}
        <div className="grid grid-cols-2 gap-2">
          <p className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest">Before</p>
          <p className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest">After</p>
          {tile(upload.original, "light")}{tile(on && !failed ? cleaned : upload.original, "light")}
          {tile(upload.original, "dark")}{tile(on && !failed ? cleaned : upload.original, "dark")}
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <button type="button" role="switch" aria-checked={on && !failed} disabled={failed} onClick={() => setOn(!on)} className="flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50">
            <span className="w-9 h-5 rounded-full relative transition-colors" style={{ background: on && !failed ? "#3b82f6" : "rgba(255,255,255,0.15)" }}>
              <span className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all" style={{ left: on && !failed ? 18 : 2 }} />
            </span>
            <span className="text-white text-meta font-bold">Remove background</span>
          </button>
          {upload.pixels && !failed && (
            <label className="flex items-center gap-2 text-[#8b949e] text-meta">
              Less
              <input type="range" min={0} max={100} value={strength} disabled={!on || failed} onChange={(e) => setStrength(Number(e.target.value))} aria-label="How much of the background to remove" className="w-36 cursor-pointer" />
              More
            </label>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="h-9 px-4 rounded-xl text-[#c9d1d9] text-meta font-bold cursor-pointer" style={G.subtle}>Cancel</button>
          <button type="button" disabled={on && cleaned === undefined} onClick={() => onUse(use, use === upload.original ? null : upload.original)} className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-meta font-bold cursor-pointer disabled:opacity-50">{use === upload.original ? "Use original" : "Use this logo"}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function FileSlot({ label, value, hasOriginal, onChange, onUseOriginal }: { label: string; value: string | null; hasOriginal: boolean; onChange: (v: string | null, original?: string | null) => void; onUseOriginal: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [offer, setOffer] = useState<Upload | null>(null);
  const take = (u: Upload) => { if (u.pixels || u.svgCleaned) setOffer(u); else onChange(u.original, null); };
  const pick = async (f?: File) => {
    if (!f) return;
    try { take(await prepare(f)); } catch (e) { toast.error((e as Error).message); }
    if (ref.current) ref.current.value = "";
  };
  // An existing logo: offered only when it isn't see-through already.
  const removeExisting = async () => {
    if (!value) return;
    try {
      const u = await fromPng(value);
      if (!u.pixels) { toast.info("This logo already has a transparent background"); return; }
      setOffer(u);
    } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <div className="rounded-xl p-2 flex items-center gap-2" style={G.subtle}>
      <div className="w-16 h-10 rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0" style={{ background: "repeating-conic-gradient(#2a2f37 0% 25%, #1c2027 0% 50%) 50% / 10px 10px" }}>
        {value ? <img src={value} alt="" className="max-w-full max-h-full object-contain" /> : <span className="text-[#8b949e] text-meta">None</span>}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-white text-meta font-bold truncate">{label}</p>
        <div className="flex items-center gap-x-2 flex-wrap">
          <button type="button" onClick={() => ref.current?.click()} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Upload className="w-3 h-3" /> {value ? "Replace" : "Upload"}</button>
          {value && <button type="button" onClick={() => onChange(null)} className="text-rose-400 text-meta cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Remove</button>}
          {value && hasOriginal && <button type="button" onClick={onUseOriginal} title="Switch back to the file as it was uploaded" className="text-[#c9d1d9] text-meta cursor-pointer flex items-center gap-1"><RotateCcw className="w-3 h-3" /> Use original</button>}
          {value && !hasOriginal && <button type="button" onClick={removeExisting} className="text-[#c9d1d9] text-meta cursor-pointer flex items-center gap-1"><Eraser className="w-3 h-3" /> Remove background</button>}
        </div>
      </div>
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      {offer && <BackgroundDialog label={label} upload={offer} onClose={() => setOffer(null)} onUse={(file, original) => { setOffer(null); onChange(file, original); }} />}
    </div>
  );
}

const MODE_LABELS: Record<LogoMode, string> = { original: "Original", dark: "Dark version", invert: "Invert", recolour: "Recolour", backing: "On a backing" };

function ModePicker({ theme, value, hasDark, onChange }: { theme: "light" | "dark"; value: LogoChoice; hasDark: boolean; onChange: (c: LogoChoice) => void }) {
  const modes = (Object.keys(MODE_LABELS) as LogoMode[]).filter((m) => m !== "dark" || (theme === "dark" && hasDark));
  const needsColour = value.mode === "recolour" || value.mode === "backing";
  return (
    <div className="flex items-center gap-1.5">
      <select value={value.mode} onChange={(e) => { const mode = e.target.value as LogoMode; onChange(mode === "recolour" || mode === "backing" ? { mode, color: value.color || "#ffffff" } : { mode }); }} className="h-7 rounded-lg px-1.5 text-white text-meta cursor-pointer" style={{ ...G.input, background: "#0d1117" }}>
        {modes.map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
      </select>
      {needsColour && <input type="color" value={value.color || "#ffffff"} onChange={(e) => onChange({ ...value, color: e.target.value })} className="w-7 h-7 rounded cursor-pointer bg-transparent" title={value.mode === "recolour" ? "Logo colour" : "Backing colour"} />}
    </div>
  );
}

export function ClientLogoFields({ clientId, value, onChange }: { clientId?: string; value: LogoDraft; onChange: (d: LogoDraft) => void }) {
  const setFile = (k: FileKey, v: string | null, original?: string | null) =>
    onChange({ ...value, files: { ...value.files, [k]: v }, changed: { ...value.changed, [k]: true }, originals: { ...value.originals, [k]: v ? original ?? null : null } });
  const hasOriginal = (k: FileKey) => (value.changed[k] ? !!value.originals[k] : !!value.kept[k]);
  // INT-15: back to the file as uploaded (from this form, or kept on the server).
  const restoreOriginal = async (k: FileKey) => {
    let orig = value.changed[k] ? value.originals[k] : null;
    if (!orig && clientId) {
      try { orig = (await API.clients.logoOriginals(clientId))[k] ?? null; }
      catch { toast.error("The original couldn't be loaded"); return; }
    }
    if (!orig) { toast.error("The original isn't kept for this logo"); return; }
    setFile(k, orig, null);
  };
  const slot = (k: FileKey, label: string) => <FileSlot label={label} value={value.files[k]} hasOriginal={hasOriginal(k)} onChange={(v, o) => setFile(k, v, o)} onUseOriginal={() => restoreOriginal(k)} />;
  const setChoice = (kind: "full" | "icon", theme: "light" | "dark", c: LogoChoice) =>
    onChange({ ...value, display: { ...value.display, [kind]: { ...(value.display[kind] ?? {}), [theme]: c } }, changed: { ...value.changed, display: true } });
  const row = (kind: "full" | "icon", label: string) => {
    const src = kind === "full" ? value.files.full : value.files.icon;
    const dark = kind === "full" ? value.files.fullDark : value.files.iconDark;
    if (!src && !dark) return null;
    const h = kind === "full" ? 28 : 24;
    return (
      <div className="grid grid-cols-2 gap-2">
        {(["light", "dark"] as const).map((theme) => {
          const choice = logoChoice(value.display, kind, theme, !!dark);
          return (
            <div key={theme} className="rounded-xl p-2 space-y-1.5" style={G.subtle}>
              <div className="flex items-center justify-between gap-1"><span className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest">{label}, {theme} theme</span></div>
              <div className="h-12 rounded-lg flex items-center justify-center px-2" style={{ background: theme === "light" ? "#ffffff" : "#0d1117", border: "1px solid rgba(255,255,255,0.08)" }}>
                <LogoView src={src} darkSrc={dark} choice={choice} height={h} maxWidth={180} />
              </div>
              <ModePicker theme={theme} value={choice} hasDark={!!dark} onChange={(c) => setChoice(kind, theme, c)} />
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <div>
      <p className="text-white text-body font-extrabold mb-1">Logos</p>
      <p className="text-[#8b949e] text-meta mb-2">PNG, JPEG, SVG or WebP, saved as PNG up to 400 KB. A plain background is removed when you upload (you can keep the original). The dark versions are optional. These are shared with the client's CAMS portal.</p>
      <div className="grid grid-cols-2 gap-2 mb-2">
        {slot("full", "Full logo")}
        {slot("fullDark", "Full logo (dark theme)")}
        {slot("icon", "Icon")}
        {slot("iconDark", "Icon (dark theme)")}
      </div>
      <div className="space-y-2">{row("full", "Full logo")}{row("icon", "Icon")}</div>
    </div>
  );
}
