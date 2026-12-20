import type { PoolClient } from "pg";
import pool from "../db";
import { applyAction, type Actor } from "./inventory";
import { mapLocation, setItemLocation, type ItemLocation } from "./inventoryLocation";

// Inventory follows installation. When an install device is set to Complete, one inventory unit
// reserved to its project for the same equipment line (linked to the device's project asset, else
// the same make and model) is marked Installed, linked to the device, and moved to "With client ›
// <client> (<site>)"; it takes the device's serial if it has none. For counted (bulk) stock, one is
// moved from the project's reserved count to its installed count (the stock left the shelf when it
// was reserved). Moving the device back from Complete, or removing it, reverses this (back to
// Reserved, where it was). With nothing reserved that matches, nothing happens and the device shows
// "No stock reserved". This never blocks the install.

const FROM_RESERVED = "Installed from reserved stock";

interface DeviceRow {
  id: string; name: string; status: string; serial_number: string | null; project_asset_id: string | null;
  project_id: string | null; site_id: string | null; client_id: string | null;
  device_ref: string | null; manufacturer: string | null; model: string | null;
}

async function deviceRow(db: PoolClient, deviceId: string): Promise<DeviceRow | undefined> {
  return (await db.query(
    `SELECT d.id, d.name, d.status, d.serial_number, d.project_asset_id, z.project_id, z.site_id, p.client_id,
            pa.device_store_ref AS device_ref, dv.manufacturer, dv.model
     FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN projects p ON p.id = z.project_id
     LEFT JOIN project_assets pa ON pa.id = d.project_asset_id LEFT JOIN devices dv ON dv.id::text = pa.device_store_ref
     WHERE d.id::text = $1 FOR UPDATE OF d`, [deviceId])).rows[0];
}

// The same equipment line: linked to the device's asset, else (not linked to another of the
// project's assets) the same Device Library model or the same make and model.
const SAME_LINE = `(
  ($2::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM project_asset_inventory pai WHERE pai.item_id = ii.id AND pai.asset_id = $2))
  OR (NOT EXISTS (SELECT 1 FROM project_asset_inventory pai JOIN project_assets pa ON pa.id = pai.asset_id WHERE pai.item_id = ii.id AND pa.project_id = $1 AND pai.asset_id IS DISTINCT FROM $2)
      AND (($3::text IS NOT NULL AND ii.device_id::text = $3)
        OR ($4::text <> '' AND $5::text <> '' AND lower(trim(dv.manufacturer)) = lower(trim($4)) AND lower(trim(dv.model)) = lower(trim($5))))))`;
const LINKED_FIRST = `($2::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM project_asset_inventory pai WHERE pai.item_id = ii.id AND pai.asset_id = $2)) DESC`;

// Counted stock this device has taken (net, per item).
async function bulkTaken(db: PoolClient, deviceId: string): Promise<{ item_id: string; project_id: string }[]> {
  return (await db.query(
    `SELECT item_id, MIN(project_id::text) AS project_id FROM inventory_transactions
     WHERE install_device_id = $1 AND from_reserved AND action IN ('install', 'remove_from_site')
     GROUP BY item_id HAVING SUM(quantity) < 0`, [deviceId])).rows;
}

async function logBulk(db: PoolClient, itemId: string, action: "install" | "remove_from_site", quantity: number, d: DeviceRow, projectId: string, by: Actor) {
  const onHand = Number((await db.query(`SELECT quantity_on_hand FROM inventory_items WHERE id = $1 FOR UPDATE`, [itemId])).rows[0]?.quantity_on_hand) || 0;
  await db.query(
    `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, purpose, project_id, destination, install_device_id, quantity_after, from_reserved, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, clock_timestamp())`,
    [itemId, by.name, by.email, action, quantity, action === "install" ? FROM_RESERVED : "Device no longer installed", projectId, d.name, d.id, onHand]);
}

// Takes stock for a Complete device. Returns "unit" / "bulk" when stock was taken, "none" when
// nothing reserved matched, or "already" when the device already has stock.
async function take(db: PoolClient, d: DeviceRow, by: Actor): Promise<"unit" | "bulk" | "none" | "already"> {
  if (!d.project_id) return "none";
  if ((await db.query(`SELECT 1 FROM inventory_items WHERE install_device_id = $1`, [d.id])).rows.length || (await bulkTaken(db, d.id)).length) return "already";
  const params = [d.project_id, d.project_asset_id, d.device_ref, d.manufacturer || "", d.model || ""];
  const unit = (await db.query(
    `SELECT ii.* FROM inventory_items ii LEFT JOIN devices dv ON dv.id = ii.device_id
     WHERE ii.kind = 'unit' AND ii.status = 'reserved' AND ii.project_id = $1 AND ii.install_device_id IS NULL AND ${SAME_LINE}
     ORDER BY ${LINKED_FIRST}, ii.created_at, ii.id LIMIT 1`, params)).rows[0];
  if (unit) {
    const before = mapLocation(unit) ?? null;
    await applyAction(db, unit.id, { action: "install", projectId: d.project_id, installDeviceId: d.id, destination: d.name }, by);
    let serialCopied = false;
    const serial = String(d.serial_number || "").trim();
    if (!String(unit.serial_number || "").trim() && serial
      && !(await db.query(`SELECT 1 FROM inventory_items WHERE kind = 'unit' AND lower(trim(serial_number)) = lower($1) AND id <> $2`, [serial, unit.id])).rows.length) {
      await db.query(`UPDATE inventory_items SET serial_number = $2 WHERE id = $1`, [unit.id, serial]);
      serialCopied = true;
    }
    if (d.client_id) await setItemLocation(db, unit.id, { type: "client", clientId: d.client_id, siteId: d.site_id });
    await db.query(`UPDATE inventory_items SET install_undo = $2 WHERE id = $1`, [unit.id, JSON.stringify({ location: before, serialCopied })]);
    return "unit";
  }
  // Counted stock: reserved to the project (assigned less returned less already installed from it).
  const bulk = (await db.query(
    `SELECT ii.id FROM inventory_items ii LEFT JOIN devices dv ON dv.id = ii.device_id
     WHERE ii.kind = 'bulk' AND ${SAME_LINE}
       AND (SELECT -COALESCE(SUM(it.quantity) FILTER (WHERE it.action IN ('reserve', 'check_out')), 0)
                   - COALESCE(SUM(it.quantity) FILTER (WHERE it.action = 'check_in'), 0)
                   + COALESCE(SUM(it.quantity) FILTER (WHERE it.from_reserved AND it.action IN ('install', 'remove_from_site')), 0)
            FROM inventory_transactions it WHERE it.item_id = ii.id AND it.project_id = $1) > 0
     ORDER BY ${LINKED_FIRST}, ii.created_at, ii.id LIMIT 1`, params)).rows[0];
  if (bulk) {
    await logBulk(db, bulk.id, "install", -1, d, d.project_id, by);
    return "bulk";
  }
  return "none";
}

// Gives back whatever stock the device took: a unit goes back to Reserved where it was, counted
// stock back to the project's reserved count. Returns the unit's id, if there was one.
export async function releaseDeviceStock(db: PoolClient, deviceId: string, by: Actor): Promise<string | null> {
  const d = await deviceRow(db, deviceId);
  if (!d) return null;
  const unit = (await db.query(`SELECT * FROM inventory_items WHERE install_device_id = $1 AND status = 'installed'`, [d.id])).rows[0];
  if (unit) {
    await applyAction(db, unit.id, { action: "remove_from_site", installDeviceId: d.id }, by);
    const undo = unit.install_undo as { location: ItemLocation | null; serialCopied?: boolean } | null;
    if (undo?.location) await setItemLocation(db, unit.id, undo.location);
    if (undo?.serialCopied) await db.query(`UPDATE inventory_items SET serial_number = NULL WHERE id = $1`, [unit.id]);
    await db.query(`UPDATE inventory_items SET install_undo = NULL WHERE id = $1`, [unit.id]);
  }
  for (const b of await bulkTaken(db, d.id)) await logBulk(db, b.item_id, "remove_from_site", 1, d, b.project_id, by);
  await db.query(`UPDATE install_devices SET no_stock_reserved = FALSE WHERE id = $1`, [d.id]);
  return unit?.id ?? null;
}

// After a device's status changes: Complete takes stock, anything else gives it back. Each device
// is its own transaction; a failure is logged and never blocks the status change.
export async function stockFollowsStatus(deviceIds: string[], by: Actor): Promise<void> {
  for (const id of deviceIds) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const d = await deviceRow(db, id);
      if (d?.status === "complete") {
        const r = await take(db, d, by);
        if (r !== "already") await db.query(`UPDATE install_devices SET no_stock_reserved = $2 WHERE id = $1`, [d.id, r === "none"]);
      } else if (d) {
        await releaseDeviceStock(db, d.id, by);
      }
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      console.error("[install stock] Device", id, "failed:", err);
    } finally {
      db.release();
    }
  }
}

// One-time catch-up for devices already Complete (kept in app_settings with its counts).
const CATCH_UP_KEY = "install_stock_catch_up";
export async function catchUpInstalledStockOnce(): Promise<void> {
  try {
    if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [CATCH_UP_KEY])).rows.length) return;
    const by = { name: "Inventory catch-up", email: null };
    const devices = (await pool.query(
      `SELECT d.id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
       WHERE d.status = 'complete' AND p.deleted_at IS NULL AND NOT p.is_demo ORDER BY d.completed_at NULLS LAST, d.id`)).rows.map((r) => r.id);
    const counts = { devices: devices.length, units: 0, bulk: 0, alreadyLinked: 0, noStock: 0, failed: 0 };
    for (const id of devices) {
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        const d = await deviceRow(db, id);
        const r = d ? await take(db, d, by) : "none";
        if (d && r !== "already") await db.query(`UPDATE install_devices SET no_stock_reserved = $2 WHERE id = $1`, [d.id, r === "none"]);
        await db.query("COMMIT");
        if (r === "unit") counts.units++; else if (r === "bulk") counts.bulk++; else if (r === "already") counts.alreadyLinked++; else counts.noStock++;
      } catch (err) {
        await db.query("ROLLBACK").catch(() => {});
        counts.failed++;
        console.error("[install stock] Catch-up for device", id, "failed:", err);
      } finally {
        db.release();
      }
    }
    await pool.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'System', NOW()) ON CONFLICT (key) DO NOTHING`, [CATCH_UP_KEY, JSON.stringify({ ...counts, at: new Date().toISOString() })]);
    console.log("[install stock] Catch-up done:", counts);
  } catch (err) {
    console.error("[install stock] Catch-up failed:", err);
  }
}
