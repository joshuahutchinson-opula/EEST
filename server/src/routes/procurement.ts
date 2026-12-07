import { Router, Request, Response } from "express";
import pool from "../db";
import { logProjectAudit } from "../lib/audit";
import { demoClause } from "../lib/demo";
import { InventoryError } from "../lib/inventory";
import { ORDER_SELECT, mapOrder, receiveOrder } from "../lib/procurement";
import { CARRIERS, PO_STAGE_LABELS, isPoStage, isReceivedStage, stageIndex, type PoStage } from "../lib/procurementMath";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName, techMayAccessProject } from "../lib/roles";

// Procurement tracking (F27). Admins do everything. Tech sees orders, items, stages and dates on
// Projects-pipeline projects, with no costs (lib/procurement.ts mapOrder), and may log stages forward
// and mark Received; only an admin may move an order back a stage, to correct a mistake.

const router = Router();
const actor = (req: Request) => ({ name: sessionUserName(req), email: (req as any).user?.email || null });

const text = (v: unknown, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
function money(v: unknown, label: string): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new InventoryError(`${label} must be a positive number`);
  return n;
}

interface ItemInput { description: string; quantity: number; unitCost: number | null; deviceId: string | null }
function parseItems(v: unknown): ItemInput[] {
  if (!Array.isArray(v)) throw new InventoryError("Add at least one item");
  const items = v.map((i: any) => {
    const description = text(i?.description);
    const quantity = Number(i?.quantity ?? 1);
    if (!description) throw new InventoryError("Each item needs a description");
    if (!Number.isInteger(quantity) || quantity < 1) throw new InventoryError("Quantities must be whole numbers of 1 or more");
    return { description, quantity, unitCost: money(i?.unitCost, "Unit cost"), deviceId: text(i?.deviceId, 64) };
  });
  if (!items.length) throw new InventoryError("Add at least one item");
  return items;
}

// The order fields an admin may set (create and edit).
function parseOrderFields(b: any) {
  const carrier = b.carrier === undefined ? undefined : text(b.carrier, 20);
  if (carrier && !(CARRIERS as readonly string[]).includes(carrier)) throw new InventoryError("Pick a carrier from the list");
  const carrierUrl = b.carrierUrl === undefined ? undefined : text(b.carrierUrl, 1000);
  if (carrierUrl && !/^https?:\/\//i.test(carrierUrl)) throw new InventoryError("The carrier link must start with http:// or https://");
  const f: Record<string, unknown> = {};
  if (b.supplier !== undefined) f.supplier = text(b.supplier);
  if (b.poNumber !== undefined) f.po_number = text(b.poNumber, 100);
  if (carrier !== undefined) f.carrier = carrier;
  if (carrierUrl !== undefined) f.carrier_url = carrierUrl;
  if (b.trackingNumber !== undefined) f.tracking_number = text(b.trackingNumber, 100);
  if (b.orderedDate !== undefined) f.ordered_date = date(b.orderedDate);
  if (b.expectedArrival !== undefined) f.expected_arrival = date(b.expectedArrival);
  if (b.notes !== undefined) f.notes = text(b.notes, 4000);
  if (b.shippingCost !== undefined) f.shipping_cost = money(b.shippingCost, "Shipping cost");
  if (b.otherCosts !== undefined) f.other_costs = money(b.otherCosts, "Other costs");
  return f;
}

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof InventoryError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "22P02" || code === "23503") return res.status(400).json({ error: "Unknown project, order or device" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

async function loadOrder(id: string) {
  return (await pool.query(`${ORDER_SELECT} WHERE po.id::text = $1`, [id])).rows[0];
}

// Order routes: Tech only on Projects-pipeline projects.
async function orderAccess(req: Request, res: Response): Promise<any | null> {
  const row = await loadOrder(req.params.id);
  if (!row) { res.status(404).json({ error: "Order not found" }); return null; }
  if (isTech(req) && !(await techMayAccessProject(row.project_id))) { res.status(403).json({ error: "Forbidden for this role" }); return null; }
  return row;
}

// GET /api/procurement?projectId=&stage=&late=1 — every order across projects (Inventory's
// Procurement view), newest first.
router.get("/", async (req: Request, res: Response) => {
  try {
    const where: string[] = ["p.deleted_at IS NULL"];
    const params: unknown[] = [];
    if (isTech(req)) where.push(`p.pipeline_type = 'project'`);
    if (typeof req.query.projectId === "string" && req.query.projectId) { params.push(req.query.projectId); where.push(`po.project_id::text = $${params.length}`); }
    if (isPoStage(req.query.stage)) { params.push(req.query.stage); where.push(`po.stage = $${params.length}`); }
    if (req.query.late === "1") where.push(`po.expected_arrival < CURRENT_DATE AND po.stage NOT IN ('received', 'on_site')`);
    const rows = (await pool.query(`${ORDER_SELECT} WHERE ${where.join(" AND ")}${demoClause(req, "p.is_demo")} ORDER BY po.created_at DESC`, params)).rows;
    res.json(rows.map((r) => mapOrder(r, isTech(req))));
  } catch (err) {
    sendError(res, err, "Failed to load orders", "GET /procurement");
  }
});

// GET /api/procurement/project/:projectId — one project's orders.
router.get("/project/:projectId", requireProjectAccess(), async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(`${ORDER_SELECT} WHERE po.project_id::text = $1 ORDER BY po.created_at DESC`, [req.params.projectId])).rows;
    res.json(rows.map((r) => mapOrder(r, isTech(req))));
  } catch (err) {
    sendError(res, err, "Failed to load orders", "GET /procurement/project/:projectId");
  }
});

// POST /api/procurement/project/:projectId — a new order at Ordered (admin).
router.post("/project/:projectId", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const f = parseOrderFields(req.body || {});
    const items = parseItems(req.body?.items);
    const project = (await client.query(`SELECT id FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [req.params.projectId])).rows[0];
    if (!project) return res.status(404).json({ error: "Project not found" });
    await client.query("BEGIN");
    const cols = Object.keys(f);
    const created = await client.query(
      `INSERT INTO purchase_orders (project_id, created_by${cols.map((c) => `, ${c}`).join("")}) VALUES ($1, $2${cols.map((_, i) => `, $${i + 3}`).join("")}) RETURNING id, ordered_date`,
      [project.id, sessionUserName(req), ...cols.map((c) => f[c])]
    );
    const id = created.rows[0].id;
    for (const [n, it] of items.entries()) {
      await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`, [id, it.description, it.quantity, it.unitCost, it.deviceId, n]);
    }
    await client.query(
      `INSERT INTO purchase_order_events (order_id, stage, occurred_at, logged_by, logged_by_email) VALUES ($1, 'ordered', COALESCE($2::date::timestamptz, NOW()), $3, $4)`,
      [id, f.ordered_date ?? null, actor(req).name, actor(req).email]
    );
    await logProjectAudit(req, project.id, "Order Added", `${f.po_number ? `PO ${f.po_number}` : "Order"} from ${f.supplier || "a supplier"}, ${items.length} item${items.length === 1 ? "" : "s"}`, client);
    await client.query("COMMIT");
    res.status(201).json(mapOrder(await loadOrder(id), false));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to add the order", "POST /procurement/project/:projectId");
  } finally {
    client.release();
  }
});

// PATCH /api/procurement/:id — edit an order (admin). `items` replaces the list, only while nothing
// on the order has gone into inventory.
router.patch("/:id", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const f = parseOrderFields(req.body || {});
    const items = req.body?.items === undefined ? null : parseItems(req.body.items);
    await client.query("BEGIN");
    // A new expected arrival may make it late again: tell the assignee again then.
    if ("expected_arrival" in f && f.expected_arrival !== (row.expected_arrival ? new Date(row.expected_arrival).toISOString().slice(0, 10) : null)) f.late_notified_at = null;
    const cols = Object.keys(f);
    if (cols.length) {
      await client.query(`UPDATE purchase_orders SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`, [row.id, ...cols.map((c) => f[c])]);
    }
    if (items) {
      const received = (await client.query(`SELECT 1 FROM purchase_order_items WHERE order_id = $1 AND received_at IS NOT NULL LIMIT 1`, [row.id])).rows.length > 0;
      if (received) throw new InventoryError("These items are already in inventory, so the item list can't change", 409);
      await client.query(`DELETE FROM purchase_order_items WHERE order_id = $1`, [row.id]);
      for (const [n, it] of items.entries()) {
        await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`, [row.id, it.description, it.quantity, it.unitCost, it.deviceId, n]);
      }
      await client.query(`UPDATE purchase_orders SET updated_at = NOW() WHERE id = $1`, [row.id]);
    }
    await client.query("COMMIT");
    res.json(mapOrder(await loadOrder(row.id), false));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to save the order", "PATCH /procurement/:id");
  } finally {
    client.release();
  }
});

// DELETE /api/procurement/:id (admin). Stock already received stays in inventory.
router.delete("/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    await pool.query(`DELETE FROM purchase_orders WHERE id = $1`, [row.id]);
    await logProjectAudit(req, row.project_id, "Order Deleted", `${row.po_number ? `PO ${row.po_number}` : "Order"} from ${row.supplier || "a supplier"}`);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, "Failed to delete the order", "DELETE /procurement/:id");
  }
});

// POST /api/procurement/:id/stage { stage, occurredAt?, location?, note? } — log a stage: a timeline
// event, and the order moves to it. Forward (skipping is fine) for anyone; back only for an admin.
// Reaching Received (or On site) puts the items into inventory reserved to the project, once.
router.post("/:id/stage", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const stage = req.body?.stage;
    if (!isPoStage(stage)) return res.status(400).json({ error: "Unknown stage" });
    const from = row.stage as PoStage;
    if (stageIndex(stage) < stageIndex(from) && isTech(req)) return res.status(403).json({ error: "Only an admin can move an order back a stage" });
    const occurredAt = typeof req.body?.occurredAt === "string" && !Number.isNaN(Date.parse(req.body.occurredAt)) ? new Date(req.body.occurredAt) : new Date();
    const note = text(req.body?.note, 2000);
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO purchase_order_events (order_id, stage, occurred_at, location, note, logged_by, logged_by_email) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [row.id, stage, occurredAt, text(req.body?.location, 200), stageIndex(stage) < stageIndex(from) ? `Corrected from ${PO_STAGE_LABELS[from]}${note ? `: ${note}` : ""}` : note, actor(req).name, actor(req).email]
    );
    await client.query(`UPDATE purchase_orders SET stage = $2, updated_at = NOW() WHERE id = $1`, [row.id, stage]);
    let received = 0;
    if (isReceivedStage(stage)) received = await receiveOrder(client, row.id, actor(req));
    await logProjectAudit(req, row.project_id, "Order Stage", `${row.po_number ? `PO ${row.po_number}` : `${row.supplier || "Supplier"} order`}: ${PO_STAGE_LABELS[from]} → ${PO_STAGE_LABELS[stage]}${received ? ` (${received} line${received === 1 ? "" : "s"} into inventory)` : ""}`, client);
    await client.query("COMMIT");
    res.json(mapOrder(await loadOrder(row.id), isTech(req)));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to log the stage", "POST /procurement/:id/stage");
  } finally {
    client.release();
  }
});

export default router;
