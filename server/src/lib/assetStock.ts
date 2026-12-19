import type { PoolClient } from "pg";
import pool from "../db";
import { DEVICE_CATEGORIES, type AssetCategoryId } from "./categories";
import { applyAction, InventoryError, type Actor } from "./inventory";
import { LOCATION_JOINS, LOCATION_LABEL_SQL } from "./inventoryLocation";

// Project assets added from Inventory (EEST-003). Adding an asset from stock reserves that stock to
// the project and links it to the asset (project_asset_inventory), so removing the asset, or lowering
// its quantity, can return exactly that stock to storage.
//
// Stock is offered in groups: tracked units of one Device Library model (or of one name, for units
// with no model), and each bulk item. A group's "available" is what's in storage plus units already
// reserved to this project that no asset has claimed yet.

type Db = { query: PoolClient["query"] };

export interface StockGroup {
  key: string;                 // unit:d:<deviceId> | unit:n:<name> | bulk:<itemId>
  kind: "unit" | "bulk";
  name: string;
  model?: string;
  deviceId?: string;
  assetCategory: AssetCategoryId;
  available: number;
  reservedHere: number;
  locations: string;
  unitCost?: number | null;    // purchase cost, admins only
}

const assetCategoryForDevice = (deviceCategory: string | null | undefined): AssetCategoryId =>
  (deviceCategory && (DEVICE_CATEGORIES as Record<string, { assetCategory: AssetCategoryId }>)[deviceCategory]?.assetCategory) || "other";

async function projectInfo(db: Db, projectId: string): Promise<{ id: string; name: string; isDemo: boolean }> {
  const p = (await db.query(`SELECT id, name, is_demo FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [projectId])).rows[0];
  if (!p) throw new InventoryError("Project not found", 404);
  return { id: p.id, name: p.name, isDemo: p.is_demo === true };
}

const UNLINKED = `NOT EXISTS (SELECT 1 FROM project_asset_inventory pai WHERE pai.item_id = ii.id)`;

export async function availableStock(projectId: string, admin: boolean): Promise<StockGroup[]> {
  const project = await projectInfo(pool, projectId);
  const units = (await pool.query(
    `SELECT device_id, name_key, MIN(name) AS name, MIN(manufacturer) AS manufacturer, MIN(model) AS model, MIN(device_category) AS device_category,
            COUNT(*) FILTER (WHERE status = 'in_storage')::int AS in_storage,
            COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_here,
            AVG(purchase_cost) AS unit_cost, string_agg(DISTINCT location_name, ', ') AS locations
     FROM (
       SELECT ii.device_id, CASE WHEN ii.device_id IS NULL THEN lower(trim(ii.name)) END AS name_key, ii.name, d.manufacturer, d.model, d.category AS device_category,
              ii.status, ii.purchase_cost, ${LOCATION_LABEL_SQL("ii")} AS location_name
       FROM inventory_items ii LEFT JOIN devices d ON d.id = ii.device_id${LOCATION_JOINS("ii")}
       WHERE ii.kind = 'unit' AND ii.is_demo = $2
         AND (ii.status = 'in_storage' OR (ii.status = 'reserved' AND ii.project_id = $1 AND ${UNLINKED}))
     ) s
     GROUP BY device_id, name_key`,
    [project.id, project.isDemo]
  )).rows;
  const bulk = (await pool.query(
    `SELECT ii.id, ii.name, ii.quantity_on_hand, ii.purchase_cost, ${LOCATION_LABEL_SQL("ii")} AS location_name
     FROM inventory_items ii${LOCATION_JOINS("ii")}
     WHERE ii.kind = 'bulk' AND ii.quantity_on_hand > 0 AND ii.is_demo = $1 ORDER BY ii.name`,
    [project.isDemo]
  )).rows;
  const groups: StockGroup[] = [
    ...units.map((u) => ({
      key: u.device_id ? `unit:d:${u.device_id}` : `unit:n:${u.name_key}`,
      kind: "unit" as const,
      name: u.device_id ? [u.manufacturer, u.model].filter(Boolean).join(" ") || u.name : u.name,
      model: u.model || undefined,
      deviceId: u.device_id || undefined,
      assetCategory: assetCategoryForDevice(u.device_category),
      available: Number(u.in_storage) + Number(u.reserved_here),
      reservedHere: Number(u.reserved_here),
      locations: u.locations || "",
      ...(admin ? { unitCost: u.unit_cost === null ? null : Number(u.unit_cost) } : {}),
    })),
    ...bulk.map((b) => ({
      key: `bulk:${b.id}`,
      kind: "bulk" as const,
      name: b.name,
      assetCategory: /cable|wire|cat-?6|fiber|coax/i.test(b.name) ? "cable-wire" as const : "other" as const,
      available: Number(b.quantity_on_hand) || 0,
      reservedHere: 0,
      locations: b.location_name || "",
      ...(admin ? { unitCost: b.purchase_cost === null ? null : Number(b.purchase_cost) } : {}),
    })),
  ];
  return groups.filter((g) => g.available > 0).sort((a, b) => a.name.localeCompare(b.name));
}

export interface Taken { group: StockGroup | null; deviceId: string | null; name: string; unitCost: number | null; links: { itemId: string; quantity: number }[]; deviceCategory: string | null }

// Reserves `quantity` of a stock group to the project (units already reserved here and unclaimed
// first), inside the caller's transaction. Throws a 409 when there isn't enough.
// opts.reserveOnly (EEST-058): reserved to the project without an asset, from storage only (units
// already reserved here are the project's already).
export async function takeStock(client: PoolClient, projectId: string, key: string, quantity: number, actor: Actor, opts: { reserveOnly?: boolean } = {}): Promise<Taken> {
  if (!Number.isInteger(quantity) || quantity < 1) throw new InventoryError("Quantities must be whole numbers of 1 or more");
  const project = await projectInfo(client, projectId);
  const note = opts.reserveOnly ? `Reserved for ${project.name} (not on the equipment list)` : `Reserved for ${project.name} (added as asset)`;
  if (key.startsWith("bulk:")) {
    const item = (await client.query(`SELECT id, name, purchase_cost, quantity_on_hand FROM inventory_items WHERE id::text = $1 AND kind = 'bulk'`, [key.slice(5)])).rows[0];
    if (!item) throw new InventoryError("That stock item no longer exists", 404);
    if (Number(item.quantity_on_hand) < quantity) throw new InventoryError(`Only ${Number(item.quantity_on_hand) || 0} of ${item.name} available`, 409);
    await applyAction(client, item.id, { action: "reserve", quantity, projectId: project.id, notes: note }, actor);
    return { group: null, deviceId: null, name: item.name, unitCost: item.purchase_cost === null ? null : Number(item.purchase_cost), links: [{ itemId: item.id, quantity }], deviceCategory: null };
  }
  const m = /^unit:(d|n):(.+)$/.exec(key);
  if (!m) throw new InventoryError("Unknown stock item");
  const match = m[1] === "d" ? `ii.device_id::text = $2` : `ii.device_id IS NULL AND lower(trim(ii.name)) = $2`;
  const here = opts.reserveOnly ? [] : (await client.query(
    `SELECT ii.id FROM inventory_items ii WHERE ii.kind = 'unit' AND ii.status = 'reserved' AND ii.project_id = $1 AND ${match} AND ${UNLINKED}
     ORDER BY ii.created_at LIMIT $3 FOR UPDATE SKIP LOCKED`, [project.id, m[2], quantity]
  )).rows.map((r) => r.id as string);
  const stored = here.length < quantity ? (await client.query(
    `SELECT ii.id FROM inventory_items ii WHERE ii.kind = 'unit' AND ii.status = 'in_storage' AND ii.is_demo = $1 AND ${match}
     ORDER BY ii.created_at LIMIT $3 FOR UPDATE SKIP LOCKED`, [project.isDemo, m[2], quantity - here.length]
  )).rows.map((r) => r.id as string) : [];
  const ids = [...here, ...stored];
  if (ids.length < quantity) throw new InventoryError(`Only ${ids.length} available in Inventory`, 409);
  for (const id of stored) await applyAction(client, id, { action: "reserve", projectId: project.id, notes: note }, actor);
  const info = (await client.query(
    `SELECT MIN(ii.name) AS name, MIN(ii.device_id::text) AS device_id, AVG(ii.purchase_cost) AS unit_cost, MIN(d.category) AS device_category, MIN(concat_ws(' ', d.manufacturer, d.model)) AS device_name
     FROM inventory_items ii LEFT JOIN devices d ON d.id = ii.device_id WHERE ii.id = ANY($1::uuid[])`, [ids]
  )).rows[0];
  return {
    group: null, deviceId: info.device_id || null, name: info.device_name?.trim() || info.name, deviceCategory: info.device_category || null,
    unitCost: info.unit_cost === null ? null : Number(info.unit_cost), links: ids.map((itemId) => ({ itemId, quantity: 1 })),
  };
}

export async function linkStock(client: PoolClient, assetId: string, links: { itemId: string; quantity: number }[]): Promise<void> {
  for (const l of links) await client.query(`INSERT INTO project_asset_inventory (asset_id, item_id, quantity) VALUES ($1, $2, $3)`, [assetId, l.itemId, l.quantity]);
}

// How much stock is linked to each of a project's assets.
export async function linkedQuantities(projectId: string): Promise<Map<string, number>> {
  const rows = (await pool.query(
    `SELECT pai.asset_id, SUM(pai.quantity)::int AS n FROM project_asset_inventory pai JOIN project_assets pa ON pa.id = pai.asset_id WHERE pa.project_id = $1 GROUP BY pai.asset_id`, [projectId]
  )).rows;
  return new Map(rows.map((r) => [r.asset_id, Number(r.n)]));
}

// Units of each Device Library model in storage (for "N available in Inventory" on assets to be ordered).
export async function unitsInStorageByDevice(isDemo: boolean): Promise<Map<string, number>> {
  const rows = (await pool.query(
    `SELECT device_id::text AS device_id, COUNT(*)::int AS n FROM inventory_items WHERE kind = 'unit' AND status = 'in_storage' AND device_id IS NOT NULL AND is_demo = $1 GROUP BY device_id`, [isDemo]
  )).rows;
  return new Map(rows.map((r) => [r.device_id, Number(r.n)]));
}

// Unlinks `quantity` of an asset's stock (all of it when null), reserved stock first. With release,
// stock still reserved to the project goes back to storage (logged); otherwise it stays reserved to
// the project, just no longer tied to the asset. Returns how many went back to storage.
export async function releaseStock(client: PoolClient, assetId: string, projectId: string, quantity: number | null, release: boolean, actor: Actor, why: string): Promise<number> {
  const links = (await client.query(
    `SELECT pai.id, pai.item_id, pai.quantity, ii.kind, ii.status, ii.project_id FROM project_asset_inventory pai JOIN inventory_items ii ON ii.id = pai.item_id
     WHERE pai.asset_id = $1 ORDER BY (ii.status = 'reserved') DESC, pai.created_at DESC FOR UPDATE OF pai`, [assetId]
  )).rows;
  let left = quantity ?? Infinity;
  let returned = 0;
  for (const l of links) {
    if (left <= 0) break;
    const n = Math.min(Number(l.quantity), left);
    if (release) {
      if (l.kind === "unit" && l.status === "reserved" && String(l.project_id) === String(projectId)) {
        await applyAction(client, l.item_id, { action: "check_in", notes: `Returned to storage (${why})` }, actor);
        returned += 1;
      } else if (l.kind === "bulk") {
        await applyAction(client, l.item_id, { action: "check_in", quantity: n, projectId, notes: `Returned to storage (${why})` }, actor);
        returned += n;
      }
    }
    if (n >= Number(l.quantity)) await client.query(`DELETE FROM project_asset_inventory WHERE id = $1`, [l.id]);
    else await client.query(`UPDATE project_asset_inventory SET quantity = quantity - $2 WHERE id = $1`, [l.id, n]);
    left -= n;
  }
  return returned;
}
