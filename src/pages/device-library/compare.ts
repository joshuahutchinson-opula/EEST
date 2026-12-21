import type { CatalogDevice } from "../../types";

// EEST-066: comparing devices of one type side by side. Each device's specs come from the library's
// spec columns and the specs list its supplier's site gave. The same spec under different names
// ("Resolution", "Max resolution", "Max. video resolution") lands on one row.

export const MAX_COMPARE = 4;

type Column = "cameraType" | "resolution" | "sensor" | "lens" | "frameRate" | "compression" | "fov" | "nightVision" | "weatherRating"
  | "powerInput" | "storage" | "operatingTemp" | "authentication" | "channels" | "readers";

// The library's spec columns, in the order the device detail shows them, and the names makers use
// for each (the same names a supplier sync files into these columns: server/src/lib/supplierParse.ts).
const COLUMNS: { key: Column; label: string; re?: RegExp }[] = [
  { key: "cameraType", label: "Camera Type", re: /^camera type$|^form factor$/i },
  { key: "resolution", label: "Resolution", re: /^(max(imum)?\.? )?(video |image |display )?resolution\b|^resolution/i },
  { key: "sensor", label: "Sensor", re: /^image sensor$|^sensor( type)?$|^image sensor size$/i },
  { key: "lens", label: "Lens", re: /^lens( type)?$|^focal length$|^lens and focus$/i },
  { key: "frameRate", label: "Frame Rate", re: /frames? per second|frame rate|^fps$/i },
  { key: "compression", label: "Compression", re: /^(video )?compression$|^video (encoding|codec)s?$/i },
  { key: "fov", label: "FOV", re: /field of view|^fov$|^angle of view/i },
  { key: "nightVision", label: "Night Vision", re: /^ir( range| illumination)?$|illumination range|night vision|^optimizedir/i },
  { key: "weatherRating", label: "Weather Rating", re: /^(ip|ingress|weather|environmental|protection|enclosure) ?(rating|protection|class)?$|^ik rating|^nema/i },
  { key: "powerInput", label: "Power Input", re: /^power( input| supply| consumption|$)|^power \(max\)|^poe$|^dc input|^electrical ratings|^power over ethernet/i },
  { key: "storage", label: "Storage", re: /^storage(?! temp)|capacity|^edge storage/i },
  { key: "operatingTemp", label: "Operating Temp", re: /^operating( temperature| conditions)?$|^operating temp/i },
  { key: "authentication", label: "Authentication", re: /authentication|^credentials?( technology| support)?$|^carriers?$|^card technolog/i },
  { key: "channels", label: "Channels", re: /channels|cameras? support|number of cameras|camera licen[cs]es/i },
  { key: "readers", label: "Readers", re: /^readers?( support| connections)?$|^reader (interface|ports)/i },
];

// Any other spec: its name without "max", units in brackets, punctuation or a plural "s".
const keyOf = (label: string) => {
  const t = label.trim();
  const col = COLUMNS.find((c) => c.re?.test(t));
  if (col) return col.key;
  return t.toLowerCase().replace(/\(.*?\)/g, " ").replace(/^(max(imum)?\.?|min(imum)?\.?)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/s$/, "");
};
const sameValue = (v: string) => v.toLowerCase().replace(/×/g, "x").replace(/\s*([x/,:-])\s*/g, "$1").replace(/(\d)\s+(?=[a-z°%"])/g, "$1").replace(/\s+/g, " ").replace(/\.$/, "").trim();
const EMPTY = /^(n\/?a|none|-+|—)$/i;

export type CompareRow = { key: string; label: string; values: (string | null)[]; differs: boolean };

export function compareRows(devices: CatalogDevice[]): CompareRow[] {
  const rows = new Map<string, CompareRow>();
  const put = (i: number, label: string, value: string | undefined | null) => {
    const v = value?.trim();
    if (!v || EMPTY.test(v)) return;
    const key = keyOf(label);
    if (!key) return;
    let row = rows.get(key);
    if (!row) {
      row = { key, label: COLUMNS.find((c) => c.key === key)?.label ?? label.trim(), values: devices.map(() => null), differs: false };
      rows.set(key, row);
    }
    if (row.values[i] === null) row.values[i] = v; // A spec column wins over the same spec in the list.
  };
  devices.forEach((d, i) => {
    for (const c of COLUMNS) put(i, c.label, d[c.key]);
    for (const s of d.specs ?? []) put(i, s.label, s.value);
  });
  // Spec columns first in their usual order, then the rest by how many devices have them.
  const order = (r: CompareRow) => { const c = COLUMNS.findIndex((x) => x.key === r.key); return c >= 0 ? c : COLUMNS.length; };
  const out = [...rows.values()].sort((a, b) => order(a) - order(b) || b.values.filter(Boolean).length - a.values.filter(Boolean).length);
  for (const r of out) r.differs = new Set(r.values.map((v) => (v === null ? "\u0000" : sameValue(v)))).size > 1;
  return out;
}
