// EEST-056: colours that stay legible in every theme (Dark, Light, Jet Black).
//
// themed(hex): for text and icons drawn in one of the app's fixed colours (stage, priority, status
// colours kept as hex in data because they're also used for tints like `${color}20`). It returns the
// theme token with the same Dark value, so Dark looks as before and Light gets its darker, readable
// shade. Colours with no token are returned as given.
//
// solidFill(hex): a fill that white text can sit on (4.5:1 or better), for avatars and badges in a
// person's or project's colour: the same hue, deepened only as much as needed.

const TOKENS: Record<string, string> = {
  "#3b82f6": "c-blue-500", "#60a5fa": "c-blue-400", "#93c5fd": "c-blue-300", "#bfdbfe": "c-blue-200", "#58a6ff": "c-link",
  "#338ced": "c-series-1", "#e76624": "c-series-2",
  "#10b981": "c-emerald-500", "#34d399": "c-emerald-400", "#4ade80": "c-green-400",
  "#8b5cf6": "c-violet-500", "#a78bfa": "c-violet-400", "#c084fc": "c-purple-400",
  "#fbbf24": "c-amber-400", "#f59e0b": "c-amber-500", "#d97706": "c-amber-600", "#facc15": "c-yellow-400", "#eab308": "c-yellow-500",
  "#f87171": "c-red-400", "#f43f5e": "c-rose-500", "#e11d48": "c-rose-600", "#fb7185": "c-rose-400", "#fda4af": "c-rose-300", "#f472b6": "c-pink-400",
  "#22d3ee": "c-cyan-400", "#06b6d4": "c-cyan-500", "#14b8a6": "c-teal-500", "#2dd4bf": "c-teal-400",
  "#f97316": "c-orange-500", "#fb923c": "c-orange-400",
  "#94a3b8": "c-slate-400", "#64748b": "c-slate-500", "#475569": "c-slate-600",
  "#8b949e": "muted", "#c9d1d9": "fg-2", "#e6edf3": "fg", "#ffffff": "ink", "#fff": "ink",
};

export function themed(color: string | null | undefined): string | undefined {
  if (!color) return undefined;
  const t = TOKENS[color.trim().toLowerCase()];
  return t ? `var(--color-${t})` : color;
}

const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (r: number, g: number, b: number) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const parseHex = (hex: string): [number, number, number] | null => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

const fills = new Map<string, string>();
export function solidFill(color: string | null | undefined, fallback = "#2563eb"): string {
  const key = (color || "").trim().toLowerCase();
  const hit = fills.get(key);
  if (hit) return hit;
  const rgb = parseHex(key);
  if (!rgb) return color || fallback;
  let [r, g, b] = rgb;
  // White on it: (1.05) / (L + 0.05) >= 4.6, with a little to spare.
  for (let i = 0; i < 40 && 1.05 / (luminance(r, g, b) + 0.05) < 4.6; i++) { r *= 0.95; g *= 0.95; b *= 0.95; }
  const out = toHex(r, g, b);
  fills.set(key, out);
  return out;
}
