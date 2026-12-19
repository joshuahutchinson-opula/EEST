import { useSyncExternalStore } from "react";

// EEST-052: the theme picker, as in CAMS: Dark (the default and today's look), Light and Jet Black.
// The choice is kept per person on this device; index.html applies the last one before the page
// draws, so there's no flash of the wrong theme. The colours themselves are in src/index.css.
export type Theme = "dark" | "light" | "jet-black";
export const THEMES: { id: Theme; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "jet-black", label: "Jet Black" },
];

const LAST_KEY = "eest_theme_last";
const personKey = (email: string) => `eest_theme:${email.trim().toLowerCase()}`;
const isTheme = (t: unknown): t is Theme => t === "dark" || t === "light" || t === "jet-black";

function current(): Theme {
  const c = document.documentElement.classList;
  return c.contains("light-theme") ? "light" : c.contains("jet-black-theme") ? "jet-black" : "dark";
}

const listeners = new Set<() => void>();
function apply(t: Theme) {
  const c = document.documentElement.classList;
  c.remove("light-theme", "jet-black-theme");
  if (t !== "dark") c.add(`${t}-theme`);
  listeners.forEach((l) => l());
}

// Chosen in the account menu: shown now, and kept for this person on this device.
export function setTheme(t: Theme, email?: string) {
  apply(t);
  try {
    localStorage.setItem(LAST_KEY, t);
    if (email) localStorage.setItem(personKey(email), t);
  } catch { /* storage unavailable: the choice lasts until the page is reloaded */ }
}

// After sign-in: this person's own choice on this device, if they made one.
export function applyPersonTheme(email: string) {
  if (!email) return;
  try {
    const t = localStorage.getItem(personKey(email));
    if (isTheme(t)) { localStorage.setItem(LAST_KEY, t); if (t !== current()) apply(t); }
  } catch { /* ignore */ }
}

// The contractor portal keeps its own look (no theme class).
export function clearTheme() {
  if (current() !== "dark") apply("dark");
}

export function useTheme(): Theme {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, current, () => "dark");
}
