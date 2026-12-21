import { Router, Request, Response } from "express";
import pool from "../db";
import { logProjectAudit } from "../lib/audit";
import { demoClause } from "../lib/demo";
import { InventoryError } from "../lib/inventory";
import { LocationError, parseLocation } from "../lib/inventoryLocation";
import { ORDER_SELECT, mapOrder, receiveOrder, receivePreview } from "../lib/procurement";
import { deleteStoredFile, storeUpload } from "../lib/storage";
import { signFileUrl } from "../lib/uploads";
import { documentUpload } from "./documents";
import fs from "fs";
import path from "path";
import { DOCUMENTS_DIR } from "../lib/uploads";
import { readStoredFile } from "../lib/storage";
import { ORDER_DOC_LABELS, ORDER_DOC_TYPES, OrderFileError, aiReadingSetUp, cleanColumnMap, findDuplicate, headerSignature, isOrderDocType, isTabular, matchLibrary, readOrderFile, rememberColumns, suggestDocType, tableSample, type OrderDocType, type ReadLine } from "../lib/orderFiles";
import { CARRIERS, PO_STAGE_LABELS, isPoStage, isReceivedStage, stageIndex, type PoStage } from "../lib/procurementMath";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName, techMayAccessProject } from "../lib/roles";

// Procurement tracking (F27). Admins do everything. Tech sees orders, items, stages and dates on
// Projects-pipeline projects and stock orders, with no costs (lib/procurement.ts mapOrder) and no files, and may log stages forward
// and mark Received; only an admin may move an order back a stage, to correct a mistake.

const router = Router();

// Where received stock goes (EEST-057): { type, technician?, clientId?, siteId?, note? } or none (Storage unit).
async function receiveInto(client: import("pg").PoolClient, body: any) {
  try {
    return await parseLocation(client, body?.location);
  } catch (err) {
    throw err instanceof LocationError ? new InventoryError(err.message) : err;
  }
}
const actor = (req: Request) => ({ name: sessionUserName(req), email: (req as any).user?.email || null });

const text = (v: unknown, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
function money(v: unknown, label: string): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new InventoryError(`${label} must be a positive number`);
  return n;
}

interface ItemInput { description: string; quantity: number; unitCost: number | null; deviceId: string | null; partNumber?: string | null; projectAssetId?: string | null }
function parseItems(v: unknown): ItemInput[] {
  if (!Array.isArray(v)) throw new InventoryError("Add at least one item");
  const items = v.map((i: any) => {
    const description = text(i?.description);
    const quantity = Number(i?.quantity ?? 1);
    if (!description) throw new InventoryError("Each item needs a description");
    if (!Number.isInteger(quantity) || quantity < 1) throw new InventoryError("Quantities must be whole numbers of 1 or more");
    return { description, quantity, unitCost: money(i?.unitCost, "Unit cost"), deviceId: text(i?.deviceId, 64), ...(i?.partNumber !== undefined ? { partNumber: text(i.partNumber, 120) } : {}), projectAssetId: text(i?.projectAssetId, 64) };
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
  if (err instanceof OrderFileError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "22P02" || code === "23503") return res.status(400).json({ error: "Unknown project, order or device" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

async function loadOrder(id: string) {
  return (await pool.query(`${ORDER_SELECT} WHERE po.id::text = $1`, [id])).rows[0];
}

// Order routes: Tech on stock orders (no project) and Projects-pipeline projects' orders, the ones
// the Procurement page lists for them (EEST-070), never with costs or files.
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
// (the Procurement page, EEST-001), newest first. EEST-070: Tech too, with Projects-pipeline and stock
// orders only and no costs (mapOrder).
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

// An order line's project asset (EEST-040): kept only when it's an asset of the order's project.
async function assetOf(client: any, projectId: string | null, assetId?: string | null): Promise<string | null> {
  if (!projectId || !assetId) return null;
  return (await client.query(`SELECT id FROM project_assets WHERE id::text = $1 AND project_id = $2`, [assetId, projectId])).rows[0]?.id ?? null;
}

// Inserts a new order at Ordered with its items and first timeline event (inside the caller's transaction).
async function insertOrder(client: any, req: Request, pid: string | null, f: Record<string, unknown>, items: ItemInput[]): Promise<string> {
    const cols = Object.keys(f);
    const created = await client.query(
      `INSERT INTO purchase_orders (project_id, created_by${cols.map((c) => `, ${c}`).join("")}) VALUES ($1, $2${cols.map((_, i) => `, $${i + 3}`).join("")}) RETURNING id, ordered_date`,
      [pid, sessionUserName(req), ...cols.map((c) => f[c])]
    );
    const id = created.rows[0].id;
    for (const [n, it] of items.entries()) {
      await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order, part_number, project_asset_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, it.description, it.quantity, it.unitCost, it.deviceId, n, it.partNumber ?? null, await assetOf(client, pid, it.projectAssetId)]);
    }
    await client.query(
      `INSERT INTO purchase_order_events (order_id, stage, occurred_at, logged_by, logged_by_email) VALUES ($1, 'ordered', COALESCE($2::date::timestamptz, NOW()), $3, $4)`,
      [id, f.ordered_date ?? null, actor(req).name, actor(req).email]
    );
    return id;
}

// The project an order goes on (null: a stock order), or undefined when the project doesn't exist.
async function orderProject(db: any, projectId: string | null): Promise<string | null | undefined> {
  if (!projectId) return null;
  const project = (await db.query(`SELECT id FROM projects WHERE id::text = $1 AND deleted_at IS NULL`, [projectId])).rows[0];
  return project ? project.id : undefined;
}

// Creates an order at Ordered (admin): on a project, or a stock order with no project (EEST-001).
async function createOrder(req: Request, res: Response, projectId: string | null) {
  const client = await pool.connect();
  try {
    const f = parseOrderFields(req.body || {});
    const items = parseItems(req.body?.items);
    const pid = await orderProject(client, projectId);
    if (pid === undefined) return res.status(404).json({ error: "Project not found" });
    // EEST-020: "Create order" from an approved change order on the same project links the two.
    const coId = typeof req.body?.changeOrderId === "string" && req.body.changeOrderId ? req.body.changeOrderId : null;
    const co = coId && pid ? (await client.query(`SELECT id, title FROM change_orders WHERE id::text = $1 AND project_id = $2`, [coId, pid])).rows[0] : null;
    if (coId && !co) return res.status(400).json({ error: "That change order isn't on this project" });
    await client.query("BEGIN");
    const id = await insertOrder(client, req, pid, f, items);
    if (co) await client.query(`UPDATE purchase_orders SET change_order_id = $2 WHERE id = $1`, [id, co.id]);
    await auditOrder(req, pid, "Order Added", `${f.po_number ? `PO ${f.po_number}` : "Order"} from ${f.supplier || "a supplier"}, ${items.length} item${items.length === 1 ? "" : "s"}${co ? `, for change order "${co.title}"` : ""}`, client);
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

// POST /api/procurement/:id/items/:itemId/receive { receiveInto? } — a part delivery: this line goes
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
    const n = await receiveOrder(client, row.id, actor(req), { itemIds: [item.id], location: await receiveInto(client, { location: req.body?.receiveInto }) });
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
// EEST-017: each file has a type (QuickBooks PO, supplier quote, … , Other) and can be read to update the order.
const mapDoc = (d: any) => ({ id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), fileType: d.file_type, fileSize: d.file_size, uploadedBy: d.uploaded_by, createdAt: d.created_at, docType: isOrderDocType(d.doc_type) ? d.doc_type : "other" });
const DOC_TYPE_ORDER = `array_position(ARRAY[${ORDER_DOC_TYPES.map((t) => `'${t}'`).join(", ")}]::text[], COALESCE(doc_type, 'other'))`;
router.get("/:id/documents", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    res.json((await pool.query(`SELECT * FROM documents WHERE purchase_order_id = $1 ORDER BY ${DOC_TYPE_ORDER}, created_at DESC`, [row.id])).rows.map(mapDoc));
  } catch (err) {
    sendError(res, err, "Failed to load the documents", "GET /procurement/:id/documents");
  }
});
const orderName = (row: any) => (row.po_number ? `PO ${row.po_number}` : `the ${row.supplier || "supplier"} order`);
// Stores an uploaded (or staged) file and lists it on an order. Stock orders' files go to "Stock orders".
async function attachFile(req: Request, row: any, file: { filename: string; originalname: string; mimetype: string; size: number }, docType: OrderDocType, db: any = pool) {
  const fileUrl = `/uploads/documents/${file.filename}`;
  await storeUpload(fileUrl, { projectId: row.project_id, folder: "Procurement", companyFolder: "Stock orders" }, file.originalname);
  return (await db.query(
    `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, purchase_order_id, doc_type) VALUES ($1, $2, $3, $4, $5, $6, 'order', $7, $8) RETURNING *`,
    [row.project_id, file.originalname, fileUrl, file.mimetype, file.size, sessionUserName(req), row.id, docType]
  )).rows[0];
}
// The type picked for a file, or one suggested from its name and (CSV/Excel) contents.
async function docTypeFor(file: Express.Multer.File, picked: unknown): Promise<OrderDocType> {
  if (isOrderDocType(picked)) return picked;
  let sample = "";
  if (isTabular(file.originalname, file.mimetype)) { try { sample = await tableSample(fs.readFileSync(file.path), file.originalname, file.mimetype); } catch { /* name only */ } }
  return suggestDocType(file.originalname, sample);
}
// POST /api/procurement/:id/documents (multipart: one or more files; types = JSON array of types in
// the same order, or omitted to have them suggested) → the attached documents.
router.post("/:id/documents", requireAdmin, documentUpload.array("files", 20), async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) return res.status(400).json({ error: "No file provided" });
    let types: unknown[] = [];
    try { types = JSON.parse(String(req.body?.types ?? "[]")); } catch { types = []; }
    const out = [];
    for (const [i, file] of files.entries()) {
      const doc = await attachFile(req, row, file, await docTypeFor(file, Array.isArray(types) ? types[i] : undefined));
      await auditOrder(req, row.project_id, "Order Document", `${file.originalname} (${ORDER_DOC_LABELS[doc.doc_type as OrderDocType]}) added to ${orderName(row)}`);
      out.push(mapDoc(doc));
    }
    res.status(201).json(out);
  } catch (err) {
    sendError(res, err, "Failed to upload the document", "POST /procurement/:id/documents");
  }
});
// PATCH /api/procurement/:id/documents/:docId { docType } — change what a file is.
router.patch("/:id/documents/:docId", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    if (!isOrderDocType(req.body?.docType)) return res.status(400).json({ error: "Pick a file type from the list" });
    const doc = (await pool.query(`UPDATE documents SET doc_type = $3 WHERE id::text = $1 AND purchase_order_id = $2 RETURNING *`, [req.params.docId, row.id, req.body.docType])).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    res.json(mapDoc(doc));
  } catch (err) {
    sendError(res, err, "Failed to save the file type", "PATCH /procurement/:id/documents/:docId");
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
      const oldParts = new Map<string, string>((await client.query(`SELECT description, part_number FROM purchase_order_items WHERE order_id = $1 AND part_number IS NOT NULL`, [row.id])).rows.map((r: any) => [r.description.toLowerCase(), r.part_number]));
      await client.query(`DELETE FROM purchase_order_items WHERE order_id = $1`, [row.id]);
      for (const [n, it] of items.entries()) {
        await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order, part_number, project_asset_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [row.id, it.description, it.quantity, it.unitCost, it.deviceId, n, it.partNumber !== undefined ? it.partNumber : oldParts.get(it.description.toLowerCase()) ?? null, await assetOf(client, row.project_id, it.projectAssetId)]);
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

// POST /api/procurement/:id/stage { stage, occurredAt?, location?, note?, receiveInto? } — log a stage:
// a timeline event, and the order moves to it. Forward (skipping is fine) for anyone; back only for an
// admin. Reaching Received (or On site) puts what's left into inventory (reserved to the project, or
// as stock), once, at receiveInto ("Receive into", EEST-057) or Storage unit.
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
    if (isReceivedStage(stage)) received = await receiveOrder(client, row.id, actor(req), { location: await receiveInto(client, { location: req.body?.receiveInto }) });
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

// ---- EEST-017: create and update orders from files (admin only: these carry prices) ----

// A file uploaded for "New order from file", kept on the volume until the order is created (or
// it's attached to an existing order instead). The token is its stored name.
const STAGED_NAME = /^\d+-\d+(\.[A-Za-z0-9]{1,10})?$/;
async function stagedFile(token: unknown): Promise<{ filename: string; path: string; size: number }> {
  const name = typeof token === "string" ? token : "";
  if (!STAGED_NAME.test(name)) throw new OrderFileError("The uploaded file was not found. Upload it again.", 404);
  const p = path.join(DOCUMENTS_DIR, name);
  const used = (await pool.query(`SELECT 1 FROM documents WHERE file_url = $1`, [`/uploads/documents/${name}`])).rows.length;
  if (used || !fs.existsSync(p)) throw new OrderFileError("The uploaded file was not found. Upload it again.", 404);
  return { filename: name, path: p, size: fs.statSync(p).size };
}
const MIME_BY_EXT: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".csv": "text/csv", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
const mimeOf = (name: string, given?: string) => (given && given !== "application/octet-stream" ? given : MIME_BY_EXT[path.extname(name).toLowerCase()] || "application/octet-stream");

// The library match for each line, in the same order.
async function withMatches(lines: ReadLine[]) {
  const m = await matchLibrary(lines);
  return lines.map((l, i) => ({ ...l, deviceId: m[i]?.deviceId ?? null, deviceName: m[i]?.label ?? null }));
}

// POST /api/procurement/read-file (multipart file, docType?, columns? — or fileToken + filename to read
// a staged file again with other columns) → a preview: nothing is saved but the staged file.
router.post("/read-file", requireAdmin, documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    let staged: { filename: string; path: string; size: number }, originalname: string, mimetype: string;
    if (req.file) { staged = { filename: req.file.filename, path: req.file.path, size: req.file.size }; originalname = req.file.originalname; mimetype = mimeOf(req.file.originalname, req.file.mimetype); }
    else { staged = await stagedFile(req.body?.fileToken); originalname = text(req.body?.filename, 255) || staged.filename; mimetype = mimeOf(originalname); }
    const buf = fs.readFileSync(staged.path);
    const docType: OrderDocType = isOrderDocType(req.body?.docType) ? req.body.docType : suggestDocType(originalname, await tableSample(buf, originalname, mimetype));
    let columns: unknown;
    try { columns = req.body?.columns ? JSON.parse(String(req.body.columns)) : undefined; } catch { columns = undefined; }
    const { read, table, unreadable } = await readOrderFile(buf, originalname, mimetype, docType, columns);
    res.json({
      fileToken: staged.filename, filename: originalname, fileSize: staged.size, docType, read: { ...read, lines: await withMatches(read.lines) },
      table, unreadable, aiReady: aiReadingSetUp(), duplicate: await findDuplicate(read.supplier, read.poNumber),
    });
  } catch (err) {
    sendError(res, err, "Failed to read the file", "POST /procurement/read-file");
  }
});

// POST /api/procurement/from-file { fileToken, filename, docType, columns?, projectId?, ...order fields, items }
// creates the order with the file attached; or { fileToken, filename, docType, attachTo } attaches the
// file to an existing order (the "update that order instead" path; the order is then updated from it).
router.post("/from-file", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const b = req.body || {};
    const staged = await stagedFile(b.fileToken);
    const originalname = text(b.filename, 255) || staged.filename;
    const docType: OrderDocType = isOrderDocType(b.docType) ? b.docType : "other";
    const file = { filename: staged.filename, originalname, mimetype: mimeOf(originalname), size: staged.size };
    if (b.attachTo) {
      const row = await loadOrder(String(b.attachTo));
      if (!row) return res.status(404).json({ error: "Order not found" });
      const doc = await attachFile(req, row, file, docType);
      await auditOrder(req, row.project_id, "Order Document", `${originalname} (${ORDER_DOC_LABELS[docType]}) added to ${orderName(row)}`);
      return res.status(201).json({ order: mapOrder(row, false), document: mapDoc(doc) });
    }
    const f = parseOrderFields(b);
    const items = parseItems(b.items);
    const pid = await orderProject(client, typeof b.projectId === "string" && b.projectId ? b.projectId : null);
    if (pid === undefined) return res.status(404).json({ error: "Project not found" });
    // EEST-029: a file attached in New order opened from an approved change order keeps that link.
    const coId = typeof b.changeOrderId === "string" && b.changeOrderId ? b.changeOrderId : null;
    const co = coId && pid ? (await client.query(`SELECT id, title FROM change_orders WHERE id::text = $1 AND project_id = $2`, [coId, pid])).rows[0] : null;
    if (coId && !co) return res.status(400).json({ error: "That change order isn't on this project" });
    const dup = await findDuplicate((f.supplier as string) ?? null, (f.po_number as string) ?? null);
    if (dup && !b.allowDuplicate) return res.status(409).json({ error: `${dup.supplier} ${/^p\.?o\b/i.test(dup.poNumber) ? dup.poNumber : `PO ${dup.poNumber}`} is already an order. Update that order instead.`, duplicate: dup });
    await client.query("BEGIN");
    const id = await insertOrder(client, req, pid, f, items);
    if (co) await client.query(`UPDATE purchase_orders SET change_order_id = $2 WHERE id = $1`, [id, co.id]);
    const row = (await client.query(`SELECT id, project_id, po_number, supplier FROM purchase_orders WHERE id = $1`, [id])).rows[0];
    await attachFile(req, row, file, docType, client);
    const name = f.po_number ? (/^p\.?o\b/i.test(String(f.po_number)) ? String(f.po_number) : `PO ${f.po_number}`) : `${f.supplier || "Supplier"} order`;
    await client.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Order Added', $2, $3, $4)`,
      [pid, `Order ${name} created from ${ORDER_DOC_LABELS[docType]} file ${originalname}, ${items.length} item${items.length === 1 ? "" : "s"}${co ? `, for change order "${co.title}"` : ""}`, actor(req).name, actor(req).email]);
    await client.query("COMMIT");
    // The column choice for this QuickBooks layout is remembered for next time.
    if (b.columns && Array.isArray(b.headers)) {
      const headers = b.headers.map((h: unknown) => String(h ?? "").slice(0, 80));
      const map = cleanColumnMap(b.columns, headers.length);
      if (map && Object.keys(map).length) await rememberColumns(headerSignature(headers), map, actor(req).name).catch(() => {});
    }
    res.status(201).json({ order: mapOrder(await loadOrder(id), false) });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to create the order", "POST /procurement/from-file");
  } finally {
    client.release();
  }
});

// Pairs lines read from a file with the order's items: same library device, part number, then description.
const normText = (s: string | null | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function pairLines(items: any[], lines: (ReadLine & { deviceId: string | null })[]) {
  const used = new Set<string>();
  return lines.map((l) => {
    const tests: ((i: any) => boolean)[] = [
      (i) => !!l.deviceId && i.device_id === l.deviceId,
      (i) => !!l.partNumber && !!i.part_number && normText(i.part_number) === normText(l.partNumber),
      (i) => !!l.partNumber && normText(i.description).includes(normText(l.partNumber)) && normText(l.partNumber).length >= 4,
      (i) => !!l.description && normText(i.description) === normText(l.description),
      (i) => !!l.description && normText(l.description).length >= 6 && (normText(i.description).includes(normText(l.description)) || normText(l.description).includes(normText(i.description))),
    ];
    for (const t of tests) {
      const hit = items.find((i) => !used.has(i.id) && t(i));
      if (hit) { used.add(hit.id); return hit; }
    }
    return null;
  });
}
const day = (v: any) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const numOf = (v: any) => (v === null || v === undefined ? null : Number(v));

// POST /api/procurement/:id/documents/:docId/read { columns? } — reads an attached file and shows what
// it would change on the order, by its type. Nothing changes until apply-file.
router.post("/:id/documents/:docId/read", requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const doc = (await pool.query(`SELECT * FROM documents WHERE id::text = $1 AND purchase_order_id = $2`, [req.params.docId, row.id])).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    const buf = await readStoredFile(doc.file_url);
    if (!buf) return res.status(404).json({ error: "The file couldn't be opened" });
    const docType: OrderDocType = isOrderDocType(doc.doc_type) ? doc.doc_type : "other";
    const { read, table, unreadable } = await readOrderFile(buf, doc.filename, mimeOf(doc.filename, doc.file_type), docType, req.body?.columns);
    const lines = await withMatches(read.lines);
    const items = (await pool.query(`SELECT id, description, quantity, unit_cost, device_id, part_number, received_at FROM purchase_order_items WHERE order_id = $1 ORDER BY sort_order`, [row.id])).rows;
    const pairs = pairLines(items, lines);
    const fields: Record<string, { from: unknown; to: unknown }> = {};
    const field = (key: string, from: unknown, to: unknown) => { if (to !== null && to !== undefined && to !== "" && String(from ?? "") !== String(to)) fields[key] = { from: from ?? null, to }; };
    const out: any = { docType, filename: doc.filename, table, unreadable, aiReady: aiReadingSetUp(), stage: row.stage, fields, changes: [], newLines: [], packing: [], notOnOrder: [] };
    if (docType === "shipping") {
      field("carrier", row.carrier, read.carrier);
      field("trackingNumber", row.tracking_number, read.trackingNumber);
      field("expectedArrival", day(row.expected_arrival), read.expectedArrival);
      out.offerShipped = row.stage === "ordered";
    } else if (docType === "packing_list") {
      lines.forEach((l, i) => {
        const it = pairs[i];
        if (!it) { out.notOnOrder.push({ description: l.description || l.partNumber, quantity: l.quantity }); return; }
        out.packing.push({ itemId: it.id, description: it.description, ordered: it.quantity, listed: l.quantity, received: !!it.received_at });
      });
    } else {
      field("poNumber", row.po_number, row.po_number ? null : read.poNumber);
      field("expectedArrival", day(row.expected_arrival), read.expectedArrival);
      field("shippingCost", numOf(row.shipping_cost), read.shippingCost);
      field("otherCosts", numOf(row.other_costs), read.otherCosts);
      lines.forEach((l, i) => {
        const it = pairs[i];
        if (!it) { if (l.description || l.partNumber) out.newLines.push(l); return; }
        const qty = l.quantity !== null && l.quantity !== it.quantity ? { from: it.quantity, to: l.quantity } : null;
        const cost = l.unitCost !== null && Number(l.unitCost) !== numOf(it.unit_cost) ? { from: numOf(it.unit_cost), to: l.unitCost } : null;
        if (qty || cost) out.changes.push({ itemId: it.id, description: it.description, received: !!it.received_at, quantity: qty, unitCost: cost });
      });
    }
    res.json(out);
  } catch (err) {
    sendError(res, err, "Failed to read the file", "POST /procurement/:id/documents/:docId/read");
  }
});

// POST /api/procurement/:id/apply-file { docId, fields?, changes?: [{ itemId, quantity?, unitCost? }],
// add?: [items], stage?: "shipped", receive?: [itemId], receiveInto? } — what the admin accepted.
router.post("/:id/apply-file", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const row = await orderAccess(req, res);
    if (!row) return;
    const b = req.body || {};
    const doc = (await pool.query(`SELECT filename, doc_type FROM documents WHERE id::text = $1 AND purchase_order_id = $2`, [String(b.docId || ""), row.id])).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    const f = parseOrderFields(b.fields || {});
    const changes = Array.isArray(b.changes) ? b.changes : [];
    const add = Array.isArray(b.add) && b.add.length ? parseItems(b.add) : [];
    const receive: string[] = Array.isArray(b.receive) ? b.receive.map(String) : [];
    const done: string[] = [];
    await client.query("BEGIN");
    if ("expected_arrival" in f && f.expected_arrival !== day(row.expected_arrival)) f.late_notified_at = null;
    const cols = Object.keys(f);
    if (cols.length) {
      await client.query(`UPDATE purchase_orders SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`, [row.id, ...cols.map((c) => f[c])]);
      done.push(cols.filter((c) => c !== "late_notified_at").map((c) => c.replace(/_/g, " ")).join(", "));
    }
    for (const c of changes) {
      const it = (await client.query(`SELECT id, received_at FROM purchase_order_items WHERE id::text = $1 AND order_id = $2`, [String(c?.itemId || ""), row.id])).rows[0];
      if (!it) continue;
      const qty = c.quantity === undefined || c.quantity === null ? null : Number(c.quantity);
      if (qty !== null && (!Number.isInteger(qty) || qty < 1)) throw new InventoryError("Quantities must be whole numbers of 1 or more");
      if (qty !== null && it.received_at) throw new InventoryError("An item already in inventory can't change quantity", 409);
      const cost = c.unitCost === undefined ? undefined : money(c.unitCost, "Unit cost");
      await client.query(`UPDATE purchase_order_items SET quantity = COALESCE($2, quantity), unit_cost = CASE WHEN $3 THEN $4 ELSE unit_cost END WHERE id = $1`, [it.id, qty, cost !== undefined, cost ?? null]);
    }
    if (changes.length) done.push(`${changes.length} line${changes.length === 1 ? "" : "s"} changed`);
    if (add.length) {
      const start = Number((await client.query(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM purchase_order_items WHERE order_id = $1`, [row.id])).rows[0].n);
      for (const [n, it] of add.entries()) {
        await client.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order, part_number) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [row.id, it.description, it.quantity, it.unitCost, it.deviceId, start + n, it.partNumber ?? null]);
      }
      done.push(`${add.length} line${add.length === 1 ? "" : "s"} added`);
    }
    if (b.stage === "shipped" && row.stage === "ordered") {
      await client.query(`INSERT INTO purchase_order_events (order_id, stage, occurred_at, note, logged_by, logged_by_email) VALUES ($1, 'shipped', NOW(), $2, $3, $4)`, [row.id, `From ${doc.filename}`, actor(req).name, actor(req).email]);
      await client.query(`UPDATE purchase_orders SET stage = 'shipped', updated_at = NOW() WHERE id = $1`, [row.id]);
      done.push("moved to Shipped");
    }
    if (receive.length) {
      const n = await receiveOrder(client, row.id, actor(req), { itemIds: receive, location: await receiveInto(client, { location: b.receiveInto }) });
      if (n) {
        await client.query(`INSERT INTO purchase_order_events (order_id, stage, occurred_at, note, logged_by, logged_by_email) VALUES ($1, (SELECT stage FROM purchase_orders WHERE id = $1), NOW(), $2, $3, $4)`, [row.id, `Received ${n} line${n === 1 ? "" : "s"} into inventory from ${doc.filename}`, actor(req).name, actor(req).email]);
        done.push(`${n} line${n === 1 ? "" : "s"} received into inventory`);
      }
    }
    await client.query(`UPDATE purchase_orders SET updated_at = NOW() WHERE id = $1`, [row.id]);
    const label = ORDER_DOC_LABELS[(isOrderDocType(doc.doc_type) ? doc.doc_type : "other") as OrderDocType];
    await client.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Order Updated', $2, $3, $4)`,
      [row.project_id, `Order ${row.po_number ? (/^p\.?o\b/i.test(row.po_number) ? row.po_number : `PO ${row.po_number}`) : `from ${row.supplier || "a supplier"}`} updated from ${label} file ${doc.filename}${done.length ? `: ${done.join("; ")}` : ""}`, actor(req).name, actor(req).email]);
    await client.query("COMMIT");
    res.json(mapOrder(await loadOrder(row.id), false));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to update the order", "POST /procurement/:id/apply-file");
  } finally {
    client.release();
  }
});


export default router;
