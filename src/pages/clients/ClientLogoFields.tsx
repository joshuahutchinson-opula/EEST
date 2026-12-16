import { useRef } from "react";
import { toast } from "sonner";
import { Trash2, Upload } from "lucide-react";
import { G } from "../../lib/constants";
import { LogoView, logoChoice } from "../../components/ClientLogo";
import type { ClientLogos, ClientLogosInput, LogoChoice, LogoDisplay, LogoMode } from "../../types";

// The Logos section of the client form (INT-7): the full logo and the icon, each with a
// light-theme file and an optional dark-theme file, and for each logo and theme how it shows.
// The same files and choices are used by CAMS (they sync with the linked CAMS client).

export type LogoFiles = { full: string | null; fullDark: string | null; icon: string | null; iconDark: string | null };
export interface LogoDraft { files: LogoFiles; display: LogoDisplay; changed: Partial<Record<keyof LogoFiles | "display", true>> }

export const logoDraftOf = (l?: ClientLogos): LogoDraft => ({
  files: { full: l?.full ?? null, fullDark: l?.fullDark ?? null, icon: l?.icon ?? null, iconDark: l?.iconDark ?? null },
  display: l?.display ?? {},
  changed: {},
});

// Only what changed, for PUT /clients/:id/logos; null when nothing did.
export function logoInputOf(d: LogoDraft): ClientLogosInput | null {
  const out: ClientLogosInput = {};
  for (const k of ["full", "fullDark", "icon", "iconDark"] as const) if (d.changed[k]) out[k] = d.files[k];
  if (d.changed.display) out.display = d.display;
  return Object.keys(out).length ? out : null;
}

const MAX_BYTES = 400 * 1024;
const dataUrlBytes = (u: string) => Math.floor(((u.length - u.indexOf(",") - 1) * 3) / 4);

// Any PNG, JPEG, SVG or WebP becomes a PNG of at most 400 KB (scaled down if it has to be).
function toPng(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|svg\+xml|webp)$/.test(file.type)) { reject(new Error("Use a PNG, JPEG, SVG or WebP image")); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The file couldn't be read"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("The image couldn't be read"));
      img.onload = () => {
        let w = img.naturalWidth || 1024, h = img.naturalHeight || 512;
        const scale0 = Math.min(1, 1600 / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale0)); h = Math.max(1, Math.round(h * scale0));
        for (let i = 0; i < 8; i++) {
          const c = document.createElement("canvas");
          c.width = w; c.height = h;
          c.getContext("2d")!.drawImage(img, 0, 0, w, h);
          const url = c.toDataURL("image/png");
          if (dataUrlBytes(url) <= MAX_BYTES) { resolve(url); return; }
          w = Math.max(1, Math.round(w * 0.75)); h = Math.max(1, Math.round(h * 0.75));
        }
        reject(new Error("The image is too large: logos must be at most 400 KB"));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

const MODE_LABELS: Record<LogoMode, string> = { original: "Original", dark: "Dark version", invert: "Invert", recolour: "Recolour", backing: "On a backing" };

function FileSlot({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = async (f?: File) => {
    if (!f) return;
    try { onChange(await toPng(f)); } catch (e) { toast.error((e as Error).message); }
    if (ref.current) ref.current.value = "";
  };
  return (
    <div className="rounded-xl p-2 flex items-center gap-2" style={G.subtle}>
      <div className="w-16 h-10 rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0" style={{ background: "repeating-conic-gradient(#2a2f37 0% 25%, #1c2027 0% 50%) 50% / 10px 10px" }}>
        {value ? <img src={value} alt="" className="max-w-full max-h-full object-contain" /> : <span className="text-[#8b949e] text-meta">None</span>}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-white text-meta font-bold truncate">{label}</p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => ref.current?.click()} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Upload className="w-3 h-3" /> {value ? "Replace" : "Upload"}</button>
          {value && <button type="button" onClick={() => onChange(null)} className="text-rose-400 text-meta cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Remove</button>}
        </div>
      </div>
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
    </div>
  );
}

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

export function ClientLogoFields({ value, onChange }: { value: LogoDraft; onChange: (d: LogoDraft) => void }) {
  const setFile = (k: keyof LogoFiles, v: string | null) => onChange({ ...value, files: { ...value.files, [k]: v }, changed: { ...value.changed, [k]: true } });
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
      <p className="text-[#8b949e] text-meta mb-2">PNG, JPEG, SVG or WebP, saved as PNG up to 400 KB. The dark versions are optional. These are shared with the client's CAMS portal.</p>
      <div className="grid grid-cols-2 gap-2 mb-2">
        <FileSlot label="Full logo" value={value.files.full} onChange={(v) => setFile("full", v)} />
        <FileSlot label="Full logo (dark theme)" value={value.files.fullDark} onChange={(v) => setFile("fullDark", v)} />
        <FileSlot label="Icon" value={value.files.icon} onChange={(v) => setFile("icon", v)} />
        <FileSlot label="Icon (dark theme)" value={value.files.iconDark} onChange={(v) => setFile("iconDark", v)} />
      </div>
      <div className="space-y-2">{row("full", "Full logo")}{row("icon", "Icon")}</div>
    </div>
  );
}
