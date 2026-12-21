import pool from "../db";
import { isCutOut, originalOf } from "./photoBackground";
import { storePhoto } from "./supplierSync";

const LOG = "[eest-069]";
const KEY = "eest069_original_photos";

// A photo an admin gave as a web link, copied into the app's storage (like a synced photo). The link
// stays as it is if the photo can't be read.
export async function localPhoto(url: string): Promise<string> {
  if (!/^https?:\/\//.test(url)) return url;
  try { return (await storePhoto(url)) ?? url; } catch (err) {
    console.error(`${LOG} photo not copied (${url}):`, err instanceof Error ? err.message : err);
    return url;
  }
}

// Once (EEST-069): every device photo, in the library and in New from suppliers, goes back to the
// original as stored (<name>.webp) instead of its background-removed copy. The copies' files stay on disk.
export async function useOriginalPhotos(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rowCount) return;
  let devices = 0, products = 0;
  for (const table of ["devices", "supplier_products"]) {
    const rows = (await pool.query(`SELECT DISTINCT image_url FROM ${table} WHERE image_url ~ '\\.cut(v2)?\\.png'`)).rows.map((r) => r.image_url as string);
    for (const url of rows.filter(isCutOut)) {
      const n = (await pool.query(`UPDATE ${table} SET image_url = $2 WHERE image_url = $1`, [url, originalOf(url)])).rowCount ?? 0;
      if (table === "devices") devices += n; else products += n;
    }
  }
  await pool.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ($1, $2, 'System') ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify({ devices, newFromSuppliers: products })]);
  console.log(`${LOG} device photos back to originals: ${devices} in the library, ${products} in New from suppliers.`);
}
