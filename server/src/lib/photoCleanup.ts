import pool from "../db";
import { storePhoto, withCutOut } from "./supplierSync";

const LOG = "[eest-067]";
const KEY = "eest067_photo_backgrounds";

// A photo an admin gave as a web link, copied into the app's storage with its plain background taken out
// (like a synced photo). The link stays as it is if the photo can't be read.
export async function localPhoto(url: string): Promise<string> {
  if (!/^https?:\/\//.test(url)) return url;
  try { return (await storePhoto(url)) ?? url; } catch (err) {
    console.error(`${LOG} photo not copied (${url}):`, err instanceof Error ? err.message : err);
    return url;
  }
}

// Once: every current device photo, in the library and in New from suppliers, has its plain background
// taken out. Devices whose admin chose the original photo are left as they are. The counts are logged
// and kept in app_settings.
export async function cleanPhotoBackgrounds(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rowCount) return;
  const urls = (await pool.query(
    `SELECT image_url FROM devices WHERE image_url IS NOT NULL AND NOT photo_original
     UNION SELECT image_url FROM supplier_products WHERE image_url IS NOT NULL`
  )).rows.map((r) => r.image_url as string);
  let cleaned = 0, left = 0, failed = 0;
  for (const url of urls) {
    if (/\.cut\.png$/.test(url)) { cleaned++; continue; }
    // Hand-added web links are copied first; one a second, so no site is hurried.
    const web = /^https?:\/\//.test(url);
    const stored = web ? await localPhoto(url) : url;
    if (web) await new Promise((r) => setTimeout(r, 1000));
    if (stored === url && web) { failed++; continue; }
    const result = web ? stored : await withCutOut(url);
    if (/\.cut\.png$/.test(result)) cleaned++; else left++;
    if (result === url) continue;
    await pool.query(`UPDATE devices SET image_url = $2 WHERE image_url = $1 AND NOT photo_original`, [url, result]);
    await pool.query(`UPDATE supplier_products SET image_url = $2 WHERE image_url = $1`, [url, result]);
  }
  const counts = { photos: urls.length, cleaned, leftAlone: left, notReadable: failed };
  await pool.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ($1, $2, 'System') ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(counts)]);
  console.log(`${LOG} device photo backgrounds: ${cleaned} cleaned, ${left} left alone (busy, photo or gradient background)${failed ? `, ${failed} web links not readable` : ""}.`);
}
