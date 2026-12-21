import { Router, Request, Response, NextFunction } from "express";
import pool from "../db";
import { requireAdmin } from "../lib/roles";
import { signFileUrl } from "../lib/uploads";
import { addSupplierProducts, isSyncQueuedOrRunning, queueSupplierSyncs, READER_NAMES, SYNC_EVERY_DAYS, SYNC_STALE_MINUTES } from "../lib/supplierSync";

// EEST-058: the Device Library's suppliers (admins only): the list, Sync now, and the "New from
// suppliers" list (Add, Add all, Ignore). Nothing here shows a price.
const router = Router();
router.use(requireAdmin);
// Errors go to Express's error handler instead of being lost.
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const METHODS = ["sync", "off"];
const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\r?\n/) : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 60);
const isWebLink = (v: string) => { try { return ["http:", "https:"].includes(new URL(v).protocol); } catch { return false; } };

const isSyncing = (r: any) => !!r.sync_started_at && Date.now() - new Date(r.sync_started_at).getTime() < SYNC_STALE_MINUTES * 60_000;
function mapSupplier(r: any) {
  return {
    id: r.id, name: r.name, website: r.website || "", method: r.method, reader: r.reader, pages: r.pages || [], categories: r.categories || [],
    needsBrowser: !!r.needs_browser,
    // Due SYNC_EVERY_DAYS after the last sync (checked hourly); never synced: due now.
    nextSyncAt: r.method !== "sync" ? null : r.last_sync_at ? new Date(new Date(r.last_sync_at).getTime() + SYNC_EVERY_DAYS * 86_400_000).toISOString() : new Date().toISOString(),
    syncing: isSyncing(r),
    // Waiting for one of the 6 sync slots (Sync all).
    queued: !!r.sync_queued_at && !isSyncing(r),
    // While syncing: product pages and photos done of those found so far.
    progress: isSyncing(r) && r.sync_progress ? { done: Number(r.sync_progress.done) || 0, total: Number(r.sync_progress.total) || 0 } : null,
    lastSyncMs: r.last_sync_ms ?? null,
    lastSyncAt: r.last_sync_at, lastSyncOk: r.last_sync_ok, lastSyncError: r.last_sync_error, lastSyncSummary: r.last_sync_summary,
    syncCount: r.sync_count, newCount: Number(r.new_count || 0), modelCount: Number(r.model_count || 0), libraryCount: Number(r.library_count || 0),
  };
}
const SUPPLIER_SELECT = `
  SELECT s.*,
    (SELECT count(*) FROM supplier_products p WHERE p.supplier_id = s.id AND p.status = 'new') AS new_count,
    (SELECT count(*) FROM supplier_products p WHERE p.supplier_id = s.id AND p.missing_syncs = 0) AS model_count,
    (SELECT count(*) FROM devices d WHERE d.source_supplier_id = s.id AND NOT d.discontinued) AS library_count
  FROM device_suppliers s`;

// GET /api/device-suppliers
router.get("/", wrap(async (_req: Request, res: Response) => {
  const rows = (await pool.query(`${SUPPLIER_SELECT} ORDER BY s.sort_order, s.name`)).rows;
  res.json({ suppliers: rows.map(mapSupplier), readers: READER_NAMES });
}));

function readBody(body: any, partial: boolean): { error?: string; values?: Record<string, unknown> } {
  const v: Record<string, unknown> = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name ?? "").trim();
    if (!name) return { error: "A supplier needs a name." };
    v.name = name.slice(0, 80);
  }
  if (body.website !== undefined) {
    const w = String(body.website || "").trim();
    if (w && !isWebLink(w)) return { error: "The website must be a full link, starting https://" };
    v.website = w || null;
  }
  if (body.method !== undefined) {
    if (!METHODS.includes(body.method)) return { error: "Method must be Monthly sync or Off." };
    v.method = body.method;
  }
  if (body.reader !== undefined) {
    if (!READER_NAMES.includes(body.reader)) return { error: "Unknown reader." };
    v.reader = body.reader;
  }
  if (body.pages !== undefined) {
    const pages = list(body.pages);
    const bad = pages.find((p) => !isWebLink(p));
    if (bad) return { error: `Pages must be full links: ${bad}` };
    v.pages = pages;
  }
  if (body.categories !== undefined) v.categories = list(body.categories);
  if (body.needsBrowser !== undefined) v.needs_browser = !!body.needsBrowser;
  if (v.method === "sync" && body.pages !== undefined && !(v.pages as string[]).length) return { error: "A monthly sync needs at least one page to read." };
  return { values: v };
}

// POST /api/device-suppliers
router.post("/", wrap(async (req: Request, res: Response) => {
  const { error, values } = readBody(req.body, false);
  if (error) return res.status(400).json({ error });
  try {
    const cols = Object.keys(values!);
    const r = await pool.query(
      `INSERT INTO device_suppliers (${cols.join(", ")}, sort_order) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}, (SELECT coalesce(max(sort_order), 0) + 1 FROM device_suppliers)) RETURNING id`,
      cols.map((c) => values![c])
    );
    const row = (await pool.query(`${SUPPLIER_SELECT} WHERE s.id = $1`, [r.rows[0].id])).rows[0];
    res.status(201).json(mapSupplier(row));
  } catch (err: any) {
    if (err?.code === "23505") return res.status(409).json({ error: "There's already a supplier with that name." });
    throw err;
  }
}));

// PATCH /api/device-suppliers/:id
router.patch("/:id", wrap(async (req: Request, res: Response) => {
  const { error, values } = readBody(req.body, true);
  if (error) return res.status(400).json({ error });
  const cols = Object.keys(values!);
  if (cols.length) {
    try {
      const r = await pool.query(`UPDATE device_suppliers SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id::text = $1`, [req.params.id, ...cols.map((c) => values![c])]);
      if (!r.rowCount) return res.status(404).json({ error: "Supplier not found" });
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ error: "There's already a supplier with that name." });
      throw err;
    }
  }
  const row = (await pool.query(`${SUPPLIER_SELECT} WHERE s.id::text = $1`, [req.params.id])).rows[0];
  if (!row) return res.status(404).json({ error: "Supplier not found" });
  if (row.method === "sync" && !(row.pages || []).length) return res.status(400).json({ error: "A monthly sync needs at least one page to read." });
  res.json(mapSupplier(row));
}));

// POST /api/device-suppliers/sync-all — every Monthly sync supplier, up to 6 at once. The list shows progress.
router.post("/sync-all", wrap(async (_req: Request, res: Response) => {
  const ids = (await pool.query(`SELECT id FROM device_suppliers WHERE method = 'sync' ORDER BY sort_order, name`)).rows.map((r) => r.id);
  const queued = await queueSupplierSyncs(ids);
  res.status(202).json({ queued: queued.length, alreadySyncing: ids.length - queued.length });
}));

// POST /api/device-suppliers/:id/sync — "Sync now". Queued (it starts at once when a slot is free).
router.post("/:id/sync", wrap(async (req: Request, res: Response) => {
  const s = (await pool.query(`SELECT id, method, sync_started_at FROM device_suppliers WHERE id::text = $1`, [req.params.id])).rows[0];
  if (!s) return res.status(404).json({ error: "Supplier not found" });
  if (s.method !== "sync") return res.status(400).json({ error: "Only suppliers set to Monthly sync can be synced." });
  if (isSyncing(s) || isSyncQueuedOrRunning(s.id)) return res.status(409).json({ error: "This supplier is already syncing." });
  await queueSupplierSyncs([s.id]);
  res.status(202).json({ started: true });
}));

// GET /api/device-suppliers/new — the "New from suppliers" list.
router.get("/new", wrap(async (_req: Request, res: Response) => {
  const rows = (await pool.query(
    `SELECT p.*, s.name AS supplier_name FROM supplier_products p JOIN device_suppliers s ON s.id = p.supplier_id
     WHERE p.status = 'new' ORDER BY s.sort_order, s.name, p.model`
  )).rows;
  res.json(rows.map((r) => ({
    id: r.id, supplierId: r.supplier_id, supplier: r.supplier_name, model: r.model, name: r.name, manufacturer: r.manufacturer,
    category: r.category, supplierCategory: r.supplier_category, description: r.description, partNumber: r.part_number,
    specs: r.specs || [], fields: r.fields || {}, imageUrl: r.image_url ? signFileUrl(r.image_url) : null, sourceImageUrl: r.source_image_url, photoSource: r.photo_source || null,
    datasheetUrl: r.datasheet_url, sourceUrl: r.source_url, endOfSale: r.end_of_sale, possiblyDiscontinued: r.end_of_sale || r.missing_syncs >= 2,
    firstSeenAt: r.first_seen_at, importSource: r.import_source || null, officialUrl: r.official_url || null, photoPageUrl: r.photo_page_url || null,
    specsNote: r.specs_note || null,
  })));
}));

// POST /api/device-suppliers/new/add  { ids } or { all: true, supplierId? }
router.post("/new/add", wrap(async (req: Request, res: Response) => {
  let ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (req.body?.all) {
    ids = (await pool.query(`SELECT id FROM supplier_products WHERE status = 'new' AND ($1::uuid IS NULL OR supplier_id = $1::uuid)`, [req.body.supplierId || null])).rows.map((r) => r.id);
  }
  if (!ids.length) return res.status(400).json({ error: "Nothing to add." });
  const added = await addSupplierProducts(ids);
  res.json({ added, linked: ids.length - added });
}));

// POST /api/device-suppliers/new/ignore  { ids }
router.post("/new/ignore", wrap(async (req: Request, res: Response) => {
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (!ids.length) return res.status(400).json({ error: "Nothing to ignore." });
  const r = await pool.query(`UPDATE supplier_products SET status = 'ignored' WHERE id::text = ANY($1) AND status = 'new'`, [ids]);
  res.json({ ignored: r.rowCount });
}));

export default router;
