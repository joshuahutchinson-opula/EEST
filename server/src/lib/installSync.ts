import { releaseDeviceStock } from "./installStock";
import type { PoolClient } from "pg";
import { installTypeFor } from "./categories";
import { queueDeviceRemovals } from "./camsDevices";

// Install devices follow project assets (R1): every non-cable asset has one install device per unit
// of quantity, named "<Make Model> #n" (or the asset's purpose), linked by project_asset_id, in the
// asset's zone (or the project's "Unassigned" zone) and at the asset's location. Runs beside the
// quote line-item sync (assetSync.ts), inside the same transaction.

export const UNASSIGNED_ZONE = "Unassigned";


const CATEGORY_LABEL: Record<string, string> = {
  camera: "Camera", "access-control": "Access Control", "network-hardware": "Network Hardware", intercom: "Intercom", software: "Software", other: "Device",
};

// A device someone has worked on: past pending, as-built details or photos recorded, or an inventory
// unit installed as it. Syncing never deletes these.
const TOUCHED_SQL = `(d.status <> 'pending'
  OR COALESCE(d.serial_number, d.mac_address, d.ip_address, d.firmware) IS NOT NULL OR d.warranty_expiry IS NOT NULL
  OR jsonb_array_length(COALESCE(d.installed_photos, '[]'::jsonb)) > 0
  OR EXISTS (SELECT 1 FROM inventory_items ii WHERE ii.install_device_id = d.id))`;

export async function unassignedZoneId(client: PoolClient, projectId: string): Promise<string> {
  const found = await client.query(`SELECT id FROM install_zones WHERE project_id = $1 AND name = $2 ORDER BY sort_order LIMIT 1`, [projectId, UNASSIGNED_ZONE]);
  if (found.rows.length) return found.rows[0].id;
  const created = await client.query(
    `INSERT INTO install_zones (name, project_id, sort_order)
     VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM install_zones WHERE project_id = $2)) RETURNING id`,
    [UNASSIGNED_ZONE, projectId]
  );
  return created.rows[0].id;
}

const numberOf = (name: string) => Number(/#(\d+)$/.exec(name)?.[1] ?? 0);

async function removeDevices(client: PoolClient, ids: string[]) {
  if (!ids.length) return;
  // Stock a removed device took goes back to Reserved for the project (inventory follows installation).
  for (const id of ids) await releaseDeviceStock(client, id, { name: "Equipment list change", email: null });
  // Devices already in CAMS are flagged for review there (INT-2).
  await queueDeviceRemovals(client, "idv.id = ANY($1::uuid[])", [ids]);
  await client.query(`DELETE FROM commissioning_checklists WHERE device_id = ANY($1::text[])`, [ids]);
  await client.query(`DELETE FROM install_devices WHERE id = ANY($1::uuid[])`, [ids]);
}

// Brings an asset's install devices in line with it. Returns warnings for the user (e.g. a quantity
// cut that touched devices block).
export async function syncAssetDevices(client: PoolClient, assetId: string): Promise<string[]> {
  const asset = (await client.query(
    `SELECT pa.*, d.manufacturer, d.model, d.category AS device_category FROM project_assets pa LEFT JOIN devices d ON d.id::text = pa.device_store_ref WHERE pa.id = $1`,
    [assetId]
  )).rows[0];
  if (!asset?.project_id) return [];

  const type = installTypeFor(asset.category, asset.device_category);
  const wanted = type === null ? 0 : Math.max(0, Number(asset.quantity) || 0);
  const base = (asset.model ? `${asset.manufacturer || ""} ${asset.model}`.trim() : "") || String(asset.description || "").trim() || String(asset.purpose || "").trim() || CATEGORY_LABEL[asset.category] || "Device";

  // The asset's zone if it belongs to this project, otherwise "Unassigned".
  const zone = asset.zone_id
    ? (await client.query(`SELECT id FROM install_zones WHERE id = $1 AND project_id = $2`, [asset.zone_id, asset.project_id])).rows[0]
    : null;
  const zoneId: string = zone?.id ?? (wanted > 0 ? await unassignedZoneId(client, asset.project_id) : "");

  const devices = (await client.query(
    `SELECT d.id, d.name, d.status, ${TOUCHED_SQL} AS touched FROM install_devices d WHERE d.project_asset_id = $1`,
    [assetId]
  )).rows.sort((a, b) => numberOf(a.name) - numberOf(b.name));

  // Devices not yet complete follow the asset's zone, location and name.
  for (const d of devices) {
    if (d.status === "complete") continue;
    await client.query(
      `UPDATE install_devices SET zone_id = COALESCE($2, zone_id), location = $3, name = $4, type = $5 WHERE id = $1`,
      [d.id, zoneId || null, asset.location || "", `${base} #${numberOf(d.name) || devices.indexOf(d) + 1}`, type]
    );
  }

  const warnings: string[] = [];
  if (devices.length < wanted) {
    let next = Math.max(devices.length, ...devices.map((d) => numberOf(d.name)));
    for (let i = devices.length; i < wanted; i++) {
      next += 1;
      await client.query(
        `INSERT INTO install_devices (zone_id, name, type, location, status, assignee, project_asset_id) VALUES ($1, $2, $3, $4, 'pending', '', $5)`,
        [zoneId, `${base} #${next}`, type, asset.location || "", assetId]
      );
    }
  } else if (devices.length > wanted) {
    const excess = devices.length - wanted;
    // Highest-numbered untouched devices go first.
    const removable = devices.filter((d) => !d.touched).reverse().slice(0, excess);
    await removeDevices(client, removable.map((d) => d.id));
    if (removable.length < excess) {
      const blocking = devices.filter((d) => d.touched).map((d) => d.name);
      warnings.push(
        `Only ${removable.length} of ${excess} install device${excess === 1 ? "" : "s"} could be removed. These have been worked on (status, as-built details, photos or an inventory unit) and were kept: ${blocking.join(", ")}.`
      );
    }
  }
  return warnings;
}

// Before an asset is deleted: removes its untouched devices and unlinks the rest. Returns warnings
// naming the devices that stay.
export async function releaseAssetDevices(client: PoolClient, assetId: string): Promise<string[]> {
  const devices = (await client.query(
    `SELECT d.id, d.name, ${TOUCHED_SQL} AS touched FROM install_devices d WHERE d.project_asset_id = $1`,
    [assetId]
  )).rows;
  await removeDevices(client, devices.filter((d) => !d.touched).map((d) => d.id));
  const kept = devices.filter((d) => d.touched);
  if (!kept.length) return [];
  await client.query(`UPDATE install_devices SET project_asset_id = NULL WHERE id = ANY($1::uuid[])`, [kept.map((d) => d.id)]);
  return [`${kept.length} install device${kept.length === 1 ? " has" : "s have"} been worked on and stay${kept.length === 1 ? "s" : ""} on the Installation page, no longer linked to an asset: ${kept.map((d) => d.name).join(", ")}.`];
}

// One-time backfill: devices for every non-cable asset that has none.
export async function backfillAssetDevices(client: PoolClient): Promise<void> {
  const done = await client.query(`SELECT 1 FROM app_settings WHERE key = 'backfill_asset_devices_v1'`);
  if (done.rows.length) return;
  const assets = await client.query(
    `SELECT pa.id FROM project_assets pa JOIN projects p ON p.id = pa.project_id
     WHERE p.deleted_at IS NULL AND pa.category <> 'cable-wire' AND NOT EXISTS (SELECT 1 FROM install_devices d WHERE d.project_asset_id = pa.id)`
  );
  await client.query("BEGIN");
  try {
    for (const a of assets.rows) await syncAssetDevices(client, a.id);
    await client.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ('backfill_asset_devices_v1', 'true', 'System') ON CONFLICT (key) DO NOTHING`);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
