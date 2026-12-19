import { contentDisposition, projectNaming } from "../lib/contentDisposition";
import { buildFileName } from "../lib/fileNames";
import { Router, Request, Response } from "express";
import type { PoolClient } from "pg";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { availableStock, linkedQuantities, linkStock, releaseStock, takeStock, unitsInStorageByDevice } from "../lib/assetStock";
import { InventoryError } from "../lib/inventory";
import { DEVICE_CATEGORIES } from "../lib/categories";
import { buildEquipmentSummaryDocx } from "../lib/docxDocuments";
import { projectClientLogo } from "../lib/clientLogos";
import { syncAssetLineItem, removeAssetLineItem } from "../lib/assetSync";
import { releaseAssetDevices, syncAssetDevices } from "../lib/installSync";
import { signFileUrls, toStoredFileUrls } from "../lib/uploads";
import { equipmentList, equipmentLog } from "../lib/equipmentList";

const router = Router();
router.param("projectId", requireProjectAccess());

const mapRow = (row: any, tech: boolean, stock?: { linked?: number; inStorage?: number }) => ({
  id: row.id,
  projectId: row.project_id,
  // From Inventory (EEST-003): how much of it is reserved stock, and for assets to be ordered, how
  // many units of its model sit in storage.
  ...(stock ? { linkedQuantity: stock.linked ?? 0, availableInStock: stock.inStorage ?? 0 } : {}),
  description: row.description || undefined,
  category: row.category,
  system: row.system,
  deviceStoreRef: row.device_store_ref || undefined,
  accessControlType: row.access_control_type || undefined,
  cableSpec: row.cable_spec ? (tech ? { ...row.cable_spec, costPerFt: undefined } : row.cable_spec) : undefined,
  unitCost: tech ? undefined : (row.unit_cost !== null && row.unit_cost !== undefined ? Number(row.unit_cost) : undefined),
  quantity: row.quantity,
  location: row.location || "",
  zoneId: row.zone_id || undefined,
  purpose: row.purpose || "",
  coveragePhotos: signFileUrls(row.coverage_photos),
  notes: row.notes || undefined,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// GET /api/projects/:projectId/assets/equipment-summary — branded docx, grouped by category,
// never priced (safe for Tech role too, unlike the main asset list).
router.get("/:projectId/assets/equipment-summary", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const projectResult = await pool.query(`SELECT name, client FROM projects WHERE id = $1`, [projectId]);
    if (projectResult.rows.length === 0) return res.status(404).json({ error: "Project not found" });
    const assetsResult = await pool.query(
      `SELECT pa.category, pa.quantity, pa.location, pa.purpose, pa.cable_spec AS "cableSpec", d.manufacturer, d.model
       FROM project_assets pa
       LEFT JOIN devices d ON d.id::text = pa.device_store_ref
       WHERE pa.project_id = $1
       ORDER BY pa.created_at`,
      [projectId]
    );
    const buffer = await buildEquipmentSummaryDocx({
      project: projectResult.rows[0],
      clientLogo: await projectClientLogo(projectId),
      assets: assetsResult.rows,
      generatedAt: new Date().toISOString(),
    });
    const naming = await projectNaming(projectId);
    const filename = buildFileName({ client: naming.client, what: "Equipment summary", subject: naming.project, ext: "docx" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", contentDisposition(filename));
    res.send(buffer);
  } catch (err) {
    console.error("GET /projects/:projectId/assets/equipment-summary error:", err);
    res.status(500).json({ error: "Failed to generate equipment summary" });
  }
});

// GET /api/projects/:projectId/assets/equipment — the Equipment list's numbers (EEST-040): needed,
// in stock, on order and installed per asset, plus ordered items and reserved stock matching no
// asset. No money, so the same for admins and techs.
router.get("/:projectId/assets/equipment", async (req: Request, res: Response) => {
  try { res.json(await equipmentList(req.params.projectId)); }
  catch (err) { console.error("GET /projects/:projectId/assets/equipment error:", err); res.status(500).json({ error: "Failed to load the equipment list" }); }
});

// GET /api/projects/:projectId/assets/:assetId/log — the inventory log of the asset's stock.
router.get("/:projectId/assets/:assetId/log", async (req: Request, res: Response) => {
  try {
    const row = (await equipmentList(req.params.projectId)).rows.find((r) => r.assetId === req.params.assetId);
    if (!row) return res.status(404).json({ error: "Asset not found" });
    res.json(await equipmentLog(req.params.projectId, row.itemIds));
  } catch (err) { console.error("GET /projects/:projectId/assets/:assetId/log error:", err); res.status(500).json({ error: "Failed to load the inventory log" }); }
});

// GET /api/projects/:projectId/assets
router.get("/:projectId/assets", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const tech = isTech(req);
    const result = await pool.query(
      "SELECT * FROM project_assets WHERE project_id = $1 ORDER BY created_at",
      [projectId]
    );
    const isDemo = (await pool.query(`SELECT is_demo FROM projects WHERE id = $1`, [projectId])).rows[0]?.is_demo === true;
    const [linked, inStorage] = await Promise.all([linkedQuantities(projectId), unitsInStorageByDevice(isDemo)]);
    res.json(result.rows.map((row) => mapRow(row, tech, { linked: linked.get(row.id), inStorage: row.device_store_ref ? inStorage.get(row.device_store_ref) : 0 })));
  } catch (err) {
    console.error("GET /projects/:projectId/assets error:", err);
    res.status(500).json({ error: "Failed to fetch project assets" });
  }
});

// Runs the asset write, its quote line-item sync and its install-device sync in one transaction, so
// the Workbook and Installation never see an asset without its line item or devices (or vice versa).
async function withSync<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const actorOf = (req: Request) => ({ name: sessionUserName(req), email: (req as any).user?.email || null });
const assetError = (res: Response, err: unknown, fallback: string, where: string) => {
  if (err instanceof InventoryError) return res.status(err.status).json({ error: err.message });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
};

// Inserts one asset with its quote line and install devices, inside the caller's transaction.
async function insertAsset(client: PoolClient, projectId: string, body: any, tech: boolean) {
  const { category, system, deviceStoreRef, accessControlType, cableSpec, unitCost, quantity, location, zoneId, purpose, notes, description } = body || {};
  // A Tech-authored cable run must not carry a cost either.
  const sanitizedCableSpec = tech && cableSpec ? { ...cableSpec, costPerFt: undefined } : cableSpec;
  const result = await client.query(
    `INSERT INTO project_assets (project_id, category, system, device_store_ref, access_control_type, cable_spec, unit_cost, quantity, location, zone_id, purpose, notes, description)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [projectId, category, system, deviceStoreRef || null, accessControlType || null, sanitizedCableSpec ? JSON.stringify(sanitizedCableSpec) : null, tech ? null : (unitCost ?? null), quantity || 1, location || "", zoneId || null, purpose || "", notes || null, typeof description === "string" && description.trim() ? description.trim().slice(0, 300) : null]
  );
  await syncAssetLineItem(client, result.rows[0].id);
  const warnings = await syncAssetDevices(client, result.rows[0].id);
  return { ...result.rows[0], warnings };
}

// POST /api/projects/:projectId/assets
router.post("/:projectId/assets", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const row = await withSync((client) => insertAsset(client, req.params.projectId, req.body, tech));
    res.status(201).json({ ...mapRow(row, tech), warnings: row.warnings });
  } catch (err) {
    console.error("POST /projects/:projectId/assets error:", err);
    res.status(500).json({ error: "Failed to create project asset" });
  }
});

// POST /api/projects/:projectId/assets/batch { assets: [...] } — several at once (Device Library
// picks, EEST-003), all or none.
router.post("/:projectId/assets/batch", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const list = Array.isArray(req.body?.assets) ? req.body.assets.slice(0, 100) : [];
    if (!list.length) return res.status(400).json({ error: "Pick at least one device" });
    const rows = await withSync(async (client) => { const out = []; for (const a of list) out.push(await insertAsset(client, req.params.projectId, a, tech)); return out; });
    res.status(201).json({ assets: rows.map((r) => mapRow(r, tech)), warnings: rows.flatMap((r) => r.warnings || []) });
  } catch (err) {
    assetError(res, err, "Failed to add the assets", "POST /projects/:projectId/assets/batch");
  }
});

// GET /api/projects/:projectId/assets/stock — stock that can be added from Inventory: in storage, or
// already reserved to this project and not yet on an asset (admin: reserving is an admin action).
router.get("/:projectId/assets/stock", requireAdmin, async (req: Request, res: Response) => {
  try {
    res.json(await availableStock(req.params.projectId, true));
  } catch (err) {
    assetError(res, err, "Failed to load stock", "GET /projects/:projectId/assets/stock");
  }
});

// POST /api/projects/:projectId/assets/from-inventory { lines: [{ key, quantity }], zoneId, location,
// purpose, notes, accessControlType, reserveOnly? } — one asset per line, each reserving its stock to
// the project and linked to it, costed at the stock's purchase cost. reserveOnly (EEST-058): the stock
// is reserved to the project without adding anything to the equipment list. All or none (admin).
router.post("/:projectId/assets/from-inventory", requireAdmin, async (req: Request, res: Response) => {
  try {
    const lines = Array.isArray(req.body?.lines) ? req.body.lines.filter((l: any) => typeof l?.key === "string") : [];
    if (!lines.length) return res.status(400).json({ error: "Pick at least one item" });
    const { zoneId, location, purpose, notes, accessControlType } = req.body;
    if (req.body?.reserveOnly === true) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        let reserved = 0;
        for (const line of lines) {
          const taken = await takeStock(client, req.params.projectId, line.key, Number(line.quantity), actorOf(req), { reserveOnly: true });
          reserved += taken.links.reduce((s, l) => s + l.quantity, 0);
        }
        await client.query("COMMIT");
        return res.status(201).json({ assets: [], warnings: [], reserved });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    const rows = await withSync(async (client) => {
      const out = [];
      for (const line of lines) {
        const taken = await takeStock(client, req.params.projectId, line.key, Number(line.quantity), actorOf(req));
        const deviceCat = taken.deviceCategory as keyof typeof DEVICE_CATEGORIES | null;
        const category = (deviceCat && DEVICE_CATEGORIES[deviceCat]?.assetCategory) || (typeof line.category === "string" ? line.category : "other");
        const system = category === "access-control" ? "EAC" : category === "intercom" ? "Intercom" : "VSS";
        const row = await insertAsset(client, req.params.projectId, {
          category, system, deviceStoreRef: taken.deviceId, description: taken.deviceId ? null : taken.name, unitCost: taken.unitCost,
          quantity: Number(line.quantity), zoneId, location, purpose, notes, accessControlType: category === "access-control" ? accessControlType : undefined,
        }, false);
        await linkStock(client, row.id, taken.links);
        out.push({ row, linked: taken.links.reduce((s, l) => s + l.quantity, 0) });
      }
      return out;
    });
    res.status(201).json({ assets: rows.map((r) => mapRow(r.row, false, { linked: r.linked })), warnings: rows.flatMap((r) => r.row.warnings || []) });
  } catch (err) {
    assetError(res, err, "Failed to add from Inventory", "POST /projects/:projectId/assets/from-inventory");
  }
});

// POST /api/projects/:projectId/assets/:assetId/take-stock { quantity } — an asset to be ordered takes
// units of its model from Inventory instead (admin).
router.post("/:projectId/assets/:assetId/take-stock", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { projectId, assetId } = req.params;
    const asset = (await pool.query(`SELECT * FROM project_assets WHERE id = $1 AND project_id = $2`, [assetId, projectId])).rows[0];
    if (!asset) return res.status(404).json({ error: "Asset not found" });
    if (!asset.device_store_ref) return res.status(400).json({ error: "Only an asset with a Device Library model can take stock" });
    const linked = (await linkedQuantities(projectId)).get(assetId) ?? 0;
    const want = Math.min(Number(req.body?.quantity) || 0, asset.quantity - linked);
    if (want < 1) return res.status(400).json({ error: "This asset already has its stock" });
    await withSync(async (client) => {
      const taken = await takeStock(client, projectId, `unit:d:${asset.device_store_ref}`, want, actorOf(req));
      await linkStock(client, assetId, taken.links);
    });
    res.json({ ok: true, taken: want });
  } catch (err) {
    assetError(res, err, "Failed to take the stock", "POST /projects/:projectId/assets/:assetId/take-stock");
  }
});

// PATCH /api/projects/:projectId/assets/:assetId
router.patch("/:projectId/assets/:assetId", async (req: Request, res: Response) => {
  try {
    const { projectId, assetId } = req.params;
    const tech = isTech(req);
    const { category, system, deviceStoreRef, accessControlType, cableSpec, unitCost, quantity, location, zoneId, purpose, coveragePhotos, notes, description, releaseStock: releaseLowered } = req.body;
    // Tech never sees costPerFt (mapRow strips it), so a Tech edit re-sends the cable spec
    // without it — keep the stored value instead of wiping it.
    let sanitizedCableSpec = cableSpec;
    if (tech && cableSpec) {
      const current = await pool.query(`SELECT cable_spec FROM project_assets WHERE id = $1 AND project_id = $2`, [assetId, projectId]);
      sanitizedCableSpec = { ...cableSpec, costPerFt: current.rows[0]?.cable_spec?.costPerFt };
    }
    const row = await withSync(async (client) => {
      const result = await client.query(
        `UPDATE project_assets SET
          category = COALESCE($3, category),
          system = COALESCE($4, system),
          device_store_ref = COALESCE($5, device_store_ref),
          access_control_type = COALESCE($6, access_control_type),
          cable_spec = COALESCE($7, cable_spec),
          unit_cost = COALESCE($8, unit_cost),
          quantity = COALESCE($9, quantity),
          location = COALESCE($10, location),
          zone_id = CASE WHEN $15 THEN $11::uuid ELSE zone_id END,
          purpose = COALESCE($12, purpose),
          coverage_photos = COALESCE($13, coverage_photos),
          notes = COALESCE($14, notes),
          description = COALESCE($16, description),
          updated_at = NOW()
         WHERE id = $1 AND project_id = $2 RETURNING *`,
        [assetId, projectId, category, system, deviceStoreRef, accessControlType, sanitizedCableSpec ? JSON.stringify(sanitizedCableSpec) : undefined, tech ? undefined : unitCost, quantity, location, zoneId || null, purpose, coveragePhotos ? JSON.stringify(toStoredFileUrls(coveragePhotos)) : undefined, notes,
         // zoneId present: set it ("" or null = no zone, i.e. the Unassigned zone); absent: keep.
         zoneId !== undefined, typeof description === "string" ? description.trim().slice(0, 300) : undefined]
      );
      if (result.rows.length === 0) return null;
      // Fewer than its linked stock (EEST-003): unlink the difference, returning it to storage when asked.
      const linkedNow = Number((await client.query(`SELECT COALESCE(SUM(quantity), 0)::int AS n FROM project_asset_inventory WHERE asset_id = $1`, [assetId])).rows[0].n);
      if (linkedNow > result.rows[0].quantity) await releaseStock(client, assetId, projectId, linkedNow - result.rows[0].quantity, releaseLowered === true, actorOf(req), "asset quantity lowered");
      await syncAssetLineItem(client, assetId);
      const warnings = await syncAssetDevices(client, assetId);
      return { ...result.rows[0], warnings };
    });
    if (!row) return res.status(404).json({ error: "Asset not found" });
    res.json({ ...mapRow(row, tech), warnings: row.warnings });
  } catch (err) {
    assetError(res, err, "Failed to update project asset", "PATCH /projects/:projectId/assets/:assetId");
  }
});

// DELETE /api/projects/:projectId/assets/:assetId
router.delete("/:projectId/assets/:assetId", async (req: Request, res: Response) => {
  try {
    const { projectId, assetId } = req.params;
    const warnings = await withSync(async (client) => {
      const owned = await client.query(`SELECT 1 FROM project_assets WHERE id = $1 AND project_id = $2`, [assetId, projectId]);
      if (owned.rows.length === 0) return [];
      await removeAssetLineItem(client, assetId);
      // Stock reserved through the asset (EEST-003): back to storage when asked (?releaseStock=1).
      await releaseStock(client, assetId, projectId, null, req.query.releaseStock === "1", actorOf(req), "asset removed");
      const kept = await releaseAssetDevices(client, assetId);
      await client.query("DELETE FROM project_assets WHERE id = $1 AND project_id = $2", [assetId, projectId]);
      return kept;
    });
    res.json({ success: true, warnings });
  } catch (err) {
    assetError(res, err, "Failed to delete project asset", "DELETE /projects/:projectId/assets/:assetId");
  }
});

export default router;
