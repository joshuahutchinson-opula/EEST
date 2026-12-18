import pool from "../db";
import { isLate, type PoStage } from "./procurementMath";
import { TRANSACTION_SELECT, mapTransaction } from "./inventory";
import { siteLabel } from "./installSites";

// A project's Equipment list (EEST-040): one row per project asset with what's needed, what's in
// stock for it, what's on order and what's installed. No money here: prices stay on the asset list
// (admins only).
//
// Where the numbers come from:
// - Needed: the asset's quantity.
// - In stock: stock reserved for the project and linked to the asset (project_asset_inventory),
//   plus stock reserved for the project but not linked to any asset that was received on an order
//   line for this asset, or (units) is the asset's Device Library model.
// - On order: lines on the project's orders that aren't in yet (line not received, order not at
//   Received / On site): lines ordered for the asset, or lines of the asset's Device Library model.
// - Installed: the asset's install devices marked complete.
// Stock and order lines that match no asset are listed as "other".

export type EquipmentStatus = "need" | "on_order" | "ready" | "installed";
export interface EquipmentOrderRef { orderId: string; lineId: string; quantity: number; stage: PoStage; expectedArrival: string | null; late: boolean; poNumber: string; supplier: string; open: boolean }
export interface EquipmentRow {
  assetId: string; needed: number; inStock: number; onOrder: number; installed: number; status: EquipmentStatus;
  orders: EquipmentOrderRef[]; devices: { id: string; name: string; zone: string; status: string }[]; itemIds: string[];
}
export interface EquipmentList {
  rows: EquipmentRow[];
  otherOrdered: (EquipmentOrderRef & { description: string })[];
  otherReserved: { id: string; name: string; serialNumber?: string; kind: "unit" | "bulk"; quantity: number }[];
}

const day = (v: any) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

export function statusOf(r: { needed: number; inStock: number; onOrder: number; installed: number }): EquipmentStatus {
  if (r.installed >= r.needed) return "installed";
  if (r.inStock + r.installed >= r.needed) return "ready";
  if (r.needed > r.inStock + r.onOrder + r.installed) return "need";
  return "on_order";
}

export async function equipmentList(projectId: string): Promise<EquipmentList> {
  const today = new Date().toISOString().slice(0, 10);
  const assets = (await pool.query(`SELECT id, quantity, device_store_ref FROM project_assets WHERE project_id = $1 ORDER BY created_at`, [projectId])).rows;
  const rows = new Map<string, EquipmentRow & { ref: string | null }>(assets.map((a) => [a.id, {
    assetId: a.id, ref: a.device_store_ref || null, needed: Number(a.quantity) || 0, inStock: 0, onOrder: 0, installed: 0, status: "need" as EquipmentStatus, orders: [], devices: [], itemIds: [],
  }]));
  const list = [...rows.values()];
  const byRef = (ref: string | null) => (ref ? list.filter((r) => r.ref === ref) : []);
  // The asset of this model that still needs the most, else the first of that model.
  const pickByRef = (ref: string | null, need: (r: EquipmentRow) => number) => {
    const same = byRef(ref);
    return same.find((r) => need(r) > 0) ?? same[0];
  };

  // Installed: install devices of the asset marked complete.
  const devices = (await pool.query(
    `SELECT d.id, d.name, d.status, d.project_asset_id, ${siteLabel("z")} AS zone FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
     WHERE z.project_id = $1 AND d.project_asset_id IS NOT NULL ORDER BY z.sort_order NULLS LAST, z.name, d.name`, [projectId]
  )).rows;
  for (const d of devices) {
    const r = rows.get(d.project_asset_id);
    if (!r) continue;
    r.devices.push({ id: d.id, name: d.name, zone: d.zone, status: d.status });
    if (d.status === "complete") r.installed += 1;
  }

  // Counted stock reserved for the project (from the log, as on the Inventory page).
  const bulkReserved = new Map<string, number>((await pool.query(
    `SELECT it.item_id,
            GREATEST(0, -COALESCE(SUM(it.quantity) FILTER (WHERE it.action IN ('reserve', 'check_out')), 0) - COALESCE(SUM(it.quantity) FILTER (WHERE it.action = 'check_in'), 0))::int AS reserved
     FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id
     WHERE ii.kind = 'bulk' AND it.project_id = $1 AND it.action IN ('reserve', 'check_out', 'check_in') GROUP BY it.item_id`, [projectId]
  )).rows.map((r) => [r.item_id, Number(r.reserved)]));

  // Stock linked to an asset.
  const links = (await pool.query(
    `SELECT pai.asset_id, pai.item_id, pai.quantity, ii.kind, ii.status, ii.project_id::text AS item_project
     FROM project_asset_inventory pai JOIN project_assets pa ON pa.id = pai.asset_id JOIN inventory_items ii ON ii.id = pai.item_id
     WHERE pa.project_id = $1 ORDER BY pai.created_at`, [projectId]
  )).rows;
  const linkedItems = new Set<string>();
  for (const l of links) {
    linkedItems.add(l.item_id);
    const r = rows.get(l.asset_id);
    if (!r) continue;
    if (!r.itemIds.includes(l.item_id)) r.itemIds.push(l.item_id);
    if (l.kind === "unit") { if (l.status === "reserved" && l.item_project === projectId) r.inStock += Number(l.quantity) || 0; }
    else {
      const left = bulkReserved.get(l.item_id) ?? 0;
      const take = Math.min(Number(l.quantity) || 0, left);
      r.inStock += take; bulkReserved.set(l.item_id, left - take);
    }
  }
  const stillNeeded = (r: EquipmentRow) => r.needed - r.installed - r.inStock;

  // Stock reserved for the project and linked to no asset: units, and what's left of counted stock.
  const otherReserved: EquipmentList["otherReserved"] = [];
  const units = (await pool.query(
    `SELECT ii.id, ii.name, ii.serial_number, ii.device_id::text AS device_id,
            (SELECT poi.project_asset_id FROM inventory_transactions t JOIN purchase_order_items poi ON poi.id = t.purchase_order_item_id
             WHERE t.item_id = ii.id AND poi.project_asset_id IS NOT NULL ORDER BY t.created_at LIMIT 1) AS order_asset
     FROM inventory_items ii
     WHERE ii.kind = 'unit' AND ii.status = 'reserved' AND ii.project_id = $1
       AND NOT EXISTS (SELECT 1 FROM project_asset_inventory pai WHERE pai.item_id = ii.id)
     ORDER BY ii.name, ii.serial_number`, [projectId]
  )).rows;
  for (const u of units) {
    const r = (u.order_asset && rows.get(u.order_asset)) || pickByRef(u.device_id, stillNeeded);
    if (r) { r.inStock += 1; r.itemIds.push(u.id); }
    else otherReserved.push({ id: u.id, name: u.name, serialNumber: u.serial_number || undefined, kind: "unit", quantity: 1 });
  }
  const bulkLeft = [...bulkReserved.entries()].filter(([id, n]) => n > 0 && !linkedItems.has(id));
  if (bulkLeft.length) {
    const ids = bulkLeft.map(([id]) => id);
    const fromOrders = (await pool.query(
      `SELECT t.item_id, poi.project_asset_id, SUM(t.quantity)::int AS n FROM inventory_transactions t JOIN purchase_order_items poi ON poi.id = t.purchase_order_item_id
       WHERE t.item_id = ANY($1::uuid[]) AND t.project_id = $2 AND poi.project_asset_id IS NOT NULL GROUP BY t.item_id, poi.project_asset_id`, [ids, projectId]
    )).rows;
    const names = new Map<string, string>((await pool.query(`SELECT id, name FROM inventory_items WHERE id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r.name]));
    for (const [id, total] of bulkLeft) {
      let left = total;
      for (const f of fromOrders.filter((x) => x.item_id === id)) {
        const r = rows.get(f.project_asset_id);
        if (!r || left <= 0) continue;
        const take = Math.min(left, Math.abs(Number(f.n)) || 0);
        if (take > 0) { r.inStock += take; left -= take; if (!r.itemIds.includes(id)) r.itemIds.push(id); }
      }
      if (left > 0) otherReserved.push({ id, name: names.get(id) || "Stock", kind: "bulk", quantity: left });
    }
  }

  // Order lines on the project's orders.
  const lines = (await pool.query(
    `SELECT poi.id, poi.description, poi.quantity, poi.device_id::text AS device_id, poi.project_asset_id, poi.received_at,
            po.id AS order_id, po.stage, po.expected_arrival, po.po_number, po.supplier
     FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.order_id
     WHERE po.project_id = $1 ORDER BY po.created_at, poi.sort_order`, [projectId]
  )).rows;
  const otherOrdered: EquipmentList["otherOrdered"] = [];
  const toOrder = (r: EquipmentRow) => r.needed - r.installed - r.inStock - r.onOrder;
  for (const l of lines) {
    const stage = l.stage as PoStage;
    const open = !l.received_at && stage !== "received" && stage !== "on_site";
    const ref: EquipmentOrderRef = {
      orderId: l.order_id, lineId: l.id, quantity: Number(l.quantity) || 0, stage, expectedArrival: day(l.expected_arrival),
      late: isLate({ stage, expectedArrival: day(l.expected_arrival) }, today), poNumber: l.po_number || "", supplier: l.supplier || "", open,
    };
    const r = (l.project_asset_id && rows.get(l.project_asset_id)) || pickByRef(l.device_id, toOrder);
    if (!r) { otherOrdered.push({ ...ref, description: l.description }); continue; }
    r.orders.push(ref);
    if (open) r.onOrder += ref.quantity;
  }

  for (const r of list) r.status = statusOf(r);
  return { rows: list.map(({ ref: _ref, ...r }) => r), otherOrdered, otherReserved };
}

// The inventory log of an asset's stock: its units' whole history; counted stock only for this project.
export async function equipmentLog(projectId: string, itemIds: string[]) {
  if (!itemIds.length) return [];
  const rows = (await pool.query(
    `${TRANSACTION_SELECT} WHERE it.item_id = ANY($1::uuid[]) AND (ii.kind = 'unit' OR it.project_id = $2) ORDER BY it.created_at DESC, it.id DESC LIMIT 100`,
    [itemIds, projectId]
  )).rows;
  return rows.map(mapTransaction);
}
