// Copies the files on the upload volume into SharePoint (F28):
//   npm run sharepoint:migrate            copy everything not copied yet
//   npm run sharepoint:migrate -- --dry-run   list what would be copied, change nothing
//
// Each file goes to its project's folder (Operations Center/Clients/<client>/<project>/Photos or
// Documents), inventory photos to Operations Center/Inventory, generated files to Operations
// Center/Reports, and anything else to Operations Center/Unfiled. stored_files then points the
// file's stored URL at the drive item, so the app serves it from SharePoint; every reference in
// the database stays as it is. Safe to re-run: files already copied are skipped. The volume files
// are left in place.
import fs from "fs";
import path from "path";
import pool, { initDB } from "../db";
import { UPLOAD_ROOT } from "../lib/uploads";
import { copyToSharePoint, folderFor, isSharePointConfigured, sharePointName } from "../lib/storage";

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function targetFor(rel: string): Promise<{ folder: string; name?: string }> {
  const url = `/uploads/${rel}`;
  const doc = (await pool.query(`SELECT project_id, kind, filename FROM documents WHERE file_url = $1 ORDER BY created_at LIMIT 1`, [url])).rows[0];
  if (doc?.project_id) {
    const name = doc.filename ? sharePointName(doc.filename, rel) : undefined;
    return { folder: await folderFor({ projectId: doc.project_id, folder: doc.kind === "photo" ? "Photos" : "Documents" }), name };
  }
  const device = (await pool.query(
    `SELECT z.project_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE d.installed_photos @> $1::jsonb LIMIT 1`, [JSON.stringify([url])]
  )).rows[0];
  if (device) return { folder: await folderFor({ projectId: device.project_id, folder: "Photos" }) };
  if (rel.startsWith("inventory/")) return { folder: await folderFor({ companyFolder: "Inventory" }) };
  if (rel.startsWith("reports/")) return { folder: await folderFor({ companyFolder: "Reports" }) };
  return { folder: await folderFor({ companyFolder: "Unfiled" }) };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  if (!isSharePointConfigured()) {
    throw new Error("SharePoint isn't configured: set SHAREPOINT_SITE_ID, SHAREPOINT_DRIVE_ID, MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET.");
  }
  await initDB();
  const files = walk(UPLOAD_ROOT).map((full) => path.relative(UPLOAD_ROOT, full).split(path.sep).join("/"));
  const done = new Set((await pool.query(`SELECT rel FROM stored_files`)).rows.map((r) => r.rel));
  const todo = files.filter((rel) => !done.has(rel));
  console.log(`${files.length} files on the volume, ${files.length - todo.length} already in SharePoint, ${todo.length} to copy${dryRun ? " (dry run)" : ""}.`);
  let copied = 0, failed = 0;
  for (const rel of todo) {
    const target = await targetFor(rel);
    if (dryRun) { console.log(`  ${rel} → ${target.folder}/`); continue; }
    try {
      if (await copyToSharePoint(`/uploads/${rel}`, target.folder, target.name)) copied++;
      if (copied % 25 === 0 && copied > 0) console.log(`  ${copied} copied…`);
    } catch (err) {
      failed++;
      console.error(`  Failed: ${rel}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!dryRun) console.log(`Copied ${copied}. Failed ${failed}${failed ? " (re-run to retry them)" : ""}. Volume files were left in place.`);
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
