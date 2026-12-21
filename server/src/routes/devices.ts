import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin } from "../lib/roles";
import { signFileUrl } from "../lib/uploads";
import { SPEC_COLUMNS } from "../lib/supplierParse";
import { cutUrlOf, isCutOut, originalOf, photoName } from "../lib/photoBackground";
import { localPhoto } from "../lib/photoCleanup";
import { withCutOut } from "../lib/supplierSync";

// EEST-058: what a device row looks like to the app. Photos copied from a supplier are in the app's
// own storage (signed link); the supplier's page, datasheet and photo links are kept. Price only for admins.
type SpecField = (typeof SPEC_COLUMNS)[number];
function mapDevice(row: any, tech: boolean) {
  return {
    id: row.id,
    model: row.model,
    manufacturer: row.manufacturer || "",
    category: row.category || "camera",
    system: row.system || undefined,
    resolution: row.resolution || undefined,
    lens: row.lens || undefined,
    sensor: row.sensor || undefined,
    nightVision: row.night_vision || undefined,
    weatherRating: row.weather_rating || undefined,
    powerInput: row.power_input || undefined,
    storage: row.storage || undefined,
    channels: row.channels || undefined,
    readers: row.readers || undefined,
    authentication: row.authentication || undefined,
    price: !tech && row.price ? Number(row.price) : undefined,
    sku: row.sku || undefined,
    imageUrl: row.image_url ? signFileUrl(row.image_url) : undefined,
    frameRate: row.frame_rate || undefined,
    compression: row.compression || undefined,
    fov: row.fov || undefined,
    operatingTemp: row.operating_temp || undefined,
    tags: row.tags || [],
    discontinued: row.discontinued,
    description: row.description || undefined,
    specs: Array.isArray(row.specs) && row.specs.length ? row.specs : undefined,
    datasheetUrl: row.datasheet_url || undefined,
    sourceUrl: row.source_url || undefined,
    sourceImageUrl: row.source_image_url || undefined,
    photoSource: row.photo_source || undefined,
    sourceSupplier: row.supplier_name || undefined,
    sourceUpdatedAt: row.source_updated_at || undefined,
    supplierChangeNote: row.supplier_change_note || undefined,
    possiblyDiscontinued: row.possibly_discontinued || undefined,
    possiblyDiscontinuedReason: row.possibly_discontinued_reason || undefined,
    // EEST-067: the photo is a cut-out (its plain background taken out), or the admin chose the original
    // over a cut-out that exists.
    photoCutOut: isCutOut(row.image_url) || undefined,
    photoOriginal: row.photo_original && row.cut_status === "cut" ? true : undefined,
    // EEST-068: why the original was kept instead of a cut-out ("Kept original: …").
    photoKeptReason: row.cut_status === "kept" && row.cut_reason ? row.cut_reason : undefined,
  };
}
// EEST-068: each photo's cut-out result, by its stored name.
const CUT_JOIN = `LEFT JOIN photo_cutouts pc ON pc.name = substring(d.image_url from '^/uploads/device-library/([a-f0-9]+)\\.')`;
const DEVICE_SELECT = `SELECT d.*, s.name AS supplier_name, pc.status AS cut_status, pc.reason AS cut_reason FROM devices d LEFT JOIN device_suppliers s ON s.id = d.source_supplier_id ${CUT_JOIN}`;
// The spec columns an admin set in this request: a supplier sync won't change them afterwards.
const FIELD_OF_BODY: Record<string, SpecField> = Object.fromEntries(SPEC_COLUMNS.map((f) => [f, f]));
const typedFields = (body: any) => Object.keys(FIELD_OF_BODY).filter((f) => typeof body?.[f] === "string" && body[f].trim() !== "");
// Only stored device photos (/uploads/device-library/…) or a web link may be saved as a photo.
const photoValue = (v: unknown) => (typeof v === "string" && (/^https?:\/\//.test(v) || /^\/uploads\/device-library\/[a-f0-9]+\.(webp|cut\.png|cutv2\.png)$/.test(v)) ? v : undefined);
// EEST-067: a photo added by hand is stored like a synced one, with its plain background taken out.
const storedPhoto = async (v: unknown) => { const u = photoValue(v); return u ? localPhoto(u) : undefined; };

const router = Router();

// Keeps device_price_history in step with the catalog: one row per price change, which the
// Workbook compares quoted costs against.
async function recordPrice(deviceId: string, price: unknown) {
  if (price === null || price === undefined || !(Number(price) > 0)) return;
  await pool.query(
    `INSERT INTO device_price_history (device_id, price)
     SELECT $1, $2::numeric
     WHERE $2::numeric IS DISTINCT FROM (SELECT price FROM device_price_history WHERE device_id = $1 ORDER BY recorded_at DESC LIMIT 1)`,
    [deviceId, Number(price)]
  );
}

// GET /api/devices
router.get("/", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const result = await pool.query(`${DEVICE_SELECT} WHERE d.discontinued = false ORDER BY d.manufacturer, d.model`);
    const devices = result.rows.map((row) => mapDevice(row, tech));
    res.json(devices);
  } catch (err) {
    console.error("GET /devices error:", err);
    res.status(500).json({ error: "Failed to fetch devices" });
  }
});

// GET /api/devices/cutouts — EEST-068: Check cut-outs. Every library device with a stored photo: its
// original and cut-out side by side, or why the original was kept, and the admin's choice so far.
router.get("/cutouts", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `SELECT d.id, d.model, d.manufacturer, d.image_url, d.photo_original, d.photo_reviewed, pc.status, pc.reason, pc.removed_share
       FROM devices d ${CUT_JOIN} WHERE d.image_url LIKE '/uploads/device-library/%' ORDER BY pc.status NULLS LAST, d.manufacturer, d.model`
    )).rows;
    res.json(rows.map((r) => {
      const name = photoName(r.image_url)!;
      return {
        id: r.id, model: r.model, manufacturer: r.manufacturer || "",
        originalUrl: signFileUrl(originalOf(r.image_url)), cutUrl: r.status === "cut" ? signFileUrl(cutUrlOf(name)) : null,
        status: r.status || null, reason: r.reason || null, removedShare: r.removed_share ?? null,
        usingOriginal: !isCutOut(r.image_url), reviewed: !!r.photo_reviewed,
      };
    }));
  } catch (err) {
    console.error("GET /devices/cutouts error:", err);
    res.status(500).json({ error: "Failed to list cut-outs" });
  }
});

// GET /api/devices/:id
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await pool.query(`${DEVICE_SELECT} WHERE d.id = $1`, [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Device not found" });
    res.json(mapDevice(result.rows[0], isTech(req)));
  } catch (err) {
    console.error("GET /devices/:id error:", err);
    res.status(500).json({ error: "Failed to fetch device" });
  }
});

// POST /api/devices
router.post("/", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { model, manufacturer, category, resolution, lens, sensor, nightVision, weatherRating, powerInput, storage, channels, readers, authentication, price, sku, imageUrl, frameRate, compression, fov, operatingTemp, tags } = req.body;
    // EEST-058 (Add from link): the page's description, specs list and links come too.
    const { system, description, specs, datasheetUrl, sourceUrl, sourceImageUrl, sourceSupplierId } = req.body;
    if (!model || !String(model).trim()) return res.status(400).json({ error: "A model is needed." });
    const httpLink = (v: unknown) => (typeof v === "string" && /^https?:\/\//.test(v) ? v : null);
    const specList = Array.isArray(specs) ? specs.filter((x: any) => x && typeof x.label === "string" && typeof x.value === "string").slice(0, 120).map((x: any) => ({ label: x.label.slice(0, 100), value: x.value.slice(0, 500) })) : [];
    const fromSupplier = !!httpLink(sourceUrl);
    const result = await pool.query(
      `INSERT INTO devices (model, manufacturer, category, resolution, lens, sensor, night_vision, weather_rating, power_input, storage, channels, readers, authentication, price, sku, image_url, frame_rate, compression, fov, operating_temp, tags,
         system, description, specs, datasheet_url, source_url, source_image_url, source_supplier_id, source_updated_at, supplier_change_note, admin_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,COALESCE($22,'VSS'),$23,$24,$25,$26,$27,$28,$29,$30,$31) RETURNING *`,
      [model, manufacturer, category, resolution, lens, sensor, nightVision, weatherRating, powerInput, storage, channels, readers, authentication, price, sku || null, (await storedPhoto(imageUrl)) ?? null, frameRate, compression, fov, operatingTemp, tags || [],
       ["VSS", "EAC", "Intercom"].includes(system) ? system : null, description || null, JSON.stringify(specList), httpLink(datasheetUrl), httpLink(sourceUrl), httpLink(sourceImageUrl),
       fromSupplier && /^[0-9a-f-]{36}$/i.test(String(sourceSupplierId ?? "")) ? sourceSupplierId : null, fromSupplier ? new Date() : null, fromSupplier ? `Added from ${new URL(sourceUrl).hostname} on ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.` : null,
       typedFields(req.body)]
    );
    await recordPrice(result.rows[0].id, result.rows[0].price);
    res.status(201).json(mapDevice(result.rows[0], false));
  } catch (err) {
    console.error("POST /devices error:", err);
    if ((err as any)?.code === "23505") return res.status(409).json({ error: "Another device already has that SKU." });
    res.status(500).json({ error: "Failed to create device" });
  }
});

// PATCH /api/devices/:id
router.patch("/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { model, manufacturer, category, resolution, lens, sensor, nightVision, weatherRating, powerInput, storage, channels, readers, authentication, price, sku, imageUrl, frameRate, compression, fov, operatingTemp, tags, discontinued } = req.body;
    // EEST-058: an admin confirms "Possibly discontinued" (discontinued: true) or clears it (possiblyDiscontinued: false).
    const clearFlag = req.body.possiblyDiscontinued === false || discontinued === true || discontinued === false;
    const photo = await storedPhoto(imageUrl);
    const result = await pool.query(
      `UPDATE devices SET
        model=COALESCE($2,model), manufacturer=COALESCE($3,manufacturer), category=COALESCE($4,category),
        resolution=COALESCE($5,resolution), lens=COALESCE($6,lens), sensor=COALESCE($7,sensor),
        night_vision=COALESCE($8,night_vision), weather_rating=COALESCE($9,weather_rating), power_input=COALESCE($10,power_input),
        storage=COALESCE($11,storage), channels=COALESCE($12,channels), readers=COALESCE($13,readers),
        authentication=COALESCE($14,authentication), price=COALESCE($15,price), sku=COALESCE($16,sku),
        image_url=COALESCE(CASE WHEN photo_original THEN $26 ELSE $17 END,image_url), frame_rate=COALESCE($18,frame_rate), compression=COALESCE($19,compression),
        fov=COALESCE($20,fov), operating_temp=COALESCE($21,operating_temp), tags=COALESCE($22,tags),
        discontinued=COALESCE($23,discontinued),
        possibly_discontinued = CASE WHEN $24 THEN FALSE ELSE possibly_discontinued END,
        possibly_discontinued_reason = CASE WHEN $24 THEN NULL ELSE possibly_discontinued_reason END,
        admin_fields = ARRAY(SELECT DISTINCT unnest(admin_fields || $25::text[]))
       WHERE id=$1 RETURNING *`,
      [id, model, manufacturer, category, resolution, lens, sensor, nightVision, weatherRating, powerInput, storage, channels, readers, authentication, price, sku, photo ?? null, frameRate, compression, fov, operatingTemp, tags, discontinued,
       clearFlag, [...typedFields(req.body), ...(photo ? ["imageUrl"] : [])], originalOf(photo) ?? null]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Device not found" });
    const row = result.rows[0];
    await recordPrice(row.id, row.price);
    const full = (await pool.query(`${DEVICE_SELECT} WHERE d.id = $1`, [row.id])).rows[0];
    res.json(mapDevice(full, false));
  } catch (err) {
    console.error("PATCH /devices/:id error:", err);
    res.status(500).json({ error: "Failed to update device" });
  }
});

// PATCH /api/devices/:id/photo {original: boolean} — EEST-067: an admin chooses the photo as stored
// over its cut-out (or goes back to the cut-out). The choice is kept through later syncs.
router.patch("/:id/photo", requireAdmin, async (req: Request, res: Response) => {
  try {
    const original = req.body?.original === true;
    const row = (await pool.query(`SELECT image_url FROM devices WHERE id = $1`, [req.params.id])).rows[0];
    if (!row) return res.status(404).json({ error: "Device not found" });
    const stored = originalOf(row.image_url as string | null);
    const image = !stored ? null : original ? stored : await withCutOut(stored);
    await pool.query(`UPDATE devices SET photo_original = $2, image_url = $3, photo_reviewed = TRUE WHERE id = $1`, [req.params.id, original, image]);
    const full = (await pool.query(`${DEVICE_SELECT} WHERE d.id = $1`, [req.params.id])).rows[0];
    res.json(mapDevice(full, false));
  } catch (err) {
    console.error("PATCH /devices/:id/photo error:", err);
    res.status(500).json({ error: "Failed to change the photo" });
  }
});

// POST /api/devices/bulk — for CSV import
router.post("/bulk", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { devices } = req.body;
    if (!Array.isArray(devices)) return res.status(400).json({ error: "devices array required" });
    let count = 0;
    for (const d of devices) {
      const result = await pool.query(
        `INSERT INTO devices (model, manufacturer, category, resolution, lens, sensor, night_vision, weather_rating, power_input, storage, channels, readers, authentication, price, sku, image_url, frame_rate, compression, fov, operating_temp, tags)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT (sku) DO UPDATE SET price=EXCLUDED.price, image_url=EXCLUDED.image_url, tags=EXCLUDED.tags
         RETURNING id, price`,
        [d.model, d.manufacturer, d.category, d.resolution, d.lens, d.sensor, d.nightVision, d.weatherRating, d.powerInput, d.storage, d.channels, d.readers, d.authentication, d.price, d.sku, d.imageUrl, d.frameRate, d.compression, d.fov, d.operatingTemp, d.tags || []]
      );
      await recordPrice(result.rows[0].id, result.rows[0].price);
      // EEST-058: what the CSV filled in is the admin's; a supplier sync won't change it.
      const typed = typedFields(d);
      if (typed.length) await pool.query(`UPDATE devices SET admin_fields = ARRAY(SELECT DISTINCT unnest(admin_fields || $2::text[])) WHERE id = $1`, [result.rows[0].id, typed]);
      count++;
    }
    res.status(201).json({ imported: count });
    // EEST-067: photo links from the CSV are stored with their plain background taken out, one a
    // second, after the import has answered.
    void (async () => {
      for (const d of devices) {
        const url = photoValue(d?.imageUrl);
        if (!url || !/^https?:\/\//.test(url)) continue;
        const stored = await localPhoto(url);
        if (stored !== url) await pool.query(`UPDATE devices SET image_url = CASE WHEN photo_original THEN $3 ELSE $2 END WHERE image_url = $1`, [url, stored, originalOf(stored)]).catch(() => {});
        await new Promise((r) => setTimeout(r, 1000));
      }
    })();
  } catch (err) {
    console.error("POST /devices/bulk error:", err);
    res.status(500).json({ error: "Failed to import devices" });
  }
});

export default router;