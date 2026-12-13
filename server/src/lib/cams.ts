// Client for CAMS, E-Tech's asset management app (repo joshuahutchinson-opula/E-Tech-CCSM).
// EEST's server calls CAMS's integration routes (/api/integrations/eest/...) with the shared
// X-Integration-Key (CAMS_INTEGRATION_KEY) — the same key CAMS uses to call EEST (INT-0). No CAMS
// login is used. The browser never calls CAMS.
import { ASSET_CATEGORY_FOR_INSTALL_TYPE, camsTypeForCategories } from "./categories";

export type CamsImportType = "cameras" | "doors" | "servers" | "switches" | "software";
export const CAMS_IMPORT_TYPES: CamsImportType[] = ["cameras", "doors", "servers", "switches", "software"];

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
export async function cams<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown, actor?: string): Promise<T> {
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
// so that is used as a fallback where it is unambiguous.
export interface CamsSourceDevice {
  type: string;                    // install_devices.type
  assetCategory: string | null;    // project_assets.category
  catalogCategory: string | null;  // devices.category
}

const SKIPPED_CATEGORY_LABEL: Record<string, string> = {
  "cable-wire": "Cable runs", intercom: "Intercoms", other: "Other items", rack: "Racks", ups: "UPS units",
  "patch-panel": "Patch panels", "poe-injector": "PoE injectors", analytics: "Analytics",
};

export function camsTypeFor(d: CamsSourceDevice): { type: CamsImportType } | { skip: string } {
  // The shared category mapping (lib/categories.ts); devices with no linked asset go by install type.
  const category = d.assetCategory ?? ASSET_CATEGORY_FOR_INSTALL_TYPE[d.type] ?? null;
  const catalog = d.catalogCategory ?? (d.type === "nvr" ? "nvr" : null);
  if (!category) return { skip: `"${d.type}" devices with no linked Project Asset aren't tracked in CAMS` };
  const type = camsTypeForCategories(category, catalog);
  if (type) return { type };
  if (category === "network-hardware" && !catalog) return { skip: "Network hardware with no catalog device, so it can't be told apart as a server or switch" };
  const label = category === "network-hardware" || category === "other" ? catalog ?? category : category;
  return { skip: `${SKIPPED_CATEGORY_LABEL[label] || label} aren't tracked in CAMS` };
}
