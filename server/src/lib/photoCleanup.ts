import fs from "fs";
import path from "path";
import pool from "../db";
import { cutOutStored, cutUrlOf, photoName } from "./photoBackground";
import { photoDir, storePhoto } from "./supplierSync";

const LOG = "[eest-068]";
const KEY = "eest068_photo_cutouts_redone";

// A photo an admin gave as a web link, copied into the app's storage with its plain background taken out
// (like a synced photo). The link stays as it is if the photo can't be read.
export async function localPhoto(url: string): Promise<string> {
  if (!/^https?:\/\//.test(url)) return url;
  try { return (await storePhoto(url)) ?? url; } catch (err) {
    console.error(`${LOG} photo not copied (${url}):`, err instanceof Error ? err.message : err);
    return url;
  }
}

// Once (EEST-068): every current device photo, in the library and in New from suppliers, is cut out
// again from its original (never from an earlier cut-out). A device whose admin chose "Use original
// photo" keeps the original. The earlier cut-outs (<name>.cut.png) and their markers are removed.
// Counts: cut cleanly, kept original by reason, and how many changed since the last run.
export async function redoPhotoCutouts(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rowCount) return;
  const dir = photoDir();
  const urls = (await pool.query(`SELECT image_url FROM devices WHERE image_url IS NOT NULL UNION SELECT image_url FROM supplier_products WHERE image_url IS NOT NULL`)).rows.map((r) => r.image_url as string);
  const names = [...new Set(urls.map(photoName).filter((x): x is string => !!x))];
  const notStored = urls.filter((u) => !photoName(u)).length;
  const kept: Record<string, number> = {};
  let cut = 0, missing = 0, cutToKept = 0, keptToCut = 0, redrawn = 0;
  for (const name of names) {
    const oldCut = path.join(dir, `${name}.cut.png`), oldNone = path.join(dir, `${name}.nocut`);
    const before = fs.existsSync(oldCut) ? "cut" : fs.existsSync(oldNone) ? "kept" : null;
    const r = await cutOutStored(dir, `/uploads/device-library/${name}.webp`, true);
    if (!r.status) { missing++; continue; }
    if (r.status === "cut") cut++; else kept[r.reason!] = (kept[r.reason!] ?? 0) + 1;
    if (before === "cut" && r.status === "kept") cutToKept++;
    else if (before === "kept" && r.status === "cut") keptToCut++;
    else if (before === "cut" && r.status === "cut") redrawn++;
    const original = `/uploads/device-library/${name}.webp`, now = r.status === "cut" ? cutUrlOf(name) : original;
    const any = [original, `/uploads/device-library/${name}.cut.png`, cutUrlOf(name)];
    await pool.query(`UPDATE devices SET image_url = CASE WHEN photo_original THEN $2 ELSE $3 END WHERE image_url = ANY($1)`, [any, original, now]);
    await pool.query(`UPDATE supplier_products SET image_url = $2 WHERE image_url = ANY($1)`, [any, now]);
    for (const f of [oldCut, oldNone]) if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  const counts = { photos: names.length, cutCleanly: cut, keptOriginal: kept, originalMissing: missing, notStoredWebLinks: notStored,
    changedSinceLastRun: { cutToKeptOriginal: cutToKept, keptOriginalToCut: keptToCut, cutRedrawnFromOriginal: redrawn } };
  await pool.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ($1, $2, 'System') ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(counts)]);
  const keptText = Object.entries(kept).map(([k, v]) => `${v} × ${k}`).join("; ") || "none";
  console.log(`${LOG} device photos redone from originals: ${cut} cut cleanly; kept original: ${keptText}. Since the last run: ${cutToKept} cut → original, ${keptToCut} original → cut, ${redrawn} cut-outs redrawn.${missing ? ` ${missing} originals missing.` : ""}`);
}
