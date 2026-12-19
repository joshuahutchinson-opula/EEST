import type { Pool, PoolClient } from "pg";
import { installAssignees } from "./team";

// EEST-057: where an inventory item is. One of four types; the second pick (technician, client) is
// required for those two, a site is optional with a client, and Other carries a short note.
// The old free-form locations list (inventory_locations) is no longer edited; Storage unit keeps
// pointing at its default record so older queries still group storage stock.

export const LOCATION_TYPES = ["storage", "vehicle", "client", "other"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];
export const LOCATION_TYPE_LABELS: Record<LocationType, string> = {
  storage: "Storage unit", vehicle: "Technician vehicle", client: "With client", other: "Other",
};

export interface ItemLocation {
  type: LocationType;
  technician?: string | null;
  clientId?: string | null;
  siteId?: string | null;
  note?: string | null;
}

type Db = Pool | PoolClient;

export class LocationError extends Error {
  status = 400;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

// Validates a location from a request body. Returns null when none was sent (keep / default).
export async function parseLocation(db: Db, raw: unknown): Promise<ItemLocation | null> {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "object") throw new LocationError("Pick a location");
  const r = raw as Record<string, unknown>;
  const type = r.type as LocationType;
  if (!LOCATION_TYPES.includes(type)) throw new LocationError("Pick a location: Storage unit, Technician vehicle, With client or Other");
  if (type === "storage") return { type };
  if (type === "vehicle") {
    const technician = str(r.technician, 100);
    if (!technician) throw new LocationError("Pick which technician's vehicle");
    const known = installAssignees().technicians.find((t) => t.toLowerCase() === technician.toLowerCase());
    if (!known) throw new LocationError("Pick a technician from the list");
    return { type, technician: known };
  }
  if (type === "client") {
    const clientId = str(r.clientId, 64);
    if (!clientId) throw new LocationError("Pick which client");
    const c = (await db.query(`SELECT id FROM clients WHERE id::text = $1`, [clientId])).rows[0];
    if (!c) throw new LocationError("Client not found");
    const siteId = str(r.siteId, 64);
    if (siteId) {
      const s = (await db.query(`SELECT id FROM client_sites WHERE id::text = $1 AND client_id = $2`, [siteId, c.id])).rows[0];
      if (!s) throw new LocationError("That site isn't one of the client's");
      return { type, clientId: c.id, siteId: s.id };
    }
    return { type, clientId: c.id, siteId: null };
  }
  const note = str(r.note, 120);
  if (!note) throw new LocationError("Add a short note for Other, e.g. Supplier for repair");
  return { type: "other", note };
}

// Column values for inventory_items (location_id stays on the default record for Storage unit).
export async function locationColumns(db: Db, loc: ItemLocation) {
  const storageId = loc.type === "storage" ? (await db.query(`SELECT id FROM inventory_locations WHERE is_default LIMIT 1`)).rows[0]?.id ?? null : null;
  return {
    location_type: loc.type,
    location_technician: loc.type === "vehicle" ? loc.technician ?? null : null,
    location_client_id: loc.type === "client" ? loc.clientId ?? null : null,
    location_site_id: loc.type === "client" ? loc.siteId ?? null : null,
    location_note: loc.type === "other" ? loc.note ?? null : null,
    location_id: storageId,
  };
}

// Writes a location onto an item (inside the caller's transaction).
export async function setItemLocation(db: Db, itemId: string, loc: ItemLocation): Promise<void> {
  const c = await locationColumns(db, loc);
  await db.query(
    `UPDATE inventory_items SET location_type = $2, location_technician = $3, location_client_id = $4, location_site_id = $5, location_note = $6, location_id = $7, updated_at = NOW() WHERE id = $1`,
    [itemId, c.location_type, c.location_technician, c.location_client_id, c.location_site_id, c.location_note, c.location_id]
  );
}

// SQL for the joins and columns a label needs; `ii` is the inventory_items alias.
export const LOCATION_JOINS = (ii = "ii") => `
  LEFT JOIN clients loc_c ON loc_c.id = ${ii}.location_client_id
  LEFT JOIN client_sites loc_s ON loc_s.id = ${ii}.location_site_id
  LEFT JOIN inventory_locations loc_l ON loc_l.id = ${ii}.location_id`;
export const LOCATION_COLUMNS = `COALESCE(NULLIF(trim(loc_c.code), ''), loc_c.name) AS loc_client_label, loc_c.name AS loc_client_name, loc_s.name AS loc_site_name, loc_l.name AS loc_legacy_name`;

// The same label as locationLabel, in SQL (needs LOCATION_JOINS).
export const LOCATION_LABEL_SQL = (ii = "ii") => `CASE ${ii}.location_type
    WHEN 'storage' THEN 'Storage unit'
    WHEN 'vehicle' THEN 'Technician vehicle · ' || COALESCE(${ii}.location_technician, '?')
    WHEN 'client' THEN 'With client · ' || COALESCE(NULLIF(trim(loc_c.code), ''), loc_c.name, '?') || COALESCE(' (' || loc_s.name || ')', '')
    WHEN 'other' THEN 'Other' || COALESCE(' · ' || ${ii}.location_note, '')
    ELSE loc_l.name END`;

// "Storage unit", "Technician vehicle · Marvin", "With client · KFTL (Main warehouse)", "Other · Supplier for repair".
export function locationLabel(row: any): string | undefined {
  switch (row.location_type as LocationType | null) {
    case "storage": return LOCATION_TYPE_LABELS.storage;
    case "vehicle": return `${LOCATION_TYPE_LABELS.vehicle} · ${row.location_technician || "?"}`;
    case "client": return `${LOCATION_TYPE_LABELS.client} · ${row.loc_client_label || "?"}${row.loc_site_name ? ` (${row.loc_site_name})` : ""}`;
    case "other": return `${LOCATION_TYPE_LABELS.other}${row.location_note ? ` · ${row.location_note}` : ""}`;
    default: return row.loc_legacy_name || undefined;
  }
}

export function mapLocation(row: any): ItemLocation | undefined {
  if (!row.location_type) return undefined;
  return {
    type: row.location_type,
    technician: row.location_technician || undefined,
    clientId: row.location_client_id || undefined,
    siteId: row.location_site_id || undefined,
    note: row.location_note || undefined,
  };
}

// The label of a location about to be stored (history rows keep it as text).
export async function labelOf(db: Db, loc: ItemLocation): Promise<string> {
  if (loc.type !== "client") return locationLabel({ location_type: loc.type, location_technician: loc.technician, location_note: loc.note })!;
  const r = (await db.query(
    `SELECT COALESCE(NULLIF(trim(c.code), ''), c.name) AS loc_client_label, s.name AS loc_site_name
     FROM clients c LEFT JOIN client_sites s ON s.id::text = $2 WHERE c.id::text = $1`, [loc.clientId, loc.siteId || ""])).rows[0] || {};
  return locationLabel({ location_type: "client", ...r })!;
}

// Turns an old free-form location name into a type (the one-time move, and the CSV import's
// Location column). Storage/blank -> Storage unit; a client's code or name -> With client; a
// technician's name (alone or with "van"/"vehicle") -> Technician vehicle; anything else -> Other.
export interface Classifier {
  clients: { id: string; code: string | null; name: string }[];
  sites: { id: string; client_id: string; name: string }[];
  technicians: string[];
}
export async function loadClassifier(db: Db): Promise<Classifier> {
  const [clients, sites] = await Promise.all([
    db.query(`SELECT id, code, name FROM clients ORDER BY archived, lower(name)`),
    db.query(`SELECT id, client_id, name FROM client_sites ORDER BY archived, lower(name)`),
  ]);
  return { clients: clients.rows, sites: sites.rows, technicians: installAssignees().technicians };
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function classifyLocationName(name: string | null | undefined, k: Classifier): ItemLocation {
  const raw = (name || "").trim();
  // A label this app wrote (the CSV export): "<type> · <detail>".
  const m = raw.match(/^(Storage unit|Technician vehicle|With client|Other)\s*(?:·\s*(.*))?$/i);
  if (m) {
    const kind = m[1].toLowerCase(), detail = (m[2] || "").trim();
    if (kind === "storage unit") return { type: "storage" };
    if (kind === "other") return detail ? { type: "other", note: detail.slice(0, 120) } : { type: "storage" };
    if (kind === "technician vehicle") {
      const tech = k.technicians.find((t) => norm(t) === norm(detail));
      if (tech) return { type: "vehicle", technician: tech };
    }
    if (kind === "with client") {
      const cm = detail.match(/^(.*?)\s*(?:\((.*)\))?$/);
      const who = norm(cm?.[1] || ""), site = norm(cm?.[2] || "");
      const client = k.clients.find((c) => (c.code && norm(c.code) === who) || norm(c.name) === who);
      if (client) return { type: "client", clientId: client.id, siteId: (site && k.sites.find((s) => s.client_id === client.id && norm(s.name) === site)?.id) || null };
    }
  }
  const n = norm(raw);
  if (!n || n === "storage" || n === "storage unit" || n === "store" || n === "storeroom" || n === "warehouse") return { type: "storage" };
  const client = k.clients.find((c) => (c.code && norm(c.code) === n) || norm(c.name) === n);
  if (client) return { type: "client", clientId: client.id, siteId: null };
  const words = new Set(n.split(" "));
  const tech = k.technicians.find((t) => {
    const full = norm(t);
    const first = full.split(" ")[0];
    return n === full || n === first || ((words.has("van") || words.has("vehicle") || words.has("truck")) && (n.includes(full) || words.has(first)));
  });
  if (tech) return { type: "vehicle", technician: tech };
  return { type: "other", note: raw.slice(0, 120) };
}

// One-time move (runs at startup; only rows without a type yet, so it's safe to rerun): each item's
// old location record name becomes one of the four types. Old location records stay, unused.
export async function moveLegacyInventoryLocations(db: PoolClient): Promise<void> {
  const rows = (await db.query(
    `SELECT ii.id, ii.name, COALESCE(l.name, ii.location) AS old FROM inventory_items ii
     LEFT JOIN inventory_locations l ON l.id = ii.location_id WHERE ii.location_type IS NULL`)).rows;
  if (!rows.length) return;
  const k = await loadClassifier(db);
  const counts: Record<LocationType, number> = { storage: 0, vehicle: 0, client: 0, other: 0 };
  const others = new Map<string, number>();
  await db.query("BEGIN");
  try {
    for (const r of rows) {
      const loc = classifyLocationName(r.old, k);
      await setItemLocation(db, r.id, loc);
      counts[loc.type]++;
      if (loc.type === "other") others.set(loc.note || "", (others.get(loc.note || "") || 0) + 1);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
  console.log(`[eest-057] Inventory locations moved: ${rows.length} items: Storage unit ${counts.storage}, Technician vehicle ${counts.vehicle}, With client ${counts.client}, Other ${counts.other}` +
    (others.size ? `. Left as Other: ${[...others].map(([n, c]) => `"${n}" (${c})`).join(", ")}` : ""));
}
