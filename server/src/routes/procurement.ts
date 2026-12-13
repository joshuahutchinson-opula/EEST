import { Router, Request, Response } from "express";
import pool from "../db";
import { logProjectAudit } from "../lib/audit";
import { demoClause } from "../lib/demo";
import { InventoryError } from "../lib/inventory";
import { ORDER_SELECT, mapOrder, receiveOrder, receivePreview } from "../lib/procurement";
import { deleteStoredFile, storeUpload } from "../lib/storage";
import { signFileUrl } from "../lib/uploads";
import { documentUpload } from "./documents";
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

// Order routes: Tech only on Projects-pipeline projects (and stock orders, which have no project).
async function orderAccess(req: Request, res: Response): Promise<any | null> {
  const row = await loadOrder(req.params.id);
  if (!row) { res.status(404).json({ error: "Order not found" }); return null; }
  if (isTech(req) && row.project_id && !(await techMayAccessProject(row.project_id))) { res.status(403).json({ error: "Forbidden for this role" }); return null; }
  return row;
}

// Project audit for an order; stock orders (no project) have no project trail.
async function auditOrder(req: Request, projectId: string | null, event: string, details: string, db?: any) {
  if (projectId) await logProjectAudit(req, projectId, event, details, db);
}

// GET /api/procurement?projectId=&stage=&late=1 — every order across projects and stock orders
// (the Procurement page, EEST-001), newest first.
router.get("/", async (req: Request, res: Response) => {
  try {
    const where: string[] = ["(po.project_id IS NULL OR p.deleted_at IS NULL)"];
    const params: unknown[] = [];
    if (isTech(req)) where.push(`(po.project_id IS NULL OR p.pipeline_type = 'project')`);
    if (typeof req.query.projectId === "string" && req.query.projectId) { params.push(req.query.projectId); where.push(`po.project_id::text = $${params.length}`); }
    if (isPoStage(req.query.stage)) { params.push(req.query.stage); where.push(`po.stage = $${params.length}`); }
    if (req.query.late === "1") where.push(`po.expected_arrival < CURRENT_DATE AND po.stage NOT IN ('received', 'on_site')`);
    const rows = (await pool.query(`${ORDER_SELECT} WHERE ${where.join(" AND ")}${demoClause(req, "COALESCE(p.is_demo, FALSE)")} ORDER BY po.created_at DESC`, params)).rows;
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

// Creates an order at Ordered (admin): on a project, or a stock order with no project (EEST-001).
async function createOrder(req: Request, res: Response, projectId: string | null) {
  const client = await pool.connect();
  try {
    const f = parseOrderFields(req.body || {});
    const items = parseItems(req.body?.items);
    let pid: string | null = null;
    if (projectId) {
      const project = (await client.query(`SELECT id FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [projectId])).rows[0];
      if (!project) return res.status(404).json({ error: "Project not found" });
      pid = project.id;
    }
    await client.query("BEGIN");
    const cols = Object.keys(f);
    const created = await client.query(
      `INSERT INTO purchase_orders (project_id, created_by${cols.map((c) => `, ${c}`).join("")}) VALUES ($1, $2${cols.map((_, i) => `, $${i + 3}`).join("")}) RETURNING id, ordered_date`,
      [pid, sessionUserName(req), ...cols.map((c) => f[c])]
    );
    const id = created.rows[0].id;
    for (const [n, it] of items.entries()) {
      await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`, [id, it.description, it.quantity, it.unitCost, it.deviceId, n]);
    }
    await client.query(
      `INSERT INTO purchase_order_events (order_id, stage, occurred_at, logged_by, logged_by_email) VALUES ($1, 'ordered', COALESCE($2::date::timestamptz, NOW()), $3, $4)`,
      [id, f.ordered_date ?? null, actor(req).name, actor(req).email]
    );
    await auditOrder(req, pid, "Order Added", `${f.po_number ? `PO ${f.po_number}` : "Order"} from ${f.supplier || "a supplier"}, ${items.length} item${items.length === 1 ? "" : "s"}`, client);
    await client.query("COMMIT");
    res.status(201).json(mapOrder(await loadOrder(id), false));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to add the order", "POST /procurement");
  } finally {
    client.release();
  }
}

// POST /api/procurement/project/:projectId — a new order on a project (admin).
router.post("/project/:projectId", requireAdmin, (req: Request, res: Response) => createOrder(req, res, req.params.projectId));

// POST /api/procurement { projectId?, ... } — the Procurement page's New order: project optional (admin).
router.post("/", requireAdmin, (req: Request, res: Response) => createOrder(req, res, typeof req.body?.projectId === "string" && req.body.projectId ? req.body.projectId : null));

// GET /api/procurement/:id — one order (the Procurement page's order panel, /procurement/<id>).
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    res.json(mapOrder(row, isTech(req)));
  } catch (err) {
    sendError(res, err, "Failed to load the order", "GET /procurement/:id");
  }
});

// GET /api/procurement/:id/receive-preview — where each line not yet received would go: tracked
// units, or the existing bulk item it adds to (null = a new item). Shown before confirming Received.
router.get("/:id/receive-preview", async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    res.json(await receivePreview(pool, row.id));
  } catch (err) {
    sendError(res, err, "Failed to check the items", "GET /procurement/:id/receive-preview");
  }
});

// POST /api/procurement/:id/items/:itemId/receive { locationId? } — a part delivery: this line goes
// into inventory now (same rules as Received, once only).
router.post("/:id/items/:itemId/receive", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const item = (row.items || []).find((i: any) => i.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: "Item not found on this order" });
    if (item.receivedAt) return res.status(409).json({ error: "That item is already in inventory" });
    await client.query("BEGIN");
    const n = await receiveOrder(client, row.id, actor(req), { itemIds: [item.id], locationId: text(req.body?.locationId, 64) });
    await client.query(
      `INSERT INTO purchase_order_events (order_id, stage, occurred_at, note, logged_by, logged_by_email) VALUES ($1, $2, NOW(), $3, $4, $5)`,
      [row.id, row.stage, `Received ${item.quantity} × ${item.description} into inventory`, actor(req).name, actor(req).email]
    );
    await auditOrder(req, row.project_id, "Order Item Received", `${row.po_number ? `PO ${row.po_number}` : `${row.supplier || "Supplier"} order`}: ${item.quantity} × ${item.description} into inventory`, client);
    await client.query(`UPDATE purchase_orders SET updated_at = NOW() WHERE id = $1`, [row.id]);
    await client.query("COMMIT");
    if (!n) return res.status(409).json({ error: "That item is already in inventory" });
    res.json(mapOrder(await loadOrder(row.id), isTech(req)));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to receive the item", "POST /procurement/:id/items/:itemId/receive");
  } finally {
    client.release();
  }
});

// GET /api/procurement/:id/inventory — the inventory items this order created or added to.
router.get("/:id/inventory", async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const items = (await pool.query(
      `SELECT ii.id, ii.name, ii.kind, ii.serial_number, SUM(it.quantity)::int AS quantity
       FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id
       WHERE it.purchase_order_id = $1 AND it.action = 'received' GROUP BY ii.id ORDER BY ii.name, ii.serial_number`, [row.id]
    )).rows;
    res.json(items.map((i) => ({ id: i.id, name: i.name, kind: i.kind, serialNumber: i.serial_number || undefined, quantity: Number(i.quantity) || 0 })));
  } catch (err) {
    sendError(res, err, "Failed to load the inventory items", "GET /procurement/:id/inventory");
  }
});

// Order documents (EEST-001): the PO, invoice and shipping papers, stored in the project's
// Procurement folder (or the company Procurement folder for a stock order). Admin only: invoices
// and POs carry prices, which techs never see.
const mapDoc = (d: any) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url), fileType: d.file_type, fileSize: d.file_size, uploadedBy: d.uploaded_by, createdAt: d.created_at });
router.get("/:id/documents", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    res.json((await pool.query(`SELECT * FROM documents WHERE purchase_order_id = $1 ORDER BY created_at DESC`, [row.id])).rows.map(mapDoc));
  } catch (err) {
    sendError(res, err, "Failed to load the documents", "GET /procurement/:id/documents");
  }
});
router.post("/:id/documents", requireAdmin, documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    await storeUpload(fileUrl, { projectId: row.project_id, folder: "Procurement", companyFolder: "Procurement" }, req.file.originalname);
    const doc = (await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, purchase_order_id) VALUES ($1, $2, $3, $4, $5, $6, 'order', $7) RETURNING *`,
      [row.project_id, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, sessionUserName(req), row.id]
    )).rows[0];
    await auditOrder(req, row.project_id, "Order Document", `${req.file.originalname} added to ${row.po_number ? `PO ${row.po_number}` : `the ${row.supplier || "supplier"} order`}`);
    res.status(201).json(mapDoc(doc));
  } catch (err) {
    sendError(res, err, "Failed to upload the document", "POST /procurement/:id/documents");
  }
});
router.delete("/:id/documents/:docId", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const doc = (await pool.query(`DELETE FROM documents WHERE id::text = $1 AND purchase_order_id = $2 RETURNING file_url`, [req.params.docId, row.id])).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    await deleteStoredFile(doc.file_url).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, "Failed to delete the document", "DELETE /procurement/:id/documents/:docId");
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
    await auditOrder(req, row.project_id, "Order Deleted", `${row.po_number ? `PO ${row.po_number}` : "Order"} from ${row.supplier || "a supplier"}`);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, "Failed to delete the order", "DELETE /procurement/:id");
  }
});

// POST /api/procurement/:id/stage { stage, occurredAt?, location?, note?, locationId? } — log a stage:
// a timeline event, and the order moves to it. Forward (skipping is fine) for anyone; back only for an
// admin. Reaching Received (or On site) puts what's left into inventory (reserved to the project, or
// as stock), once, at locationId ("Receive into") or the default location.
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
    if (isReceivedStage(stage)) received = await receiveOrder(client, row.id, actor(req), { locationId: text(req.body?.locationId, 64) });
    await auditOrder(req, row.project_id, "Order Stage", `${row.po_number ? `PO ${row.po_number}` : `${row.supplier || "Supplier"} order`}: ${PO_STAGE_LABELS[from]} → ${PO_STAGE_LABELS[stage]}${received ? ` (${received} line${received === 1 ? "" : "s"} into inventory)` : ""}`, client);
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
