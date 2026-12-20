import { inventoryCategoryFor } from "../lib/categories";
import { Router, Request, Response } from "express";
import type { PoolClient } from "pg";
import multer from "multer";
import path from "path";
import fs from "fs";
import pool from "../db";
import { storeUpload } from "../lib/storage";
import { demoClause } from "../lib/demo";
import crypto from "crypto";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { signFileUrl, toStoredFileUrls, UPLOAD_ROOT } from "../lib/uploads";
import {
  applyAction, defaultLocationId, InventoryError, ITEM_SELECT, mapItem, mapTransaction, MANUAL_ACTIONS, parseActionInput, TECH_ACTIONS, TECH_RETURN_FROM, TRANSACTION_SELECT, withLocation,
} from "../lib/inventory";
import { classifyLocationName, labelOf, loadClassifier, locationLabel, LocationError, parseLocation, setItemLocation, type ItemLocation } from "../lib/inventoryLocation";

const router = Router();

const actor = (req: Request) => ({ name: sessionUserName(req), email: (req as any).user?.email || null });

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof InventoryError || err instanceof LocationError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "23505") return res.status(409).json({ error: "Another unit already has that serial number" });
  // Bad uuid / unknown location, device or project id from the client.
  if (code === "22P02" || code === "23503") return res.status(400).json({ error: "Unknown location, device or project" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

// ── Locations ───────────────────────────────────────────────────────────────

// EEST-057: there is no locations list to manage any more. An item's location is one of Storage
// unit, Technician vehicle (+ who), With client (+ which client, optional site) or Other (+ note),
// sent as { location: { type, technician?, clientId?, siteId?, note? } }.

// A new item's location (Storage unit when none is given), set once it exists, with its arrival
// log row labelled to match.
async function placeNewItem(client: PoolClient, id: string, loc: ItemLocation): Promise<void> {
  await setItemLocation(client, id, loc);
  await client.query(`UPDATE inventory_transactions SET location_label = $2 WHERE item_id = $1`, [id, await labelOf(client, loc)]);
}

// ── Categories ──────────────────────────────────────────────────────────────

// GET /api/inventory/categories
router.get("/categories", async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`SELECT id, name, archived FROM inventory_categories ORDER BY archived, sort_order, name`);
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, "Failed to fetch categories", "GET /inventory/categories");
  }
});

// POST /api/inventory/categories
router.post("/categories", requireAdmin, async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 100) : "";
    if (!name) return res.status(400).json({ error: "name is required" });
    const result = await pool.query(
      `INSERT INTO inventory_categories (name, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM inventory_categories)) RETURNING id, name, archived`,
      [name]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") return res.status(409).json({ error: "A category with that name already exists" });
    sendError(res, err, "Failed to add category", "POST /inventory/categories");
  }
});

// PATCH /api/inventory/categories/:id — rename and/or archive.
router.patch("/categories/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 100) : null;
    if (name === "") return res.status(400).json({ error: "name can't be blank" });
    const archived = typeof req.body?.archived === "boolean" ? req.body.archived : null;
    const result = await pool.query(
      `UPDATE inventory_categories SET name = COALESCE($2, name), archived = COALESCE($3, archived) WHERE id::text = $1 RETURNING id, name, archived`,
      [req.params.id, name, archived]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Category not found" });
    res.json(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") return res.status(409).json({ error: "A category with that name already exists" });
    sendError(res, err, "Failed to update category", "PATCH /inventory/categories/:id");
  }
});

// ── Photos ──────────────────────────────────────────────────────────────────

const PHOTOS_DIR = path.join(UPLOAD_ROOT, "inventory");
fs.mkdirSync(PHOTOS_DIR, { recursive: true });
const photoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, PHOTOS_DIR),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith("image/")),
});

// POST /api/inventory/photos — stores an image and returns its URL to put in an item's photos.
router.post("/photos", requireAdmin, photoUpload.single("file"), async (req: Request, res: Response) => {
  if (!req.file) return res.status(400).json({ error: "Upload an image" });
  const url = `/uploads/inventory/${req.file.filename}`;
  await storeUpload(url, { companyFolder: "Inventory" }, req.file.originalname);
  res.status(201).json({ url: signFileUrl(url) });
});

// ── Items ───────────────────────────────────────────────────────────────────

const text = (v: unknown, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const date = (v: unknown) => { const s = text(v, 10); return s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null; };
const num = (v: unknown) => (v === "" || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

// Descriptive fields an admin can set on create/edit. Status, quantity and project only
// change through actions.
function parseItemFields(body: any) {
  const mac = text(body.macAddress, 32);
  if (mac && !/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(mac)) throw new InventoryError("MAC address must look like AA:BB:CC:DD:EE:FF");
  const low = num(body.lowStockLevel);
  if (low !== null && (!Number.isInteger(low) || low < 0)) throw new InventoryError("Low-stock level must be a whole number");
  const cost = num(body.purchaseCost);
  if (cost !== null && cost < 0) throw new InventoryError("Purchase cost can't be negative");
  return {
    name: text(body.name, 200),
    device_id: text(body.deviceId, 64),
    category_id: text(body.categoryId, 64),
    part_number: text(body.partNumber, 100),
    size_spec: text(body.sizeSpec, 200),
    compatible_with: text(body.compatibleWith, 300),
    supplier: text(body.supplier, 200),
    photos: JSON.stringify(toStoredFileUrls(body.photos) || []),
    notes: text(body.notes, 4000),
    low_stock_level: low,
    serial_number: text(body.serialNumber, 100),
    mac_address: mac ? mac.toUpperCase().replace(/-/g, ":") : null,
    purchase_date: date(body.purchaseDate),
    warranty_expiry: date(body.warrantyExpiry),
    purchase_cost: cost,
    storage_spot: text(body.storageSpot, 100),
  };
}

// For counted (bulk) stock: how many are assigned to each project and installed there, from the
// log (EEST-009). Returned stock comes off what's assigned. Old check-outs count as assigned.
// Stock installed from what was reserved (a device set to Complete) moves from reserved to installed.
export async function bulkByProject(itemIds?: string[]): Promise<Map<string, { projectId: string; projectName: string; reserved: number; installed: number }[]>> {
  const rows = (await pool.query(
    `SELECT it.item_id, it.project_id, p.name AS project_name,
            -COALESCE(SUM(it.quantity) FILTER (WHERE it.action IN ('reserve', 'check_out')), 0)::int AS out,
            -COALESCE(SUM(it.quantity) FILTER (WHERE it.action IN ('install', 'remove_from_site')), 0)::int AS installed,
            COALESCE(SUM(it.quantity) FILTER (WHERE it.action = 'check_in'), 0)::int AS returned,
            -COALESCE(SUM(it.quantity) FILTER (WHERE it.from_reserved AND it.action IN ('install', 'remove_from_site')), 0)::int AS installed_from_reserved
     FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id JOIN projects p ON p.id = it.project_id
     WHERE ii.kind = 'bulk' AND it.action IN ('reserve', 'check_out', 'install', 'remove_from_site', 'check_in')${itemIds ? " AND it.item_id = ANY($1::uuid[])" : ""}
     GROUP BY it.item_id, it.project_id, p.name`,
    itemIds ? [itemIds] : []
  )).rows;
  const map = new Map<string, { projectId: string; projectName: string; reserved: number; installed: number }[]>();
  for (const r of rows) {
    const reserved = Math.max(0, r.out - r.returned - r.installed_from_reserved);
    if (!reserved && !r.installed) continue;
    map.set(r.item_id, [...(map.get(r.item_id) || []), { projectId: r.project_id, projectName: r.project_name, reserved, installed: r.installed }]);
  }
  return map;
}

// GET /api/inventory/items — counted stock also lists what's assigned to / installed at each project.
router.get("/items", async (req: Request, res: Response) => {
  try {
    const [result, byProject] = await Promise.all([pool.query(`${ITEM_SELECT} WHERE TRUE${demoClause(req, "ii.is_demo")} ORDER BY ii.kind DESC, ii.name`), bulkByProject()]);
    const tech = isTech(req);
    res.json(result.rows.map((r) => ({ ...mapItem(r, tech), ...(r.kind === "bulk" ? { projects: byProject.get(r.id) ?? [] } : {}) })));
  } catch (err) {
    sendError(res, err, "Failed to fetch inventory", "GET /inventory/items");
  }
});

// GET /api/inventory/items/:id — the item and its full history, oldest first.
router.get("/items/:id", async (req: Request, res: Response) => {
  try {
    const item = await pool.query(`${ITEM_SELECT} WHERE ii.id::text = $1`, [req.params.id]);
    if (!item.rows.length) return res.status(404).json({ error: "Item not found" });
    const txs = await pool.query(`${TRANSACTION_SELECT} WHERE it.item_id = $1 ORDER BY it.created_at, it.id`, [item.rows[0].id]);
    // For batch check-outs/check-ins: the other items in the same batch.
    const batchIds = [...new Set(txs.rows.map((t) => t.batch_id).filter(Boolean))];
    const others = batchIds.length
      ? (await pool.query(
          `SELECT it.batch_id, ii.id, ii.name, ii.serial_number, it.quantity FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id
           WHERE it.batch_id = ANY($1::uuid[]) AND it.item_id <> $2 ORDER BY ii.name, ii.serial_number`,
          [batchIds, item.rows[0].id]
        )).rows
      : [];
    const byProject = item.rows[0].kind === "bulk" ? await bulkByProject([item.rows[0].id]) : null;
    res.json({
      ...mapItem(item.rows[0], isTech(req)),
      ...(byProject ? { projects: byProject.get(item.rows[0].id) ?? [] } : {}),
      transactions: txs.rows.map((t) => ({
        ...mapTransaction(t),
        ...(t.batch_id ? { batchItems: others.filter((o) => o.batch_id === t.batch_id).map((o) => ({ id: o.id, name: o.name, serialNumber: o.serial_number || undefined, quantity: Math.abs(Number(o.quantity) || 0) })) } : {}),
      })),
    });
  } catch (err) {
    sendError(res, err, "Failed to fetch item", "GET /inventory/items/:id");
  }
});

// The inventory category for a Device Library model, by the shared category mapping (lib/categories.ts).
async function categoryIdForDevice(db: { query: typeof pool.query }, deviceId: string): Promise<string | null> {
  const device = (await db.query(`SELECT category FROM devices WHERE id::text = $1`, [deviceId])).rows[0];
  const name = inventoryCategoryFor(device?.category);
  if (!name) return null;
  return (await db.query(`SELECT id FROM inventory_categories WHERE lower(name) = lower($1) LIMIT 1`, [name])).rows[0]?.id ?? null;
}

// POST /api/inventory/items — adding an item logs it as received.
router.post("/items", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const kind = req.body?.kind === "unit" ? "unit" : "bulk";
    const f = parseItemFields(req.body || {});
    let name = f.name;
    if (!name && f.device_id) {
      const d = await client.query(`SELECT manufacturer, model FROM devices WHERE id::text = $1`, [f.device_id]);
      if (d.rows[0]) name = [d.rows[0].manufacturer, d.rows[0].model].filter(Boolean).join(" ");
    }
    if (!name) return res.status(400).json({ error: "name is required" });
    const qty = kind === "unit" ? 1 : Number(req.body.quantity ?? 0);
    if (!Number.isInteger(qty) || qty < 0) return res.status(400).json({ error: "Quantity must be a whole number" });
    await client.query("BEGIN");
    const location = (await parseLocation(client, req.body.location)) ?? { type: "storage" as const };
    const locationId = await defaultLocationId(client);
    // Linked to a Device Library model with no category picked: take the model's category.
    if (!f.category_id && f.device_id) f.category_id = await categoryIdForDevice(client, f.device_id);
    const created = await client.query(
      `INSERT INTO inventory_items (kind, status, name, quantity_on_hand, device_id, category_id, part_number, size_spec, compatible_with, supplier, photos, notes,
         low_stock_level, serial_number, mac_address, purchase_date, warranty_expiry, purchase_cost, location_id, storage_spot)
       VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
      [kind, kind === "unit" ? "in_storage" : null, name, f.device_id, f.category_id, f.part_number, f.size_spec, f.compatible_with, f.supplier, f.photos, f.notes,
       kind === "bulk" ? f.low_stock_level : null, kind === "unit" ? f.serial_number : null, kind === "unit" ? f.mac_address : null,
       f.purchase_date, f.warranty_expiry, f.purchase_cost, locationId, f.storage_spot]
    );
    const id = created.rows[0].id;
    if (kind === "bulk" && qty > 0) {
      await applyAction(client, id, { action: "received", quantity: qty, location, notes: text(req.body.receivedNotes, 2000) }, actor(req));
    } else {
      // A unit starts at quantity 1 / in storage (an empty bulk item at 0); log its arrival directly.
      const startQty = kind === "unit" ? 1 : 0;
      await client.query(`UPDATE inventory_items SET quantity_on_hand = $2 WHERE id = $1`, [id, startQty]);
      await client.query(
        `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, location_id, status_after, quantity_after, notes)
         VALUES ($1, $2, $3, 'received', $4, $5, $6, $4, $7)`,
        [id, actor(req).name, actor(req).email, startQty, locationId, kind === "unit" ? "in_storage" : null, text(req.body.receivedNotes, 2000)]
      );
      await placeNewItem(client, id, location);
    }
    await client.query("COMMIT");
    const row = await pool.query(`${ITEM_SELECT} WHERE ii.id = $1`, [id]);
    res.status(201).json(mapItem(row.rows[0], false));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to create inventory item", "POST /inventory/items");
  } finally {
    client.release();
  }
});

// PATCH /api/inventory/items/:id — edit descriptive fields (only those present in the body).
router.patch("/items/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const f = parseItemFields(body) as Record<string, unknown>;
    const keyFor: Record<string, string> = {
      name: "name", deviceId: "device_id", categoryId: "category_id", partNumber: "part_number", sizeSpec: "size_spec", compatibleWith: "compatible_with",
      supplier: "supplier", photos: "photos", notes: "notes", lowStockLevel: "low_stock_level", serialNumber: "serial_number", macAddress: "mac_address",
      purchaseDate: "purchase_date", warrantyExpiry: "warranty_expiry", purchaseCost: "purchase_cost", storageSpot: "storage_spot",
    };
    // A new location is logged as a move (only when it changed).
    if ("location" in body) {
      const loc = await parseLocation(pool, body.location);
      if (!loc) return res.status(400).json({ error: "Pick a location" });
      const current = (await pool.query(`${ITEM_SELECT} WHERE ii.id::text = $1`, [req.params.id])).rows[0];
      if (!current) return res.status(404).json({ error: "Item not found" });
      if (locationLabel(current) !== (await labelOf(pool, loc))) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await applyAction(client, req.params.id, { action: "move", location: loc }, actor(req));
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }
    }
    const sets: string[] = [];
    const values: unknown[] = [req.params.id];
    for (const [bodyKey, col] of Object.entries(keyFor)) {
      if (!(bodyKey in body)) continue;
      if (col === "name" && !f.name) return res.status(400).json({ error: "name can't be blank" });
      values.push(f[col]);
      sets.push(`${col} = $${values.length}${col === "photos" ? "::jsonb" : ""}`);
    }
    if (sets.length) {
      const result = await pool.query(`UPDATE inventory_items SET ${sets.join(", ")}, updated_at = NOW() WHERE id::text = $1 RETURNING id, device_id, category_id`, values);
      if (!result.rows.length) return res.status(404).json({ error: "Item not found" });
      // Linked to a Device Library model with no category: take the model's category.
      const it = result.rows[0];
      if (!it.category_id && it.device_id) {
        const categoryId = await categoryIdForDevice(pool, String(it.device_id));
        if (categoryId) await pool.query(`UPDATE inventory_items SET category_id = $2 WHERE id = $1`, [it.id, categoryId]);
      }
    }
    const row = await pool.query(`${ITEM_SELECT} WHERE ii.id::text = $1`, [req.params.id]);
    if (!row.rows.length) return res.status(404).json({ error: "Item not found" });
    res.json(mapItem(row.rows[0], false));
  } catch (err) {
    sendError(res, err, "Failed to update inventory item", "PATCH /inventory/items/:id");
  }
});

// DELETE /api/inventory/items/:id — removes the item and its history.
router.delete("/items/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    await pool.query(`DELETE FROM inventory_items WHERE id::text = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "Failed to delete inventory item", "DELETE /inventory/items/:id");
  }
});

// POST /api/inventory/items/:id/actions — assign to project, return to storage, report a problem,
// … The log entry is written from the action; who did it comes from the session.
router.post("/items/:id/actions", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const input = await withLocation(client, parseActionInput(req.body), req.body);
    if (!MANUAL_ACTIONS.includes(input.action)) return res.status(400).json({ error: "That action is done from the Installation tab" });
    if (isTech(req)) {
      if (!TECH_ACTIONS.includes(input.action)) return res.status(403).json({ error: "Forbidden for this role" });
      if (input.action === "check_in") {
        const s = await client.query(`SELECT kind, status FROM inventory_items WHERE id::text = $1`, [req.params.id]);
        if (s.rows[0]?.kind === "unit" && !TECH_RETURN_FROM.includes(s.rows[0].status)) return res.status(403).json({ error: "Forbidden for this role" });
      }
    }
    await client.query("BEGIN");
    await applyAction(client, req.params.id, input, actor(req));
    await client.query("COMMIT");
    const row = await pool.query(`${ITEM_SELECT} WHERE ii.id::text = $1`, [req.params.id]);
    res.json(mapItem(row.rows[0], isTech(req)));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to log transaction", "POST /inventory/items/:id/actions");
  } finally {
    client.release();
  }
});

// GET /api/inventory/transactions — the most recent activity across all items.
router.get("/transactions", async (req: Request, res: Response) => {
  try {
    const result = await pool.query(`${TRANSACTION_SELECT} WHERE TRUE${demoClause(req, "ii.is_demo")} ORDER BY it.created_at DESC LIMIT 500`);
    res.json(result.rows.map(mapTransaction));
  } catch (err) {
    sendError(res, err, "Failed to fetch transactions", "GET /inventory/transactions");
  }
});

// ── Batches (F21) ───────────────────────────────────────────────────────────

const serialKey = (s: string) => s.trim().toLowerCase();
const MAC_RX = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;

// Inserts one tracked unit in storage and logs it as received, inside the caller's transaction.
async function insertReceivedUnit(client: PoolClient, f: ReturnType<typeof parseItemFields>, name: string, location: ItemLocation, who: { name: string; email: string | null }, notes: string | null): Promise<string> {
  const locationId = await defaultLocationId(client);
  const created = await client.query(
    `INSERT INTO inventory_items (kind, status, name, quantity_on_hand, device_id, category_id, part_number, size_spec, compatible_with, supplier, photos, notes,
       serial_number, mac_address, purchase_date, warranty_expiry, purchase_cost, location_id, storage_spot)
     VALUES ('unit', 'in_storage', $1, 1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
    [name, f.device_id, f.category_id, f.part_number, f.size_spec, f.compatible_with, f.supplier, f.photos, f.notes,
     f.serial_number, f.mac_address, f.purchase_date, f.warranty_expiry, f.purchase_cost, locationId, f.storage_spot]
  );
  await client.query(
    `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, location_id, status_after, quantity_after, notes, created_at)
     VALUES ($1, $2, $3, 'received', 1, $4, 'in_storage', 1, $5, clock_timestamp())`,
    [created.rows[0].id, who.name, who.email, locationId, notes]
  );
  await placeNewItem(client, created.rows[0].id, location);
  return created.rows[0].id;
}

// Serials (lower-cased) already used by a tracked unit, out of the given ones.
async function existingSerials(db: { query: typeof pool.query }, serials: string[]): Promise<Set<string>> {
  if (serials.length === 0) return new Set();
  const rows = (await db.query(`SELECT lower(trim(serial_number)) AS s FROM inventory_items WHERE kind = 'unit' AND lower(trim(serial_number)) = ANY($1::text[])`, [serials])).rows;
  return new Set(rows.map((r) => r.s));
}

// POST /api/inventory/items/batch { ...unit fields, units: [{ serialNumber, macAddress? }] } — one
// tracked unit per serial, all with the same model, supplier, dates, cost and location, each logged
// as received, in one transaction. Duplicate serials (in the list or already in inventory) reject
// the whole batch and are listed.
router.post("/items/batch", requireAdmin, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const units = Array.isArray(req.body?.units) ? req.body.units : [];
    const lines = units.map((u: any) => ({ serial: text(u?.serialNumber, 100) || "", mac: text(u?.macAddress, 32) }));
    if (lines.length === 0 || lines.some((l: { serial: string }) => !l.serial)) return res.status(400).json({ error: "Enter one serial number per line" });
    if (lines.length > 500) return res.status(400).json({ error: "Add at most 500 units at a time" });
    const badMac = lines.find((l: { mac: string | null }) => l.mac && !MAC_RX.test(l.mac));
    if (badMac) return res.status(400).json({ error: `MAC address for ${badMac.serial} must look like AA:BB:CC:DD:EE:FF` });
    const seen = new Map<string, number>();
    for (const l of lines) seen.set(serialKey(l.serial), (seen.get(serialKey(l.serial)) || 0) + 1);
    const inList = lines.filter((l: { serial: string }) => seen.get(serialKey(l.serial))! > 1).map((l: { serial: string }) => l.serial);
    const taken = await existingSerials(client, [...seen.keys()]);
    const inInventory = lines.filter((l: { serial: string }) => taken.has(serialKey(l.serial))).map((l: { serial: string }) => l.serial);
    if (inList.length || inInventory.length) {
      return res.status(409).json({
        error: "Some serial numbers are duplicates",
        duplicates: [...new Set([...inList, ...inInventory])],
        duplicatesInList: [...new Set(inList)],
        duplicatesInInventory: [...new Set(inInventory)],
      });
    }

    const f = parseItemFields(req.body || {});
    let name = f.name;
    if (!name && f.device_id) {
      const d = await client.query(`SELECT manufacturer, model FROM devices WHERE id::text = $1`, [f.device_id]);
      if (d.rows[0]) name = [d.rows[0].manufacturer, d.rows[0].model].filter(Boolean).join(" ");
    }
    if (!name) return res.status(400).json({ error: "Give the units a name or link a Device Library model" });
    await client.query("BEGIN");
    const location = (await parseLocation(client, req.body.location)) ?? { type: "storage" as const };
    if (!f.category_id && f.device_id) f.category_id = await categoryIdForDevice(client, f.device_id);
    const ids: string[] = [];
    for (const l of lines) {
      ids.push(await insertReceivedUnit(client, { ...f, serial_number: l.serial, mac_address: l.mac ? l.mac.toUpperCase().replace(/-/g, ":") : null }, name, location, actor(req), text(req.body.receivedNotes, 2000)));
    }
    await client.query("COMMIT");
    res.status(201).json({ created: ids.length, ids });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to add units", "POST /inventory/items/batch");
  } finally {
    client.release();
  }
});

// POST /api/inventory/batch-action { action, items: [{ id, quantity? }], projectId?, purpose?, notes?, location? }
// Several items at once (EEST-009): return to storage (check_in, to the location given), report a
// problem (mark_defective) or, for admins, assign to a project (reserve) or move (EEST-057). Same rules as the single actions; all or nothing.
// Every item gets its own log row, sharing one batch id. For counted stock, projectId on a return
// is the project it comes back from.
router.post("/batch-action", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const action = req.body?.action;
    const tech = isTech(req);
    if (!["check_in", "reserve", "mark_defective", "move"].includes(action)) return res.status(400).json({ error: "Batch actions are assign to project, return to storage, move and report a problem" });
    if (tech && action === "move") return res.status(403).json({ error: "Forbidden for this role" });
    if (tech && !TECH_ACTIONS.includes(action)) return res.status(403).json({ error: "Forbidden for this role" });
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) return res.status(400).json({ error: "Pick at least one item" });
    if (new Set(items.map((i: any) => String(i?.id))).size !== items.length) return res.status(400).json({ error: "An item is listed twice" });

    const me = actor(req);
    const base = await withLocation(client, parseActionInput({ action, purpose: req.body.purpose, projectId: req.body.projectId, notes: req.body.notes }), req.body);
    const batchId = crypto.randomUUID();

    await client.query("BEGIN");
    for (const it of items) {
      const id = String(it?.id || "");
      const s = (await client.query(`SELECT kind, status FROM inventory_items WHERE id::text = $1`, [id])).rows[0];
      if (tech && action === "check_in" && s?.kind === "unit" && !TECH_RETURN_FROM.includes(s.status)) throw new InventoryError("Forbidden for this role", 403);
      const q = it?.quantity === undefined || it?.quantity === null || it?.quantity === "" ? undefined : Number(it.quantity);
      if (q !== undefined && (!Number.isInteger(q) || q < 0)) throw new InventoryError("Quantities must be whole numbers");
      try {
        // A unit returns from whatever project it's reserved for; the project only applies to counted stock.
        await applyAction(client, id, { ...base, projectId: action === "check_in" && s?.kind === "unit" ? null : base.projectId, quantity: q, batchId }, me);
      } catch (err) {
        // Say which item failed: the whole batch is undone.
        if (err instanceof InventoryError) {
          const n = (await pool.query(`SELECT name, serial_number FROM inventory_items WHERE id::text = $1`, [id]).catch(() => ({ rows: [] as any[] }))).rows[0];
          throw new InventoryError(n ? `${n.name}${n.serial_number ? ` (${n.serial_number})` : ""}: ${err.message}` : err.message, err.status);
        }
        throw err;
      }
    }
    await client.query("COMMIT");
    res.json({ success: true, batchId, count: items.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to apply the batch", "POST /inventory/batch-action");
  } finally {
    client.release();
  }
});

// ── CSV import (admin) ──────────────────────────────────────────────────────

// Columns are the CSV export's (InventoryPage exportCsv). Status, Project and Holder are ignored:
// every imported row arrives in storage and is logged as received.
interface ImportRow { [column: string]: string }
interface CheckedRow { index: number; errors: string[]; kind: "unit" | "bulk"; name: string; fields: ReturnType<typeof parseItemFields>; quantity: number; location: ItemLocation }

async function checkImportRows(rows: ImportRow[]): Promise<CheckedRow[]> {
  const [cats, where, devs] = await Promise.all([
    pool.query(`SELECT id, lower(trim(name)) AS key FROM inventory_categories`),
    loadClassifier(pool),
    pool.query(`SELECT id, lower(trim(COALESCE(manufacturer, ''))) AS m, lower(trim(model)) AS model FROM devices`),
  ]);
  const col = (r: ImportRow, k: string) => String(r[k] ?? "").trim();
  const serials = rows.map((r) => serialKey(col(r, "Serial"))).filter(Boolean);
  const taken = await existingSerials(pool, [...new Set(serials)]);
  const count = new Map<string, number>();
  for (const s of serials) count.set(s, (count.get(s) || 0) + 1);

  return rows.map((r, index) => {
    const errors: string[] = [];
    // EEST-009: a row with a serial number is tracked one by one; without, it's counted stock. An old
    // export's Kind column still decides when present.
    const kindText = col(r, "Kind").toLowerCase();
    const kind: "unit" | "bulk" = kindText ? (kindText.startsWith("tracked") || kindText === "unit" ? "unit" : "bulk") : col(r, "Serial") ? "unit" : "bulk";
    if (kindText && !["tracked unit", "unit", "bulk", "bulk stock"].includes(kindText)) errors.push(`Unknown kind "${col(r, "Kind")}"`);
    const manufacturer = col(r, "Manufacturer"), model = col(r, "Model");
    const name = col(r, "Name") || [manufacturer, model].filter(Boolean).join(" ");
    if (!name) errors.push("Name is required");
    const category = col(r, "Category");
    const categoryId = category ? cats.rows.find((c) => c.key === category.toLowerCase())?.id : null;
    if (category && !categoryId) errors.push(`Unknown category "${category}"`);
    // EEST-057: the export's label ("With client · KFTL (Main warehouse)"), or a plain name: a client,
    // a technician, Storage unit, else Other with the text as its note.
    const location = classifyLocationName(col(r, "Location"), where);
    const deviceId = model ? devs.rows.find((d) => d.model === model.toLowerCase() && (!manufacturer || d.m === manufacturer.toLowerCase()))?.id ?? null : null;
    for (const k of ["Purchase date", "Warranty expiry"]) {
      const v = col(r, k);
      if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))) errors.push(`${k} must be YYYY-MM-DD`);
    }
    const qtyText = col(r, "Quantity");
    const quantity = qtyText === "" ? (kind === "unit" ? 1 : 0) : Number(qtyText);
    if (!Number.isInteger(quantity) || quantity < 0) errors.push("Quantity must be a whole number");
    else if (kind === "unit" && quantity !== 1) errors.push("An item with a serial number has a quantity of 1");
    const low = col(r, "Low-stock level");
    if (low && (!Number.isInteger(Number(low)) || Number(low) < 0)) errors.push("Low-stock level must be a whole number");
    const cost = col(r, "Purchase cost");
    if (cost && (Number.isNaN(Number(cost)) || Number(cost) < 0)) errors.push("Purchase cost must be a number");
    const serial = col(r, "Serial");
    if (kind === "unit" && serial) {
      if ((count.get(serialKey(serial)) || 0) > 1) errors.push(`Serial ${serial} appears more than once in the file`);
      if (taken.has(serialKey(serial))) errors.push(`Serial ${serial} is already in inventory`);
    }
    let fields = {} as ReturnType<typeof parseItemFields>;
    try {
      fields = parseItemFields({
        name, deviceId, categoryId, partNumber: col(r, "Part number"), sizeSpec: col(r, "Size/spec"), supplier: col(r, "Supplier"),
        lowStockLevel: kind === "bulk" ? low : "", serialNumber: kind === "unit" ? serial : "", macAddress: kind === "unit" ? col(r, "MAC") : "",
        purchaseDate: col(r, "Purchase date"), warrantyExpiry: col(r, "Warranty expiry"), purchaseCost: cost, storageSpot: col(r, "Storage spot"),
      });
    } catch (err) {
      errors.push(err instanceof InventoryError ? err.message : "Invalid row");
    }
    return { index, errors: [...new Set(errors)], kind, name, fields, quantity: Number.isInteger(quantity) ? quantity : 0, location };
  });
}

// POST /api/inventory/import { rows, commit? } — without commit, checks each row and returns its
// errors (the preview). With commit, imports every row without errors in one transaction: a unit
// or bulk item each, logged as received.
router.post("/import", requireAdmin, async (req: Request, res: Response) => {
  const rows: ImportRow[] = Array.isArray(req.body?.rows) ? req.body.rows.filter((r: unknown) => r && typeof r === "object") : [];
  if (rows.length === 0) return res.status(400).json({ error: "The file has no rows" });
  if (rows.length > 2000) return res.status(400).json({ error: "Import at most 2000 rows at a time" });
  const client = await pool.connect();
  try {
    const checked = await checkImportRows(rows);
    const result = checked.map((c) => ({ index: c.index, kind: c.kind, name: c.name, errors: c.errors }));
    if (req.body?.commit !== true) return res.json({ rows: result });
    const ok = checked.filter((c) => c.errors.length === 0);
    await client.query("BEGIN");
    const locationId = await defaultLocationId(client);
    for (const c of ok) {
      if (c.kind === "unit") {
        await insertReceivedUnit(client, c.fields, c.name, c.location, actor(req), "Imported from CSV");
      } else {
        const f = c.fields;
        const created = await client.query(
          `INSERT INTO inventory_items (kind, name, quantity_on_hand, category_id, part_number, size_spec, supplier, photos, low_stock_level, purchase_date, warranty_expiry, purchase_cost, location_id, storage_spot)
           VALUES ('bulk', $1, 0, $2, $3, $4, $5, '[]'::jsonb, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [c.name, f.category_id, f.part_number, f.size_spec, f.supplier, f.low_stock_level, f.purchase_date, f.warranty_expiry, f.purchase_cost, locationId, f.storage_spot]
        );
        if (c.quantity > 0) await applyAction(client, created.rows[0].id, { action: "received", quantity: c.quantity, location: c.location, notes: "Imported from CSV" }, actor(req));
        else {
          await client.query(
            `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, location_id, quantity_after, notes) VALUES ($1, $2, $3, 'received', 0, $4, 0, 'Imported from CSV')`,
            [created.rows[0].id, actor(req).name, actor(req).email, locationId]
          );
          await placeNewItem(client, created.rows[0].id, c.location);
        }
      }
    }
    await client.query("COMMIT");
    res.json({ rows: result, imported: ok.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to import", "POST /inventory/import");
  } finally {
    client.release();
  }
});

// ── Project panel (F21) ─────────────────────────────────────────────────────

// GET /api/inventory/projects/:projectId — everything linked to a project: units reserved for it or
// installed there, and counted stock assigned to it or installed, each with its latest log entry.
router.get("/projects/:projectId", requireProjectAccess(), async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const tech = isTech(req);
    const units = await pool.query(
      `${ITEM_SELECT}
       WHERE ii.kind = 'unit' AND ii.status IN ('reserved', 'installed') AND ii.project_id::text = $1
       ORDER BY ii.status, ii.name, ii.serial_number`,
      [projectId]
    );
    const byProject = await bulkByProject();
    const bulkIds = [...byProject.entries()].filter(([, ps]) => ps.some((p) => String(p.projectId) === projectId)).map(([id]) => id);
    const bulk = bulkIds.length ? await pool.query(`SELECT id, name, quantity_on_hand FROM inventory_items WHERE id = ANY($1::uuid[]) ORDER BY name`, [bulkIds]) : { rows: [] as any[] };
    const lastTx = new Map<string, any>();
    const ids = [...units.rows.map((u) => u.id), ...bulk.rows.map((b) => b.id)];
    if (ids.length) {
      const txs = await pool.query(
        `SELECT DISTINCT ON (it.item_id) it.*, ii.name AS item_name, p.name AS project_name, COALESCE(it.location_label, l.name) AS location_name
         FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id LEFT JOIN projects p ON p.id = it.project_id LEFT JOIN inventory_locations l ON l.id = it.location_id
         WHERE it.item_id = ANY($1::uuid[]) ORDER BY it.item_id, it.created_at DESC, it.id DESC`,
        [ids]
      );
      for (const t of txs.rows) lastTx.set(t.item_id, mapTransaction(t));
    }
    // Stock reserved through a project asset (EEST-003) is labelled with the asset it belongs to.
    const labels = new Map<string, string>((await pool.query(
      `SELECT pai.item_id, string_agg(DISTINCT COALESCE(pa.description, NULLIF(concat_ws(' ', d.manufacturer, d.model), ''), NULLIF(pa.purpose, ''), pa.category), ', ') AS label
       FROM project_asset_inventory pai JOIN project_assets pa ON pa.id = pai.asset_id LEFT JOIN devices d ON d.id::text = pa.device_store_ref
       WHERE pa.project_id::text = $1 GROUP BY pai.item_id`, [projectId]
    )).rows.map((r) => [r.item_id, r.label]));
    res.json({
      units: units.rows.map((u) => ({ ...mapItem(u, tech), latest: lastTx.get(u.id), assetLabel: labels.get(u.id) })),
      bulk: bulk.rows.map((b) => {
        const here = byProject.get(b.id)!.find((p) => String(p.projectId) === projectId)!;
        return { id: b.id, name: b.name, quantityOnHand: Number(b.quantity_on_hand) || 0, reserved: here.reserved, installed: here.installed, latest: lastTx.get(b.id), assetLabel: labels.get(b.id) };
      }),
    });
  } catch (err) {
    sendError(res, err, "Failed to fetch the project's inventory", "GET /inventory/projects/:projectId");
  }
});

export default router;
