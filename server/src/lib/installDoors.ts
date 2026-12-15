import pool from "../db";

// Doors on the install tracker (Item A). In EEST a door isn't a device: readers, locks, controllers
// and other door hardware (exit buttons, door contacts) are, and each belongs to a door by name in
// its zone. A controller can serve several doors. The door keeps its own details (swing, access
// type, anti-passback), with CAMS's own values. When sent to CAMS each part fills in its door's
// record there (lib/camsDevices.ts).

// CAMS's own dropdown values, so nothing is mapped or guessed.
export const DOOR_LOCK_TYPES = ["Maglock", "Wireless", "Door Stripe"];
export const DOOR_ACCESS_TYPES = ["Read In", "Read In/Read Out", "Read In/RTE Out", "APB Free Flow"];
export const DOOR_SWINGS = ["Swing In", "Swing Out"];
export const DOOR_CONTROLLER_TYPES = ["1DBC", "2DBC", "4DBC", "8DBC", "8DC", "Area Controller", "Door Controller", "ISC", "RIM", "Gateway"];

export const DOOR_PARTS = ["reader", "lock", "controller", "other"] as const;
export type DoorPart = (typeof DOOR_PARTS)[number];
export const DOOR_PART_LABEL: Record<DoorPart, string> = { reader: "reader", lock: "lock", controller: "controller", other: "door hardware" };
const isDoorPart = (v: unknown): v is DoorPart => typeof v === "string" && (DOOR_PARTS as readonly string[]).includes(v);

// The part a device most likely is, from its name and model, until someone picks it.
export function guessDoorPart(text: string): DoorPart {
  if (/\b(controllers?|[1248]dbc|8dc|isc|rim|gateway|access control panel)\b/i.test(text)) return "controller";
  if (/\b(readers?|biometric|fingerprint|card terminal)\b/i.test(text)) return "reader";
  if (/\b(locks?|mag ?locks?|strikes?|door stripe|deadbolt|bolt)\b/i.test(text)) return "lock";
  return "other";
}
export const doorPartOf = (row: { door_part?: string | null; name?: string | null; model?: string | null }): DoorPart =>
  isDoorPart(row.door_part) ? row.door_part : guessDoorPart(`${row.name || ""} ${row.model || ""}`);

export interface InstallDoor { id: string; name: string; doorSwing: string | null; accessType: string | null; antiPassback: string | null }
const mapDoor = (r: any): InstallDoor => ({ id: r.id, name: r.name, doorSwing: r.door_swing || null, accessType: r.door_access_type || null, antiPassback: r.door_anti_passback || null });

// Each device's doors, by device id.
export async function doorsByDevice(deviceIds: string[]): Promise<Map<string, InstallDoor[]>> {
  const out = new Map<string, InstallDoor[]>();
  if (!deviceIds.length) return out;
  const rows = (await pool.query(
    `SELECT l.device_id, x.* FROM install_device_doors l JOIN install_doors x ON x.id = l.door_id WHERE l.device_id::text = ANY($1::text[]) ORDER BY lower(x.name)`, [deviceIds])).rows;
  for (const r of rows) {
    const list = out.get(r.device_id) || [];
    list.push(mapDoor(r));
    out.set(r.device_id, list);
  }
  return out;
}

// Each zone's doors, by zone id.
export async function doorsByZone(zoneIds: string[]): Promise<Map<string, InstallDoor[]>> {
  const out = new Map<string, InstallDoor[]>();
  if (!zoneIds.length) return out;
  const rows = (await pool.query(`SELECT * FROM install_doors WHERE zone_id::text = ANY($1::text[]) ORDER BY lower(name)`, [zoneIds])).rows;
  for (const r of rows) {
    const list = out.get(r.zone_id) || [];
    list.push(mapDoor(r));
    out.set(r.zone_id, list);
  }
  return out;
}

export class DoorInputError extends Error {}

// Sets a device's part and doors from { part?, doors?: [names], doorSwing?, accessType?,
// antiPassback? }. Door names are matched in the device's zone (case aside), or added. A reader,
// lock or other hardware has one door; a controller one or more. Door details are saved on the door
// when there is exactly one. A door no device uses any more is removed. Returns the ids of every
// door touched (before and after), so the devices on them can be updated in CAMS.
export async function setDeviceDoors(deviceId: string, input: unknown): Promise<string[]> {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const dev = (await pool.query(`SELECT id, zone_id, name, door_part FROM install_devices WHERE id::text = $1`, [deviceId])).rows[0];
  if (!dev) throw new DoorInputError("Device not found");
  if (b.part !== undefined && !isDoorPart(b.part)) throw new DoorInputError("part must be reader, lock, controller or other");
  const part: DoorPart = isDoorPart(b.part) ? b.part : doorPartOf(dev);
  let names: string[] | null = null;
  if (b.doors !== undefined) {
    if (!Array.isArray(b.doors)) throw new DoorInputError("doors must be a list of door names");
    const seen = new Set<string>();
    names = [];
    for (const raw of b.doors) {
      const n = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 80) : "";
      if (n && !seen.has(n.toLowerCase())) { seen.add(n.toLowerCase()); names.push(n); }
    }
    if (names.length > 20) throw new DoorInputError("A controller can serve up to 20 doors");
    if (part !== "controller" && names.length > 1) throw new DoorInputError(`A ${DOOR_PART_LABEL[part]} belongs to one door`);
  }
  const details: Record<string, string | null> = {};
  for (const [key, col, choices] of [["doorSwing", "door_swing", DOOR_SWINGS], ["accessType", "door_access_type", DOOR_ACCESS_TYPES], ["antiPassback", "door_anti_passback", null]] as const) {
    if (!(key in b)) continue;
    const v = typeof b[key] === "string" ? (b[key] as string).trim().slice(0, 120) : "";
    if (v && choices && !choices.includes(v)) throw new DoorInputError(`${key} must be one of ${choices.join(", ")}`);
    details[col] = v || null;
  }

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const before = (await db.query(`SELECT door_id FROM install_device_doors WHERE device_id = $1`, [dev.id])).rows.map((r) => r.door_id as string);
    await db.query(`UPDATE install_devices SET door_part = $2 WHERE id = $1`, [dev.id, part]);
    let after = before;
    if (names) {
      after = [];
      for (const n of names) {
        after.push((await db.query(
          `INSERT INTO install_doors (zone_id, name) VALUES ($1, $2) ON CONFLICT (zone_id, (lower(name))) DO UPDATE SET updated_at = NOW() RETURNING id`, [dev.zone_id, n])).rows[0].id);
      }
      await db.query(`DELETE FROM install_device_doors WHERE device_id = $1`, [dev.id]);
      for (const id of after) await db.query(`INSERT INTO install_device_doors (device_id, door_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [dev.id, id]);
    }
    const cols = Object.keys(details);
    if (cols.length && after.length === 1) {
      await db.query(`UPDATE install_doors SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`, [after[0], ...cols.map((c) => details[c])]);
    }
    // Doors in the zone that no device uses any more.
    await db.query(`DELETE FROM install_doors x WHERE x.zone_id = $1 AND NOT EXISTS (SELECT 1 FROM install_device_doors l WHERE l.door_id = x.id)`, [dev.zone_id]);
    await db.query("COMMIT");
    return [...new Set([...before, ...after])];
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

// The devices on these doors (to update them in CAMS after a door's details changed).
export async function devicesOnDoors(doorIds: string[]): Promise<string[]> {
  if (!doorIds.length) return [];
  return (await pool.query(`SELECT DISTINCT device_id FROM install_device_doors WHERE door_id::text = ANY($1::text[])`, [doorIds])).rows.map((r) => r.device_id);
}
