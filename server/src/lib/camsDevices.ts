import pool from "../db";
import { cams, CamsError, CamsImportType, camsTypeFor } from "./cams";
import { Permanent, queueCams, registerCamsSender } from "./camsSync";
import { absoluteLink, projectLink } from "./links";
import { DOOR_CONTROLLER_TYPES, DOOR_LOCK_TYPES, DoorPart, doorPartOf, doorsByDevice } from "./installDoors";

// Commissioning fills CAMS directly (INT-2). A device that passes commissioning is sent to CAMS
// within a minute (through the CAMS outbox), on its client and zone from the client link (INT-1),
// and sent again when its details change. CAMS updates the asset it made before (matched on
// eest_device_id), never adding it twice. A sent device deleted here is reported to CAMS, which
// flags the asset for review. Never for demo projects. Every installable device goes: cameras,
// recorders and storage, servers, switches, intrusion, workstations, monitors, software, and the
// parts of a door (a reader, lock, controller or other door hardware fills in its door's record;
// lib/installDoors.ts). UPS, racks, patch panels, intercoms and anything else with no CAMS type go
// to CAMS's Other equipment (R1). Cable, wire and consumables don't.

// A door part's own details (its door's swing, access type and anti-passback are on the door), and
// the camera login.
export interface CamsDetails {
  reader: string | null; lockType: string | null; controllerType: string | null; cameraUsername: string | null; cameraPassword: string | null;
}
const DETAIL_COLUMNS: Record<keyof CamsDetails, string> = {
  reader: "door_reader", lockType: "door_lock_type", controllerType: "door_controller_type", cameraUsername: "camera_username", cameraPassword: "camera_password",
};
const CHOICES: Partial<Record<keyof CamsDetails, string[]>> = { lockType: DOOR_LOCK_TYPES, controllerType: DOOR_CONTROLLER_TYPES };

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
export const DEVICE_KIND_COLUMNS = `pa.category AS asset_category, dv.category AS catalog_category, NULLIF(trim(concat_ws(' ', dv.manufacturer, dv.model)), '') AS catalog_model`;
type KindRow = { type: string; name?: string | null; asset_category: string | null; catalog_category: string | null; catalog_model?: string | null };
export const camsTypeOfRow = (row: KindRow) =>
  camsTypeFor({ type: row.type, assetCategory: row.asset_category, catalogCategory: row.catalog_category, name: row.name, model: row.catalog_model });
export const camsKindOf = (row: KindRow): CamsImportType | null => {
  const t = camsTypeOfRow(row);
  return "type" in t ? t.type : null;
};
export const NO_DOOR_REASON = "Pick the door it belongs to (As-built details) before it can go to CAMS";

const jamaicaDate = (v: unknown) => (v ? new Date(v as string).toLocaleDateString("en-CA", { timeZone: "America/Jamaica" }) : null);
const isoDate = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);

export interface DeviceTarget { clientId: number; zoneName?: string | null }

// A sensor type for CAMS's intrusion list, from the device's name.
// R1: what an Other equipment item is, for CAMS's Type column.
const OTHER_TYPE: Record<string, string> = { ups: "UPS", rack: "Rack", "patch-panel": "Patch panel", intercom: "Intercom" };
const otherTypeFor = (d: { catalog_category?: string | null; asset_category?: string | null; type?: string; name?: string | null; catalog_model?: string | null }) => {
  if (d.catalog_category && OTHER_TYPE[d.catalog_category]) return OTHER_TYPE[d.catalog_category];
  if (d.asset_category === "intercom" || d.type === "intercom") return "Intercom";
  const text = `${d.name || ""} ${d.catalog_model || ""}`;
  if (/\b(ups|power suppl(y|ies)|psus?|batter(y|ies)|transformers?)\b/i.test(text)) return /\bups\b/i.test(text) ? "UPS" : "Power supply";
  if (/\bpatch panels?\b/i.test(text)) return "Patch panel";
  if (/\bracks?\b/i.test(text)) return "Rack";
  if (/\bintercoms?\b/i.test(text)) return "Intercom";
  return "Other";
};

const sensorTypeFor = (name: string) =>
  /keypad/i.test(name) ? "Keypad" : /siren|strobe|sounder/i.test(name) ? "Siren" : /panel/i.test(name) ? "Panel" : /pir|motion|sensor|detector|contact|glass/i.test(name) ? "Sensor" : "";

// What CAMS needs for one device: { payload } or { skip } with the reason. target overrides the
// CAMS client and zone (the manual Send to CAMS picks them); otherwise they come from the links.
export async function devicePayload(deviceId: string, actor?: string, target?: DeviceTarget): Promise<{ payload: any; projectId: string; name: string } | { skip: string; permanent: boolean }> {
  const d = (await pool.query(
    `SELECT idv.*, z.name AS zone_name, z.project_id, p.name AS project_name, p.is_demo, p.client_id,
            c.cams_client_id AS client_cams_id, cpc.cams_client_id AS override_cams_id, cs.cams_zone_id,
            ${DEVICE_KIND_COLUMNS}, dv.manufacturer, dv.model, dv.resolution
     FROM install_devices idv JOIN install_zones z ON z.id = idv.zone_id JOIN projects p ON p.id = z.project_id
     LEFT JOIN clients c ON c.id = p.client_id
     LEFT JOIN client_sites cs ON cs.id = p.site_id
     LEFT JOIN cams_project_clients cpc ON cpc.project_id = p.id
     ${DEVICE_KIND_SQL}
     WHERE idv.id::text = $1`, [deviceId])).rows[0];
  if (!d) return { skip: "The device no longer exists", permanent: true };
  if (d.is_demo) return { skip: "Demo project", permanent: true };
  const kind = camsTypeOfRow(d);
  if ("skip" in kind) return { skip: kind.skip, permanent: true };
  const type = kind.type;
  const doors = type === "doors" ? (await doorsByDevice([d.id])).get(d.id) || [] : [];
  if (type === "doors" && !doors.length) return { skip: NO_DOOR_REASON, permanent: true };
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
  const warranty = s(isoDate(d.warranty_expiry));
  const make = s(d.manufacturer);
  let part: DoorPart | null = null;
  let fields: Record<string, string>;
  switch (type) {
    case "cameras": fields = { ...common, model: s(d.model), manufacturer: make, resolution: s(d.resolution), ip_address: s(d.ip_address), mac_address: s(d.mac_address), warranty, login_username: s(d.camera_username), login_password: s(d.camera_password) }; break;
    case "doors": {
      // One part of the door(s): its own fields, and who installed it and when (kept only while the door has none).
      part = doorPartOf({ door_part: d.door_part, name: d.name, model: d.catalog_model });
      const base = { tech: s(d.assignee || actor), install_date: s(installedOn) };
      fields = part === "reader" ? { ...base, reader: s(d.door_reader || d.catalog_model), reader_warranty_expiry: warranty }
        : part === "lock" ? { ...base, lock_type: s(d.door_lock_type), lock_warranty_expiry: warranty }
        : part === "controller" ? { ...base, controller_type: s(d.door_controller_type), ip_address: s(d.ip_address), mac_address: s(d.mac_address), controller_warranty_expiry: warranty }
        : base;
      break;
    }
    case "servers": fields = { ...common, make, model: s(d.model), serial: s(d.serial_number), warranty_expiry: warranty }; break;
    case "storage": fields = { ...common, type: d.catalog_category === "nvr" ? "NVR" : "", make, model: s(d.model), serial: s(d.serial_number), warranty_expiry: warranty }; break;
    case "switches": fields = { ...common, model: s(d.model), firmware: s(d.firmware), ip_address: s(d.ip_address), mac_address: s(d.mac_address), warranty_expiry: warranty }; break;
    case "intrusion": fields = { ...common, module: s(d.model), sensor_type: sensorTypeFor(d.name), ip_address: s(d.ip_address), warranty_expiry: warranty }; break;
    // Stations and monitors have no comments in CAMS.
    case "stations": fields = { name: d.name, make, model: s(d.model), ip_address: s(d.ip_address), install_date: s(installedOn), warranty_expiry: warranty }; break;
    case "monitors": fields = { name: d.name, make, model: s(d.model), install_date: s(installedOn), warranty_expiry: warranty }; break;
    case "other_equipment": fields = { ...common, type: otherTypeFor(d), make, model: s(d.model), serial: s(d.serial_number), ip_address: s(d.ip_address), mac_address: s(d.mac_address), warranty_expiry: warranty }; break;
    default: fields = { ...common, vendor: make, version: s(d.firmware), warranty_expiry: warranty };
  }
  return {
    projectId: d.project_id, name: d.name,
    payload: {
      eest_device_id: d.id, type, client_id: clientId, ...(zoneId ? { zone_id: zoneId } : {}), zone: zoneName || d.zone_name, fields,
      ...(part ? { part, doors: doors.map((x) => ({ eest_door_id: x.id, name: x.name, door_swing: s(x.doorSwing), access_type: s(x.accessType), anti_passback: s(x.antiPassback) })) } : {}),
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
// Queues each device that's in CAMS already or has passed commissioning (after its door changed).
export async function queueReadyDevices(deviceIds: string[], actor?: string | null): Promise<void> {
  if (!deviceIds.length) return;
  const rows = (await pool.query(
    `SELECT d.id FROM install_devices d WHERE d.id::text = ANY($1::text[])
       AND (d.cams_sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM commissioning_checklists cc WHERE cc.device_id = d.id::text AND cc.status = 'pass'))`, [deviceIds])).rows;
  for (const r of rows) queueDeviceToCams(r.id, actor);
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
