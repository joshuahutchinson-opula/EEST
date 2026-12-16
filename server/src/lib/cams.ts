// Client for CAMS, E-Tech's asset management app (repo joshuahutchinson-opula/E-Tech-CCSM).
// EEST's server calls CAMS's integration routes (/api/integrations/eest/...) with the shared
// X-Integration-Key (CAMS_INTEGRATION_KEY) — the same key CAMS uses to call EEST (INT-0). No CAMS
// login is used. The browser never calls CAMS.
import { ASSET_CATEGORY_FOR_INSTALL_TYPE, camsTypeForCategories } from "./categories";

export type CamsImportType = "cameras" | "doors" | "servers" | "storage" | "switches" | "intrusion" | "stations" | "monitors" | "software";
export const CAMS_IMPORT_TYPES: CamsImportType[] = ["cameras", "doors", "servers", "storage", "switches", "intrusion", "stations", "monitors", "software"];

export class CamsError extends Error {
  constructor(message: string, readonly status: number, readonly body?: { imported?: number; needs_match?: boolean; cams_client_id?: number }) { super(message); }
}

const config = () => ({
  url: (process.env.CAMS_API_URL || "").replace(/\/+$/, "").replace(/\/api$/, ""),
  key: process.env.CAMS_INTEGRATION_KEY || "",
});

export function isCamsConfigured(): boolean {
  const c = config();
  return !!(c.url && c.key);
}

// path is relative to CAMS's /api/integrations/eest, e.g. "/clients". actor names who did it in
// EEST, for CAMS's activity log ("<actor> (via EEST)").
export async function cams<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, actor?: string): Promise<T> {
  if (!isCamsConfigured()) throw new CamsError("CAMS isn't configured", 503);
  const c = config();
  let res: globalThis.Response;
  try {
    res = await fetch(`${c.url}/api/integrations/eest${path}`, {
      method,
      headers: {
        "X-Integration-Key": c.key,
        ...(actor ? { "X-Acting-User": encodeURIComponent(actor.slice(0, 80)) } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new CamsError(`Couldn't reach CAMS (${err instanceof Error ? err.message : String(err)})`, 502);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401) throw new CamsError("CAMS refused the integration key. Check CAMS_INTEGRATION_KEY on both servers.", 502);
  if (!res.ok) throw new CamsError(data?.error || `CAMS returned ${res.status}`, res.status >= 500 ? 502 : res.status, data as CamsError["body"]);
  return data;
}

// --- Which CAMS table an installed device goes to -------------------------------------------

// An install device created from a Project Asset carries the asset's category and the linked
// catalog device. Older devices (added before that link existed) only have their install type,
// so that is used as a fallback where it is unambiguous. Where the category alone doesn't say
// (an "other" asset, network hardware with no catalog device), the device's name and catalog model
// do. Materials and consumables are inventory, not assets, and are never sent.
export interface CamsSourceDevice {
  type: string;                    // install_devices.type
  assetCategory: string | null;    // project_assets.category
  catalogCategory: string | null;  // devices.category
  name?: string | null;            // install_devices.name
  model?: string | null;           // devices.manufacturer + model
}

// Kinds of device by name. Door hardware is access control (a door part), never intrusion.
const NAME_RULES: [RegExp, CamsImportType][] = [
  [/\b(licen[cs]es?|software|vms|analytics|subscription)\b/i, "software"],
  [/\b(video ?wall|monitors?|displays?|screens?|tv|lcd|led panel)\b/i, "monitors"],
  [/\b(workstations?|client stations?|operator stations?|desktops?|pcs?|computers?|laptops?)\b/i, "stations"],
  [/\b(nvr|dvr|recorders?|storage|nas|disk arrays?|raid|expansion (unit|chassis))\b/i, "storage"],
  [/\bservers?\b/i, "servers"],
  [/\b(intrusion|alarm|keypads?|pir|motion (detector|sensor)s?|sensors?|sirens?|strobes?|glass ?break|panic buttons?|smoke detectors?|beam detectors?)\b/i, "intrusion"],
  [/\b(switch(es)?|routers?|firewalls?|access points?|wireless bridges?|media converters?|poe injectors?|network)\b/i, "switches"],
];
// Inventory, not assets.
const MATERIALS = /\b(cables?|cabling|wire|conduits?|trunking|brackets?|mounts?|mounting|poles?|power suppl(y|ies)|psus?|ups|batter(y|ies)|transformers?|junction box(es)?|back ?box(es)?|enclosures?|racks?|patch (panels?|cords?|leads?)|connectors?|rj-?45|screws?|anchors?|ties|tape|consumables?)\b/i;
// Where a pattern last matches in text (-1 if never). The last word decides: "Monitor bracket" is a
// bracket, "Rack-mount server" a server.
const lastAt = (rx: RegExp, text: string) => {
  let at = -1;
  for (const m of text.matchAll(new RegExp(rx.source, "gi"))) at = m.index ?? at;
  return at;
};
const byName = (text: string): { at: number; type: CamsImportType } | null => {
  let best: { at: number; type: CamsImportType } | null = null;
  for (const [rx, type] of NAME_RULES) {
    const at = lastAt(rx, text);
    if (at >= 0 && (!best || at > best.at)) best = { at, type };
  }
  return best;
};

// Catalog categories that are infrastructure or materials, never sent.
const NOT_ASSETS: Record<string, string> = {
  "cable-wire": "Cable runs are materials (inventory), not CAMS assets",
  ups: "UPS units are power supplies (inventory), not CAMS assets",
  rack: "Racks are mounts (inventory), not CAMS assets",
  "patch-panel": "Patch panels are passive cabling (inventory), not CAMS assets",
};

export function camsTypeFor(d: CamsSourceDevice): { type: CamsImportType } | { skip: string } {
  // The shared category mapping (lib/categories.ts); devices with no linked asset go by install type.
  const category = d.assetCategory ?? ASSET_CATEGORY_FOR_INSTALL_TYPE[d.type] ?? null;
  const catalog = d.catalogCategory ?? (d.type === "nvr" ? "nvr" : null);
  if (category === "cable-wire") return { skip: NOT_ASSETS["cable-wire"] };
  if (catalog && NOT_ASSETS[catalog] && (category === "network-hardware" || category === "other" || !category)) return { skip: NOT_ASSETS[catalog] };
  if (category === "intercom" || (!category && d.type === "intercom")) return { skip: "CAMS has no intercom assets yet" };
  if (category) {
    const type = camsTypeForCategories(category, catalog);
    if (type) return { type };
  }
  // By name, else by catalog model: intrusion, workstations, monitors, and anything else the
  // category didn't settle. The last keyword decides.
  for (const text of [d.name, d.model]) {
    const t = String(text || "").trim();
    if (!t) continue;
    const named = byName(t);
    const material = lastAt(MATERIALS, t);
    if (material >= 0 && (!named || material > named.at)) return { skip: "Materials and consumables are inventory, not CAMS assets" };
    if (named) return { type: named.type };
  }
  // An install device of type "server" with nothing else to go on.
  if (!d.assetCategory && d.type === "server") return { type: "servers" };
  if (category === "network-hardware") return { skip: "Network hardware with no catalog device, and its name doesn't say whether it's a server, recorder or switch. Pick its Device Library device or rename it." };
  return { skip: `Can't tell what kind of CAMS asset "${d.name || d.type}" is. Pick its Device Library device or use a name that says (e.g. keypad, workstation, monitor).` };
}
