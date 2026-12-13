import pool from "../db";
import { cams, CamsError, CamsImportType, camsTypeFor } from "./cams";
import { Permanent, queueCams, registerCamsSender } from "./camsSync";
import { absoluteLink, projectLink } from "./links";

// Commissioning fills CAMS directly (INT-2). A device that passes commissioning is sent to CAMS
// within a minute (through the CAMS outbox), on its client and zone from the client link (INT-1),
// and sent again when its details change. CAMS updates the asset it made before (matched on
// eest_device_id), never adding it twice. A sent device deleted here is reported to CAMS, which
// flags the asset for review. Never for demo projects.

// CAMS's own dropdown values, so nothing is mapped or guessed.
export const DOOR_LOCK_TYPES = ["Maglock", "Wireless", "Door Stripe"];
export const DOOR_ACCESS_TYPES = ["Read In", "Read In/Read Out", "Read In/RTE Out", "APB Free Flow"];
export const DOOR_SWINGS = ["Swing In", "Swing Out"];
export const DOOR_CONTROLLER_TYPES = ["1DBC", "2DBC", "4DBC", "8DBC", "8DC", "Area Controller", "Door Controller", "ISC", "RIM", "Gateway"];

export interface CamsDetails {
  reader: string | null; lockType: string | null; doorSwing: string | null; accessType: string | null;
  antiPassback: string | null; controllerType: string | null; cameraUsername: string | null; cameraPassword: string | null;
}
const DETAIL_COLUMNS: Record<keyof CamsDetails, string> = {
  reader: "door_reader", lockType: "door_lock_type", doorSwing: "door_swing", accessType: "door_access_type",
  antiPassback: "door_anti_passback", controllerType: "door_controller_type", cameraUsername: "camera_username", cameraPassword: "camera_password",
};
const CHOICES: Partial<Record<keyof CamsDetails, string[]>> = { lockType: DOOR_LOCK_TYPES, accessType: DOOR_ACCESS_TYPES, doorSwing: DOOR_SWINGS, controllerType: DOOR_CONTROLLER_TYPES };

export const mapCamsDetails = (row: any): CamsDetails =>
  Object.fromEntries(Object.entries(DETAIL_COLUMNS).map(([k, col]) => [k, row[col] || null])) as unknown as CamsDetails;

// The SET clauses for the fields present in input ("" or null clears one). An error message for a
// value that isn't one of CAMS's choices.
export function camsDetailSets(input: unknown, firstParam: number): { sets: string[]; values: (string | null)[] } | string {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sets: string[] = [], values: (string | null)[] = [];
  for (const [key, col] of Object.entries(DETAIL_COLUMNS) as [keyof CamsDetails, string][]) {
    if (!(key in b)) continue;
    const v = typeof b[key] === "string" ? (b[key] as string).trim().slice(0, 120) : "";
    const choices = CHOICES[key];
    if (v && choices && !choices.includes(v)) return `${key} must be one of ${choices.join(", ")}`;
    values.push(v || null);
    sets.push(`${col} = $${firstParam + values.length - 1}`);
  }
  return { sets, values };
}

// Which CAMS kind of asset a device is ("door", "camera", …) for the commissioning form.
export const DEVICE_KIND_SQL = `
  LEFT JOIN project_assets pa ON pa.id = idv.project_asset_id
  LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref`;
export const camsKindOf = (row: { type: string; asset_category: string | null; catalog_category: string | null }): CamsImportType | null => {
  const t = camsTypeFor({ type: row.type, assetCategory: row.asset_category, catalogCategory: row.catalog_category });
  return "type" in t ? t.type : null;
};

const jamaicaDate = (v: unknown) => (v ? new Date(v as string).toLocaleDateString("en-CA", { timeZone: "America/Jamaica" }) : null);
const isoDate = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);

export interface DeviceTarget { clientId: number; zoneName?: string | null }

// What CAMS needs for one device: { payload } or { skip } with the reason. target overrides the
// CAMS client and zone (the manual Send to CAMS picks them); otherwise they come from the links.
export async function devicePayload(deviceId: string, actor?: string, target?: DeviceTarget): Promise<{ payload: any; projectId: string; name: string } | { skip: string; permanent: boolean }> {
  const d = (await pool.query(
    `SELECT idv.*, z.name AS zone_name, z.project_id, p.name AS project_name, p.is_demo, p.client_id,
            c.cams_client_id AS client_cams_id, cpc.cams_client_id AS override_cams_id, cs.cams_zone_id,
            pa.category AS asset_category, dv.category AS catalog_category, dv.manufacturer, dv.model, dv.resolution
     FROM install_devices idv JOIN install_zones z ON z.id = idv.zone_id JOIN projects p ON p.id = z.project_id
     LEFT JOIN clients c ON c.id = p.client_id
     LEFT JOIN client_sites cs ON cs.id = p.site_id
     LEFT JOIN cams_project_clients cpc ON cpc.project_id = p.id
     ${DEVICE_KIND_SQL}
     WHERE idv.id::text = $1`, [deviceId])).rows[0];
  if (!d) return { skip: "The device no longer exists", permanent: true };
  if (d.is_demo) return { skip: "Demo project", permanent: true };
  const type = camsKindOf(d);
  if (!type) return { skip: "CAMS doesn't track this kind of device", permanent: true };
  const clientId: number | null = target?.clientId ?? d.override_cams_id ?? d.client_cams_id ?? null;
  if (!clientId) return { skip: "The project's client isn't linked to a CAMS client (Clients › CAMS)", permanent: true };
  // Zone: the one picked on a send, else one remembered for this install zone, else the project's
  // site's CAMS zone (only when the device goes to the client's own CAMS client), else the install zone's name.
  let zoneName = target?.zoneName || null;
  if (!zoneName) zoneName = (await pool.query(`SELECT cams_zone FROM cams_zone_choices WHERE cams_client_id = $1 AND eest_zone_name = $2`, [clientId, d.zone_name])).rows[0]?.cams_zone ?? null;
  const zoneId = !zoneName && d.cams_zone_id && clientId === d.client_cams_id ? d.cams_zone_id : null;
  const installedOn = jamaicaDate(d.completed_at) || jamaicaDate(new Date().toISOString());
  const s = (v: unknown) => (v == null ? "" : String(v));
  const common = { name: d.name, comments: s(d.notes) };
  const fields: Record<string, string> =
    type === "cameras" ? { ...common, model: s(d.model), manufacturer: s(d.manufacturer), resolution: s(d.resolution), ip_address: s(d.ip_address), mac_address: s(d.mac_address), warranty: s(isoDate(d.warranty_expiry)), login_username: s(d.camera_username), login_password: s(d.camera_password) }
    : type === "doors" ? { ...common, tech: s(d.assignee || actor), reader: s(d.door_reader), lock_type: s(d.door_lock_type), ip_address: s(d.ip_address), controller_type: s(d.door_controller_type), door_swing: s(d.door_swing), access_type: s(d.door_access_type), anti_passback: s(d.door_anti_passback), install_date: s(installedOn), controller_warranty_expiry: s(isoDate(d.warranty_expiry)) }
    : type === "servers" ? { ...common, make: s(d.manufacturer), model: s(d.model), serial: s(d.serial_number), warranty_expiry: s(isoDate(d.warranty_expiry)) }
    : type === "switches" ? { ...common, model: s(d.model), firmware: s(d.firmware), ip_address: s(d.ip_address), mac_address: s(d.mac_address), warranty_expiry: s(isoDate(d.warranty_expiry)) }
    : { ...common, vendor: s(d.manufacturer), version: s(d.firmware), warranty_expiry: s(isoDate(d.warranty_expiry)) };
  return {
    projectId: d.project_id, name: d.name,
    payload: {
      eest_device_id: d.id, type, client_id: clientId, ...(zoneId ? { zone_id: zoneId } : {}), zone: zoneName || d.zone_name, fields,
      source: { installed_by: d.assignee || actor || "", installed_on: installedOn, project_id: d.project_id, project_name: d.project_name, project_url: absoluteLink(projectLink(d.project_id)), serial: s(d.serial_number), firmware: s(d.firmware) },
    },
  };
}

export interface UpsertResult { eest_device_id: string; type?: string; id?: number; created?: boolean; changed?: string[]; error?: string; status?: number }

// Sends payloads to CAMS in one call and records the CAMS asset on each device that went.
export async function upsertInCams(payloads: any[], actor?: string): Promise<UpsertResult[]> {
  const { results } = await cams<{ results: UpsertResult[] }>("POST", "/assets", { devices: payloads }, actor);
  for (const r of results) {
    if (r.error || !r.id) continue;
    await pool.query(`UPDATE install_devices SET cams_sent_at = NOW(), cams_asset_id = $2, cams_asset_type = $3 WHERE id::text = $1`, [r.eest_device_id, r.id, r.type]);
  }
  return results;
}

// Queues a device to be sent (it passed commissioning, or its details changed after it was sent).
export function queueDeviceToCams(deviceId: string, actor?: string | null): void {
  queueCams("device", deviceId, actor);
}
// Queues each device that's already in CAMS (after a change to its details).
export async function queueSentDevices(deviceIds: string[], actor?: string | null): Promise<void> {
  if (!deviceIds.length) return;
  const rows = (await pool.query(`SELECT id FROM install_devices WHERE id::text = ANY($1::text[]) AND cams_sent_at IS NOT NULL`, [deviceIds])).rows;
  for (const r of rows) queueDeviceToCams(r.id, actor);
}
// Before deleting devices: CAMS is told about each one it has (flagged for review there).
export async function queueDeviceRemovals(db: { query: typeof pool.query }, where: string, params: unknown[], actor?: string | null): Promise<void> {
  const rows = (await db.query(
    `SELECT idv.id, idv.name, p.name AS project_name, p.is_demo FROM install_devices idv JOIN install_zones z ON z.id = idv.zone_id JOIN projects p ON p.id = z.project_id
     WHERE idv.cams_sent_at IS NOT NULL AND ${where}`, params)).rows;
  for (const r of rows) if (!r.is_demo) queueCams("device-removed", r.id, actor, { eest_device_id: r.id, name: r.name, project_name: r.project_name });
}

registerCamsSender("device", async (ref, actor) => {
  const built = await devicePayload(ref, actor);
  if ("skip" in built) {
    if (built.permanent) throw new Permanent(built.skip);
    throw new Error(built.skip);
  }
  const [r] = await upsertInCams([built.payload], actor);
  if (!r || r.error) {
    const status = r?.status ?? 502;
    if (status >= 400 && status < 500) throw new Permanent(r?.error || "CAMS refused the device");
    throw new CamsError(r?.error || "CAMS didn't take the device", 502);
  }
  if (r.created || (r.changed && r.changed.length)) {
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Sent to CAMS', $2, $3)`,
      [built.projectId, `${built.name} ${r.created ? "added to" : `updated in`} CAMS${r.created ? "" : ` (${(r.changed || []).join(", ").replace(/_/g, " ")})`}.`, actor ? `${actor} (via CAMS sync)` : "CAMS sync"]);
  }
});

registerCamsSender("device-removed", async (_ref, actor, payload) => {
  if (!payload?.eest_device_id) throw new Permanent("Nothing to report");
  // Queued inside a transaction that was rolled back: the device is still here.
  if ((await pool.query(`SELECT 1 FROM install_devices WHERE id::text = $1`, [payload.eest_device_id])).rows.length) return;
  await cams("POST", "/assets/removed", { eest_device_id: payload.eest_device_id, project_name: payload.project_name }, actor);
});
