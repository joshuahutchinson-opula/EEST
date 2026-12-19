import type { PoolClient } from "pg";
import pool from "../db";
import { inventoryCategoryFor } from "./categories";
import { applyAction, defaultLocationId, type Actor } from "./inventory";
import { labelOf, setItemLocation, type ItemLocation } from "./inventoryLocation";
import { notifyTeamMembers } from "./notify";
import { orderLink } from "./links";
import { PO_STAGE_LABELS, isLate, trackingUrl, type PoStage } from "./procurementMath";

// Procurement tracking (F27): purchase orders, their items and their stage timeline. See db.ts.

const day = (v: any) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const num = (v: any) => (v === null || v === undefined ? null : Number(v));
export const todayISO = () => new Date().toISOString().slice(0, 10);

export const ORDER_SELECT = `
  SELECT po.*, p.name AS project_name, p.client AS project_client, p.assignee_name AS project_assignee, p.pipeline_type AS project_pipeline, p.is_demo AS project_is_demo,
    COALESCE((SELECT json_agg(json_build_object('id', i.id, 'description', i.description, 'quantity', i.quantity, 'unitCost', i.unit_cost,
        'deviceId', i.device_id, 'deviceName', NULLIF(concat_ws(' ', d.manufacturer, d.model), ''), 'receivedAt', i.received_at, 'projectAssetId', i.project_asset_id) ORDER BY i.sort_order, i.description)
      FROM purchase_order_items i LEFT JOIN devices d ON d.id = i.device_id WHERE i.order_id = po.id), '[]') AS items,
    COALESCE((SELECT json_agg(json_build_object('id', e.id, 'stage', e.stage, 'occurredAt', e.occurred_at, 'location', e.location, 'note', e.note, 'loggedBy', e.logged_by)
        ORDER BY e.occurred_at, e.created_at)
      FROM purchase_order_events e WHERE e.order_id = po.id), '[]') AS events
  FROM purchase_orders po LEFT JOIN projects p ON p.id = po.project_id`;
// A stock order (EEST-001) has no project: its items go into inventory as available stock.

// One order for the API. Tech gets no costs: no unit costs, shipping, other costs or totals (left
// out, not nulled).
export function mapOrder(row: any, tech: boolean) {
  const items = (row.items || []).map((i: any) => {
    const item: Record<string, unknown> = { id: i.id, description: i.description, quantity: Number(i.quantity), deviceId: i.deviceId || undefined, deviceName: i.deviceName || undefined, receivedAt: i.receivedAt || undefined, projectAssetId: i.projectAssetId || undefined };
    if (!tech) item.unitCost = num(i.unitCost);
    return item;
  });
  const stage = row.stage as PoStage;
  const order: Record<string, unknown> = {
    id: row.id,
    projectId: row.project_id || null,
    projectName: row.project_name || null,
    client: row.project_client || "",
    supplier: row.supplier || "",
    poNumber: row.po_number || "",
    carrier: row.carrier || "",
    carrierUrl: row.carrier_url || "",
    trackingNumber: row.tracking_number || "",
    trackingUrl: trackingUrl(row.carrier, row.tracking_number, row.carrier_url),
    orderedDate: day(row.ordered_date),
    expectedArrival: day(row.expected_arrival),
    stage,
    late: isLate({ stage, expectedArrival: day(row.expected_arrival) }, todayISO()),
    notes: row.notes || "",
    receivedAt: row.received_at || undefined,
    items,
    events: (row.events || []).map((e: any) => ({ ...e, location: e.location || undefined, note: e.note || undefined })),
    isDemo: row.project_is_demo === true || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (!tech) {
    const itemsTotal = (row.items || []).reduce((s: number, i: any) => s + Number(i.quantity) * (Number(i.unitCost) || 0), 0);
    order.shippingCost = num(row.shipping_cost);
    order.otherCosts = num(row.other_costs);
    order.total = itemsTotal + (Number(row.shipping_cost) || 0) + (Number(row.other_costs) || 0);
  }
  return order;
}

// Bulk stock matches an order line by name ignoring case, spacing and punctuation (EEST-001), so
// "Cat6 Cable" and "CAT-6 cable" land on the same item instead of making a near-duplicate.
const NORMALISED = (expr: string) => `regexp_replace(lower(${expr}), '[^a-z0-9]+', '', 'g')`;
export async function matchBulkItem(db: { query: PoolClient["query"] }, description: string, isDemo: boolean): Promise<{ id: string; name: string } | null> {
  return (await db.query(
    `SELECT id, name FROM inventory_items WHERE kind = 'bulk' AND device_id IS NULL AND ${NORMALISED("name")} = ${NORMALISED("$1")} AND is_demo = $2 ORDER BY created_at LIMIT 1`,
    [description, isDemo]
  )).rows[0] ?? null;
}

// Where each not-yet-received line would go, shown to the admin before confirming Received.
export async function receivePreview(db: { query: PoolClient["query"] }, orderId: string) {
  const order = (await db.query(`SELECT COALESCE(p.is_demo, FALSE) AS is_demo FROM purchase_orders po LEFT JOIN projects p ON p.id = po.project_id WHERE po.id = $1`, [orderId])).rows[0];
  if (!order) return [];
  const items = (await db.query(
    `SELECT i.id, i.description, i.quantity, i.device_id, NULLIF(concat_ws(' ', d.manufacturer, d.model), '') AS device_name
     FROM purchase_order_items i LEFT JOIN devices d ON d.id = i.device_id WHERE i.order_id = $1 AND i.received_at IS NULL ORDER BY i.sort_order`, [orderId]
  )).rows;
  const out = [];
  for (const it of items) {
    out.push(it.device_id
      ? { itemId: it.id, description: it.description, quantity: Number(it.quantity), kind: "unit" as const, deviceName: it.device_name || undefined, match: null }
      : { itemId: it.id, description: it.description, quantity: Number(it.quantity), kind: "bulk" as const, match: await matchBulkItem(db, it.description, order.is_demo) });
  }
  return out;
}

// Puts an order's items into inventory inside the caller's transaction: reserved to its project, or
// as available stock for a stock order with no project. Items linked to a Device Library model
// become tracked units (one per unit); the rest are bulk stock, added to the matching bulk item (made
// if missing). opts.itemIds receives just those lines (a part delivery); opts.location is where it
// lands (Storage unit otherwise, EEST-057). Every inventory log row carries the order and line. A line
// already received is skipped, so receiving twice never adds stock twice. Returns how many lines went in.
export async function receiveOrder(client: PoolClient, orderId: string, actor: Actor, opts: { itemIds?: string[]; location?: ItemLocation | null } = {}): Promise<number> {
  const order = (await client.query(
    `SELECT po.*, COALESCE(p.is_demo, FALSE) AS is_demo FROM purchase_orders po LEFT JOIN projects p ON p.id = po.project_id WHERE po.id = $1 FOR UPDATE OF po`, [orderId]
  )).rows[0];
  if (!order) return 0;
  const items = (await client.query(
    `SELECT i.*, d.manufacturer, d.model, d.category AS device_category FROM purchase_order_items i LEFT JOIN devices d ON d.id = i.device_id
     WHERE i.order_id = $1 AND i.received_at IS NULL ${opts.itemIds ? "AND i.id::text = ANY($2::text[])" : ""} ORDER BY i.sort_order FOR UPDATE OF i`,
    opts.itemIds ? [orderId, opts.itemIds] : [orderId]
  )).rows;
  const location: ItemLocation = opts.location ?? { type: "storage" };
  const locationId = await defaultLocationId(client);
  const locationText = await labelOf(client, location);
  const forProject = !!order.project_id;
  const ref = order.po_number ? `PO ${order.po_number}` : `the ${order.supplier || "supplier"} order`;
  const note = `Received on ${ref}`;
  for (const it of items) {
    if (it.device_id) {
      const name = [it.manufacturer, it.model].filter(Boolean).join(" ") || it.description;
      const categoryId = (await client.query(
        `SELECT c.id FROM inventory_categories c WHERE lower(c.name) = lower($1) LIMIT 1`, [inventoryCategoryFor(it.device_category) || ""]
      )).rows[0]?.id ?? null;
      for (let n = 0; n < it.quantity; n++) {
        const created = await client.query(
          `INSERT INTO inventory_items (kind, status, name, quantity_on_hand, device_id, category_id, supplier, purchase_date, purchase_cost, location_id, project_id, is_demo)
           VALUES ('unit', $9, $1, 1, $2, $3, $4, CURRENT_DATE, $5, $6, $7, $8) RETURNING id`,
          [name, it.device_id, categoryId, order.supplier, it.unit_cost, locationId, order.project_id, order.is_demo, forProject ? "reserved" : "in_storage"]
        );
        await client.query(
          `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, project_id, location_id, status_after, quantity_after, notes, purchase_order_id, purchase_order_item_id, created_at)
           VALUES ($1, $2, $3, 'received', 1, $4, $5, $9, 1, $6, $7, $8, clock_timestamp())`,
          [created.rows[0].id, actor.name, actor.email, order.project_id, locationId, note, orderId, it.id, forProject ? "reserved" : "in_storage"]
        );
        await setItemLocation(client, created.rows[0].id, location);
        await client.query(`UPDATE inventory_transactions SET location_label = $2 WHERE item_id = $1`, [created.rows[0].id, locationText]);
      }
    } else {
      let bulkId: string = (await matchBulkItem(client, it.description, order.is_demo))?.id ?? "";
      if (!bulkId) {
        bulkId = (await client.query(
          `INSERT INTO inventory_items (kind, name, quantity_on_hand, supplier, purchase_date, purchase_cost, location_id, photos, is_demo)
           VALUES ('bulk', $1, 0, $2, CURRENT_DATE, $3, $4, '[]'::jsonb, $5) RETURNING id`,
          [it.description, order.supplier, it.unit_cost, locationId, order.is_demo]
        )).rows[0].id;
      }
      const logIds = [await applyAction(client, bulkId, { action: "received", quantity: it.quantity, location, notes: note }, actor)];
      if (forProject) logIds.push(await applyAction(client, bulkId, { action: "reserve", quantity: it.quantity, projectId: order.project_id, notes: note }, actor));
      await client.query(`UPDATE inventory_transactions SET purchase_order_id = $2, purchase_order_item_id = $3 WHERE id = ANY($1::uuid[])`, [logIds, orderId, it.id]);
    }
    await client.query(`UPDATE purchase_order_items SET received_at = NOW() WHERE id = $1`, [it.id]);
  }
  // The order counts as received once every line is in.
  const left = (await client.query(`SELECT 1 FROM purchase_order_items WHERE order_id = $1 AND received_at IS NULL LIMIT 1`, [orderId])).rows.length;
  if (!order.received_at && !left) await client.query(`UPDATE purchase_orders SET received_at = NOW() WHERE id = $1`, [orderId]);
  return items.length;
}

// Tells each late order's project assignee once, in-app only. Demo orders never notify. Moving the
// expected arrival clears the flag (routes/procurement.ts), so a new lateness is told again.
export async function notifyLateOrders(): Promise<number> {
  let told = 0;
  try {
    const late = await pool.query(
      `SELECT po.id, po.supplier, po.po_number, po.expected_arrival, po.stage, po.project_id, p.name AS project_name, p.assignee_name
       FROM purchase_orders po JOIN projects p ON p.id = po.project_id
       WHERE p.deleted_at IS NULL AND NOT p.is_demo AND po.late_notified_at IS NULL AND po.expected_arrival < CURRENT_DATE
         AND po.stage NOT IN ('received', 'on_site')`
    );
    for (const o of late.rows) {
      const what = o.po_number ? `PO ${o.po_number}` : `The ${o.supplier || "supplier"} order`;
      await notifyTeamMembers([o.assignee_name], {
        type: "procurement-late", title: "Order late",
        details: `${what} for ${o.project_name} was expected ${new Date(o.expected_arrival).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })} and is still at ${PO_STAGE_LABELS[o.stage as PoStage]}.`,
        projectId: o.project_id, link: orderLink(o.id),
      });
      await pool.query(`UPDATE purchase_orders SET late_notified_at = NOW() WHERE id = $1`, [o.id]);
      told++;
    }
  } catch (err) {
    console.error("[procurement] Late order check failed:", err);
  }
  return told;
}

// Hourly, and once shortly after start.
export function startLateOrderChecks(): void {
  setTimeout(() => { void notifyLateOrders(); }, 90_000);
  setInterval(() => { void notifyLateOrders(); }, 60 * 60 * 1000);
}
