import { useTheme } from "../lib/theme";
import { useEffect, useState } from "react";
import { API } from "../api";
import type { ClientLogos, LogoChoice, LogoDisplay } from "../types";

// Client logos (INT-7). Every client's logos are loaded once and shared by the Clients tab,
// pipeline cards and headers. The files are never changed: how a logo shows on a theme
// (original, dark version, invert, recolour, on a backing) is applied here when it is drawn.
// EEST is dark-theme only, so pages show the dark choice; the client form previews both.

let logos: Record<string, ClientLogos> | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function load(force = false) {
  if (loading && !force) return loading;
  loading = API.clients.logos().then((m) => { logos = m; notify(); }).catch(() => { if (!logos) logos = {}; notify(); });
  return loading;
}

// Call after saving a client's logos so every placement shows the new ones.
export function setClientLogos(clientId: string, l: ClientLogos) {
  logos = { ...(logos ?? {}), [clientId]: l };
  notify();
}

export function useClientLogos(): Record<string, ClientLogos> {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!logos) load();
    return () => { listeners.delete(l); };
  }, []);
  return logos ?? {};
}

// The choice for one logo on one theme. Defaults: light = original; dark = the dark version if
// there is one, else on a white backing. "dark" without a dark file shows the original.
export function logoChoice(display: LogoDisplay | null | undefined, kind: "full" | "icon", theme: "light" | "dark", hasDark: boolean): LogoChoice {
  let d = display?.[kind]?.[theme];
  if (!d?.mode) d = theme === "dark" ? (hasDark ? { mode: "dark" } : { mode: "backing", color: "#ffffff" }) : { mode: "original" };
  if (d.mode === "dark" && (theme !== "dark" || !hasDark)) d = { mode: "original" };
  return d;
}

// One colour, keeping the logo's shape and transparency. Drawn once per file and colour.
const recoloured = new Map<string, string>();
function useRecoloured(src: string | null, color: string | null): string | null {
  const key = src && color ? `${color}|${src}` : "";
  const [, tick] = useState(0);
  useEffect(() => {
    if (!key || recoloured.has(key)) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height);
        const n = parseInt(color!.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
        for (let i = 0; i < px.data.length; i += 4) { px.data[i] = r; px.data[i + 1] = g; px.data[i + 2] = b; }
        ctx.putImageData(px, 0, 0);
        recoloured.set(key, c.toDataURL("image/png"));
      } catch { recoloured.set(key, src!); }
      if (live) tick((t) => t + 1);
    };
    img.src = src!;
    return () => { live = false; };
  }, [key, src, color]);
  return key ? recoloured.get(key) ?? null : null;
}

// Draws one logo as chosen for a theme. `height` is the logo's height in px; width follows.
export function LogoView({ src, darkSrc, choice, height, maxWidth, title }: { src: string | null; darkSrc: string | null; choice: LogoChoice; height: number; maxWidth?: number; title?: string }) {
  const base = choice.mode === "dark" ? darkSrc || src : src || darkSrc;
  const tinted = useRecoloured(choice.mode === "recolour" ? base : null, choice.mode === "recolour" ? choice.color || "#ffffff" : null);
  if (!base) return null;
  if (choice.mode === "recolour" && !tinted) return <span style={{ display: "inline-block", height }} />;
  const img = (
    <img src={choice.mode === "recolour" ? tinted! : base} alt={title ?? ""} title={title} draggable={false}
      style={{ height, width: "auto", maxWidth: maxWidth ?? "none", objectFit: "contain", display: "block", filter: choice.mode === "invert" ? "invert(1)" : undefined }} />
  );
  if (choice.mode !== "backing") return <span className="inline-flex flex-shrink-0 items-center">{img}</span>;
  const pad = Math.max(2, Math.round(height * 0.18));
  return <span className="inline-flex flex-shrink-0 items-center" style={{ background: choice.color || "#ffffff", borderRadius: Math.max(4, Math.round(height * 0.22)), padding: pad }}>{img}</span>;
}

// A client's logo on EEST's pages, as chosen for the theme in use (EEST-052: the light setting on
// Light; the dark one on Dark and Jet Black). kind "icon" falls back to the full logo and the other
// way round; nothing is drawn when the client has no logo.
export function ClientLogo({ clientId, kind, height, maxWidth }: { clientId?: string | null; kind: "full" | "icon"; height: number; maxWidth?: number }) {
  const all = useClientLogos();
  const theme = useTheme();
  const l = clientId ? all[clientId] : undefined;
  if (!l) return null;
  const own = kind === "full" ? { light: l.full, dark: l.fullDark } : { light: l.icon, dark: l.iconDark };
  const other = kind === "full" ? { light: l.icon, dark: l.iconDark } : { light: l.full, dark: l.fullDark };
  const use = own.light || own.dark ? own : other;
  const useKind = use === own ? kind : kind === "full" ? "icon" : "full";
  if (!use.light && !use.dark) return null;
  const shown = theme === "light" ? "light" : "dark";
  return <LogoView src={use.light} darkSrc={use.dark} choice={logoChoice(l.display, useKind, shown, !!use.dark)} height={height} maxWidth={maxWidth} />;
}
