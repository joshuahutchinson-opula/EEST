import pool from "../db";
import { columnsFromSpecs, modelKey, type Spec } from "./supplierParse";
import { storePhoto } from "./supplierSync";
import readers from "./hidReaders.json";

// EEST-058: HID's website blocks the monthly sync, and HID allowed the use of its product information
// and photos. So, once, HID's readers join "New from suppliers" from other websites (hidReaders.json):
// the name and one-line description HID gives, specs and part numbers from an HID datasheet hosted
// elsewhere or a distributor's or reseller's page for that exact model, and HID's own product photo.
// A model whose specs couldn't be confirmed has only its name and description, marked "Specs not found".
// Nothing joins the library until an admin adds it. HID's sync is set Off at the same time.

type HidReader = {
  slug: string; name: string; description: string; category: string; part?: string;
  specs?: [string, string][]; source?: string; photo?: string; photoPage?: string; note?: string;
};
const LOG = "[eest-058]";
const OFFICIAL = "https://www.hidglobal.com/products/";

export async function importHidReaders() {
  const hid = (await pool.query(`SELECT id FROM device_suppliers WHERE name = 'HID'`)).rows[0] as { id: string } | undefined;
  if (!hid) return;
  const done = await pool.query(`SELECT 1 FROM supplier_products WHERE supplier_id = $1 AND import_source = 'web' LIMIT 1`, [hid.id]);
  if (!done.rowCount) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      let added = 0;
      for (const r of readers as HidReader[]) {
        const model = r.name.replace(/^HID\s+/, "");
        const specs: Spec[] = (r.specs ?? []).map(([label, value]) => ({ label, value }));
        const pdf = r.source && /\.pdf($|\?)/i.test(r.source) ? r.source : null;
        const ins = await db.query(
          `INSERT INTO supplier_products (supplier_id, model_key, model, name, manufacturer, category, supplier_category, description, part_number,
             fields, specs, source_image_url, datasheet_url, source_url, import_source, official_url, photo_page_url, specs_note)
           VALUES ($1,$2,$3,$4,'HID','access-control',$5,$6,$7,$8,$9,$10,$11,$12,'web',$13,$14,$15)
           ON CONFLICT (supplier_id, model_key) DO NOTHING`,
          [hid.id, modelKey("HID", model), model, r.name, r.category, r.description, r.part ?? null, JSON.stringify(columnsFromSpecs(specs)),
            JSON.stringify(specs), r.photo ?? null, pdf, r.source ?? null, OFFICIAL + r.slug, r.photo ? (r.photoPage ?? r.source ?? null) : null, r.note ?? null]
        );
        added += ins.rowCount ?? 0;
      }
      await db.query(`UPDATE device_suppliers SET method = 'off', sync_queued_at = NULL WHERE id = $1`, [hid.id]);
      await db.query("COMMIT");
      console.log(`${LOG} HID readers imported from the web: ${added} new; HID's sync is Off`);
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  }
  // Photos are copied into the app's storage (politely, one site at a time); one that failed is tried
  // again at the next start, while the model still waits on the list.
  const todo = (await pool.query(
    `SELECT id, source_image_url FROM supplier_products
     WHERE supplier_id = $1 AND import_source = 'web' AND status = 'new' AND image_url IS NULL AND source_image_url IS NOT NULL`,
    [hid.id]
  )).rows as { id: string; source_image_url: string }[];
  let copied = 0;
  for (const p of todo) {
    try {
      const image = await storePhoto(p.source_image_url);
      if (!image) continue;
      await pool.query(`UPDATE supplier_products SET image_url = $2, photo_source = 'page' WHERE id = $1`, [p.id, image]);
      copied++;
    } catch (err) {
      console.error(`${LOG} HID photo not copied (${p.source_image_url}):`, err instanceof Error ? err.message : err);
    }
  }
  if (todo.length) console.log(`${LOG} HID photos copied: ${copied} of ${todo.length}`);
}
