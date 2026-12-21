import type { CatalogDevice } from "../../types";

export type TagStyle = { bg: string; text: string; border: string };
export const TAG_STYLES: Record<string, TagStyle> = {
  "LPR": { bg: "rgba(59,130,246,0.15)", text: "#60a5fa", border: "rgba(59,130,246,0.30)" },
  "Night Vision": { bg: "rgba(16,185,129,0.15)", text: "#34d399", border: "rgba(16,185,129,0.30)" },
  "Thermal": { bg: "rgba(245,158,11,0.15)", text: "#fbbf24", border: "rgba(245,158,11,0.30)" },
  "PTZ": { bg: "rgba(139,92,246,0.15)", text: "#a78bfa", border: "rgba(139,92,246,0.30)" },
  "Panoramic": { bg: "rgba(236,72,153,0.15)", text: "#f472b6", border: "rgba(236,72,153,0.30)" },
  "WDR": { bg: "rgba(6,182,212,0.15)", text: "#22d3ee", border: "rgba(6,182,212,0.30)" },
  "Lightfinder": { bg: "rgba(168,85,247,0.15)", text: "#c084fc", border: "rgba(168,85,247,0.30)" },
  "IR": { bg: "rgba(239,68,68,0.15)", text: "#f87171", border: "rgba(239,68,68,0.30)" },
  "4K": { bg: "rgba(34,197,94,0.15)", text: "#4ade80", border: "rgba(34,197,94,0.30)" },
  "8MP": { bg: "rgba(251,146,60,0.15)", text: "#fb923c", border: "rgba(251,146,60,0.30)" },
  "Indoor": { bg: "rgba(148,163,184,0.15)", text: "#94a3b8", border: "rgba(148,163,184,0.30)" },
  "Outdoor": { bg: "rgba(71,85,105,0.15)", text: "#64748b", border: "rgba(71,85,105,0.30)" },
};

export const CAT_COLOR_DS: Record<string, { bg: string; text: string; label: string }> = {
  camera: { bg: "rgba(59,130,246,0.12)", text: "#60a5fa", label: "Camera" },
  "access-control": { bg: "rgba(139,92,246,0.12)", text: "#a78bfa", label: "Access" },
  nvr: { bg: "rgba(16,185,129,0.12)", text: "#34d399", label: "NVR" },
  analytics: { bg: "rgba(249,115,22,0.12)", text: "#fb923c", label: "VMS" },
  intercom: { bg: "rgba(20,184,166,0.12)", text: "#2dd4bf", label: "Intercom" },
  server: { bg: "rgba(234,179,8,0.12)", text: "#facc15", label: "Server" },
  storage: { bg: "rgba(34,197,94,0.12)", text: "#4ade80", label: "Storage" },
  monitor: { bg: "rgba(236,72,153,0.12)", text: "#f472b6", label: "Monitor" },
  other: { bg: "rgba(100,100,100,0.12)", text: "var(--color-muted)", label: "Other" },
};

// Each kind of device is tagged by what defines it, read from its own model name, fields and spec
// sheet (never guessed): a camera's form and features, an access panel's door count, a recorder's
// channels, a monitor's screen size. Tags an admin set come first; the most defining tag leads.
// A rule's tag is fixed, or built from the number it matched; `only` limits a rule to devices whose
// text also says something else (a door count only on a controller or panel, not on a lock).
type Rule = { tag: string | ((v: string, m: RegExpMatchArray) => string); re: RegExp; only?: RegExp; not?: RegExp };
const num = (v: string) => String(Number(v));
const WORDS: Record<string, string> = { one: "1", single: "1", two: "2", four: "4", eight: "8" };
const FOUR_K = /\b4k\b|3840 ?[x×] ?2160|\buhd\b/;
const LPR = /\b(a|n)?lpr\b|\banpr\b|licen[cs]e plate|number plate/;
const POE = /\bpoe\+?(?![a-z])/;
const OUTDOOR = /\bip6[5-9]\b|outdoor/;
const RULES: Record<string, Rule[]> = {
  camera: [
    { tag: "PTZ", re: /\bptz\b|pan[ /-]?tilt/ },
    { tag: "Panoramic", re: /panoramic|fish-?eye|multi-?sensor|multi-?directional|\b(180|360) ?(°|deg)/, not: /\bptz\b|pan[ /-]?tilt/ },
    { tag: "Thermal", re: /thermal|radiometric/ },
    { tag: "LPR", re: LPR },
    { tag: "4K", re: FOUR_K },
    { tag: (v) => `${num(v)}MP`, re: /\b(\d{1,2}(?:\.\d)?) ?(?:mp|megapixels?)\b/ },
    { tag: "IR", re: /\bir\b(?![ -]?cut)|infra-?red(?![ -]?cut)/ },
    { tag: "Lightfinder", re: /lightfinder/ },
    { tag: "WDR", re: /\bwdr\b|wide dynamic/ },
    { tag: "Outdoor", re: OUTDOOR },
  ],
  "access-control": [
    { tag: (v) => `${WORDS[v] ?? num(v)}-Door`, re: /\b(\d{1,2}|one|single|two|four|eight)[ -]?doors?\b/, only: /controller|panel|control unit|\bmodule\b|\bboard\b|interface/ },
    { tag: "Biometric", re: /biometric|fingerprint|finger ?vein|facial|face recognition|\biris\b|palm ?vein/ },
    { tag: "Keypad", re: /keypad|\bpin (code|entry|pad)/ },
    { tag: "Mobile", re: /bluetooth|\bble\b|\bnfc\b|mobile (access|credential|id)/ },
    { tag: "Multi-Tech", re: /multi-?(tech|class|frequency)/ },
    { tag: "Seos", re: /\bseos\b/ },
    { tag: "iCLASS", re: /\biclass\b/ },
    { tag: "Prox", re: /\bprox(imity)?\b|125 ?khz/ },
    { tag: "MIFARE", re: /mifare|desfire/ },
    { tag: "OSDP", re: /\bosdp\b/ },
    { tag: "Wiegand", re: /wiegand/ },
    { tag: "Fail-Safe", re: /fail[ -]?safe/ },
    { tag: "Fail-Secure", re: /fail[ -]?secure/ },
    { tag: "PoE", re: POE },
    { tag: "Outdoor", re: OUTDOOR },
  ],
  nvr: [
    { tag: (v) => `${num(v)}-Ch`, re: /\b(\d{1,3})[ -]?(?:ch\b|channels?\b|cameras?\b|camera licen[cs]es?)/ },
    { tag: (v) => `${num(v)}-Bay`, re: /\b(\d{1,2})[ -]?(?:drive bays?|bays?|hdds?|sata)\b/ },
    { tag: "PoE", re: POE },
    { tag: "4K", re: FOUR_K },
  ],
  storage: [
    { tag: (v, m) => `${v} ${m[2].toUpperCase()}`, re: /\b(\d{1,4}(?:\.\d+)?) ?(tb|pb)\b/ },
    { tag: (v) => `${num(v)}-Bay`, re: /\b(\d{1,3})[ -]?(?:drive bays?|bays?|drives)\b/ },
    { tag: "RAID", re: /\braid\b/ },
    { tag: "Expansion", re: /expansion|jbod/ },
  ],
  server: [
    { tag: (v) => `${v}U`, re: /\b([1-4]) ?u\b/ },
    { tag: "Tower", re: /\btower\b/ },
    { tag: "Workstation", re: /workstation/ },
    { tag: (v) => `${num(v)}-Bay`, re: /\b(\d{1,2})[ -]?(?:drive bays?|bays?)\b/ },
    { tag: "GPU", re: /\bgpu\b|nvidia|graphics card/ },
  ],
  monitor: [
    { tag: (v) => `${v}"`, re: /\b(\d{2}(?:\.\d)?) ?(?:"|”|-?inch(?:es)?\b|in\b)/ },
    { tag: "4K", re: FOUR_K },
    { tag: "Touch", re: /touch ?screen|\btouch\b/ },
    { tag: "24/7", re: /24 ?\/ ?7|24-hour/ },
  ],
  intercom: [
    { tag: "Audio Only", re: /audio[ -]only/ },
    { tag: "Video", re: /\bvideo\b|\bcamera\b/, not: /audio[ -]only/ },
    { tag: (v) => `${num(v)}-Button`, re: /\b(\d{1,2})[ -]?(?:call )?buttons?\b/ },
    { tag: "Keypad", re: /keypad/ },
    { tag: "SIP", re: /\bsip\b/ },
    { tag: "Card Reader", re: /card reader|\brfid\b|mifare|\bprox\b/ },
    { tag: "PoE", re: POE },
    { tag: "Outdoor", re: OUTDOOR },
  ],
  analytics: [
    { tag: "Cloud", re: /\bcloud\b|\bsaas\b|hosted/ },
    { tag: "LPR", re: LPR },
    { tag: "Face", re: /facial|face recognition/ },
    { tag: "AI", re: /\bai\b|deep learning|neural/ },
    { tag: (v) => `${num(v)}-Ch`, re: /\b(\d{1,4})[ -]?(?:ch\b|channels?\b|cameras?\b)/ },
  ],
  switch: [
    { tag: (v) => `${num(v)}-Port`, re: /\b(\d{1,2})[ -]?ports?\b/ },
    { tag: "PoE", re: POE },
    { tag: "Managed", re: /\bmanaged\b/ },
  ],
  ups: [{ tag: (v) => `${v.toUpperCase()}VA`, re: /\b(\d{3,5}|\d(?:\.\d)?k) ?va\b/ }],
};
const MAX_TAGS = 6;

export function deviceTags(d: CatalogDevice): string[] {
  const out: string[] = (d.tags ?? []).filter(Boolean);
  const rules = RULES[d.category];
  if (rules) {
    const text = [d.model, d.cameraType, d.resolution, d.lens, d.sensor, d.nightVision, d.weatherRating, d.powerInput, d.storage,
      d.channels && `${d.channels} channels`, d.readers, d.authentication, d.fov, ...(d.specs ?? []).map((s) => `${s.label}: ${s.value}`)]
      .filter(Boolean).join("\n").toLowerCase();
    for (const r of rules) {
      if (out.length >= MAX_TAGS) break;
      if ((r.only && !r.only.test(text)) || (r.not && r.not.test(text))) continue;
      const m = text.match(r.re);
      if (!m) continue;
      const t = typeof r.tag === "string" ? r.tag : r.tag(m[1] ?? "", m);
      if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
    }
  }
  // A camera's form already has its own badge.
  return out.filter((t) => t.toLowerCase() !== d.cameraType?.toLowerCase());
}

// A tag without its own colour takes its category's.
export function tagStyle(tag: string, category: string): TagStyle {
  const own = TAG_STYLES[tag];
  if (own) return own;
  const c = CAT_COLOR_DS[category] ?? CAT_COLOR_DS.other;
  return { bg: c.bg, text: c.text, border: c.bg.replace(/0\.12\)$/, "0.30)") };
}
