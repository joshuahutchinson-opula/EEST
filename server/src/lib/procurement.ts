import type { PoolClient } from "pg";
import pool from "../db";
import { inventoryCategoryFor } from "./categories";
import { applyAction, defaultLocationId, type Actor } from "./inventory";
import { notifyTeamMembers } from "./notify";
import { PO_STAGE_LABELS, isLate, trackingUrl, type PoStage } from "./procurementMath";

// Procurement tracking (F27): purchase orders, their items and their stage timeline. See db.ts.

const day = (v: any) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const num = (v: any) => (v === null || v === undefined ? null : Number(v));
export const todayISO = () => new Date().toISOString().slice(0, 10);

export const ORDER_SELECT = `
  SELECT po.*, p.name AS project_name, p.client AS project_client, p.assignee_name AS project_assignee, p.pipeline_type AS project_pipeline, p.is_demo AS project_is_demo,
    COALESCE((SELECT json_agg(json_build_object('id', i.id, 'description', i.description, 'quantity', i.quantity, 'unitCost', i.unit_cost,
        'deviceId', i.device_id, 'deviceName', NULLIF(concat_ws(' ', d.manufacturer, d.model), ''), 'receivedAt', i.received_at) ORDER BY i.sort_order, i.description)
      FROM purchase_order_items i LEFT JOIN devices d ON d.id = i.device_id WHERE i.order_id = po.id), '[]') AS items,
    COALESCE((SELECT json_agg(json_build_object('id', e.id, 'stage', e.stage, 'occurredAt', e.occurred_at, 'location', e.location, 'note', e.note, 'loggedBy', e.logged_by)
        ORDER BY e.occurred_at, e.created_at)
      FROM purchase_order_events e WHERE e.order_id = po.id), '[]') AS events
  FROM purchase_orders po JOIN projects p ON p.id = po.project_id`;

// One order for the API. Tech gets no costs: no unit costs, shipping, other costs or totals (left
// out, not nulled).
export function mapOrder(row: any, tech: boolean) {
  const items = (row.items || []).map((i: any) => {
    const item: Record<string, unknown> = { id: i.id, description: i.description, quantity: Number(i.quantity), deviceId: i.deviceId || undefined, deviceName: i.deviceName || undefined, receivedAt: i.receivedAt || undefined };
    if (!tech) item.unitCost = num(i.unitCost);
    return item;
  });
  const stage = row.stage as PoStage;
  const order: Record<string, unknown> = {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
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

// Puts an order's items into inventory, reserved to its project, inside the caller's transaction.
// Items linked to a Device Library model become tracked units, created as reserved (one per unit);
// the rest are bulk stock: added to the bulk item of the same name (made if missing), then reserved.
// Every inventory log row carries the order and line. An item already received is skipped, so
// receiving twice never adds stock twice. Returns how many lines went in.
export async function receiveOrder(client: PoolClient, orderId: string, actor: Actor): Promise<number> {
  const order = (await client.query(
    `SELECT po.*, p.is_demo FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE po.id = $1 FOR UPDATE OF po`, [orderId]
  )).rows[0];
  if (!order) return 0;
  const items = (await client.query(
    `SELECT i.*, d.manufacturer, d.model, d.category AS device_category FROM purchase_order_items i LEFT JOIN devices d ON d.id = i.device_id
     WHERE i.order_id = $1 AND i.received_at IS NULL ORDER BY i.sort_order FOR UPDATE OF i`, [orderId]
  )).rows;
  const locationId = await defaultLocationId(client);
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
           VALUES ('unit', 'reserved', $1, 1, $2, $3, $4, CURRENT_DATE, $5, $6, $7, $8) RETURNING id`,
          [name, it.device_id, categoryId, order.supplier, it.unit_cost, locationId, order.project_id, order.is_demo]
        );
        await client.query(
          `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, project_id, location_id, status_after, quantity_after, notes, purchase_order_id, purchase_order_item_id, created_at)
           VALUES ($1, $2, $3, 'received', 1, $4, $5, 'reserved', 1, $6, $7, $8, clock_timestamp())`,
          [created.rows[0].id, actor.name, actor.email, order.project_id, locationId, note, orderId, it.id]
        );
      }
    } else {
      let bulkId = (await client.query(
        `SELECT id FROM inventory_items WHERE kind = 'bulk' AND device_id IS NULL AND lower(trim(name)) = lower(trim($1)) AND is_demo = $2 ORDER BY created_at LIMIT 1`,
        [it.description, order.is_demo]
      )).rows[0]?.id;
      if (!bulkId) {
        bulkId = (await client.query(
          `INSERT INTO inventory_items (kind, name, quantity_on_hand, supplier, purchase_date, purchase_cost, location_id, photos, is_demo)
           VALUES ('bulk', $1, 0, $2, CURRENT_DATE, $3, $4, '[]'::jsonb, $5) RETURNING id`,
          [it.description, order.supplier, it.unit_cost, locationId, order.is_demo]
        )).rows[0].id;
      }
      const logIds = [
        await applyAction(client, bulkId, { action: "received", quantity: it.quantity, locationId, notes: note }, actor),
        await applyAction(client, bulkId, { action: "reserve", quantity: it.quantity, projectId: order.project_id, notes: note }, actor),
      ];
      await client.query(`UPDATE inventory_transactions SET purchase_order_id = $2, purchase_order_item_id = $3 WHERE id = ANY($1::uuid[])`, [logIds, orderId, it.id]);
    }
    await client.query(`UPDATE purchase_order_items SET received_at = NOW() WHERE id = $1`, [it.id]);
  }
  if (!order.received_at) await client.query(`UPDATE purchase_orders SET received_at = NOW() WHERE id = $1`, [orderId]);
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
        projectId: o.project_id,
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
