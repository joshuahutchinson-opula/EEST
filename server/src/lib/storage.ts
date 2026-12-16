import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Readable } from "stream";
import type { Response } from "express";
import pool from "../db";
import { graph, graphFetch, isGraphConfigured } from "./graph";
import { UPLOAD_ROOT, resolveUploadPath, toStoredFileUrl } from "./uploads";

// File storage (F28). Files keep their stored "/uploads/<rel>" URLs everywhere in the database,
// and are always served through the app's signed /api/files URLs. When SharePoint is configured
// (SHAREPOINT_SITE_ID and SHAREPOINT_DRIVE_ID, with the app-only Graph token) new files go to the
// document library and stored_files maps the URL to the drive item; otherwise, or if SharePoint
// refuses a file, they stay on the volume exactly as before.

export type ProjectFolder = "Photos" | "Documents" | "Procurement" | "Reports" | "Close-out";
export const PROJECT_FOLDERS: ProjectFolder[] = ["Photos", "Documents", "Procurement", "Reports", "Close-out"];
const ROOT = "Operations Center";

const driveId = () => process.env.SHAREPOINT_DRIVE_ID || "";
export function isSharePointConfigured(): boolean {
  return Boolean(process.env.SHAREPOINT_SITE_ID && driveId() && isGraphConfigured());
}

// SharePoint doesn't allow these in names, or names ending in a dot or space.
export const safeName = (s: string) => String(s || "").replace(/["*:<>?/\\|#%~&{}]/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 120) || "Unnamed";

// "Operations Center/Clients/<code – name>/<project name>" for a project.
export async function projectFolderPath(projectId: string): Promise<string | null> {
  const p = (await pool.query(
    `SELECT p.name, p.client, c.name AS client_name, c.code FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id::text = $1`,
    [projectId]
  )).rows[0];
  if (!p) return null;
  const clientName = p.client_name || p.client || "No client";
  const client = p.code ? `${p.code} – ${clientName}` : clientName;
  return [ROOT, "Clients", safeName(client), safeName(p.name)].join("/");
}

// subPath (EEST-020): folders under the project folder instead of one of PROJECT_FOLDERS, e.g.
// ["Change orders", "<change order title>"].
export async function folderFor(target: { projectId?: string | null; folder?: ProjectFolder; companyFolder?: string; subPath?: string[] }): Promise<string> {
  if (target.projectId) {
    const base = await projectFolderPath(target.projectId);
    if (base && target.subPath?.length) return [base, ...target.subPath.map(safeName)].join("/");
    if (base) return `${base}/${target.folder || "Documents"}`;
  }
  return `${ROOT}/${target.companyFolder || "Reports"}`;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

// Uploads a buffer to <folder>/<name>. Small files in one request; larger ones in an upload session.
async function uploadToDrive(folder: string, name: string, data: Buffer): Promise<{ id: string; webUrl: string }> {
  const target = `/drives/${driveId()}/root:/${encodePath(`${folder}/${name}`)}`;
  if (data.length <= 4 * 1024 * 1024) {
    const res = await graphFetch("PUT", `${target}:/content?@microsoft.graph.conflictBehavior=rename`, new Uint8Array(data), { "Content-Type": "application/octet-stream" });
    const item: any = await res.json();
    return { id: item.id, webUrl: item.webUrl };
  }
  const session = await graph<{ uploadUrl: string }>("POST", `${target}:/createUploadSession`, { item: { "@microsoft.graph.conflictBehavior": "rename" } });
  const CHUNK = 5 * 1024 * 1024; // a multiple of 320 KiB, as Graph requires
  let item: any = null;
  for (let start = 0; start < data.length; start += CHUNK) {
    const end = Math.min(start + CHUNK, data.length);
    const res = await graphFetch("PUT", session.uploadUrl, new Uint8Array(data.subarray(start, end)), {
      "Content-Length": String(end - start), "Content-Range": `bytes ${start}-${end - 1}/${data.length}`,
    }, false);
    if (res.status === 200 || res.status === 201) item = await res.json();
  }
  if (!item?.id) throw new Error("SharePoint didn't confirm the upload");
  return { id: item.id, webUrl: item.webUrl };
}

// Copies the volume file behind a stored URL into SharePoint and records it. Returns true when the
// file is now in SharePoint. The caller decides whether to remove the volume copy.
export async function copyToSharePoint(storedUrl: string, folder: string, name?: string): Promise<boolean> {
  const rel = relOf(storedUrl);
  const local = resolveUploadPath(storedUrl);
  if (!rel || !local || !fs.existsSync(local)) return false;
  const item = await uploadToDrive(folder, safeName(name || path.basename(local)), fs.readFileSync(local));
  await pool.query(
    `INSERT INTO stored_files (rel, drive_id, item_id, web_url, size) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (rel) DO UPDATE SET drive_id = EXCLUDED.drive_id, item_id = EXCLUDED.item_id, web_url = EXCLUDED.web_url, size = EXCLUDED.size`,
    [rel, driveId(), item.id, item.webUrl, fs.statSync(local).size]
  );
  return true;
}

// "Lobby cam (1796689388177-883000913).jpg": the original name, then the unique stored name.
export const sharePointName = (originalName: string, storedPath: string) =>
  `${path.parse(originalName).name} (${path.parse(storedPath).name})${path.extname(storedPath) || path.extname(originalName)}`;

const relOf = (storedUrl: string) => {
  const m = /^\/uploads\/(.+)$/.exec(toStoredFileUrl(storedUrl));
  return m ? m[1] : null;
};

// After an upload lands on the volume (multer): move it to SharePoint when configured. On any
// SharePoint error the file simply stays on the volume.
export async function storeUpload(storedUrl: string, target: { projectId?: string | null; folder?: ProjectFolder; companyFolder?: string; subPath?: string[] }, originalName?: string): Promise<void> {
  if (!isSharePointConfigured()) return;
  try {
    const folder = await folderFor(target);
    const local = resolveUploadPath(storedUrl);
    // Keep the unique stored name so two uploads called "photo.jpg" don't collide, but lead with the original name.
    const name = originalName && local ? sharePointName(originalName, local) : undefined;
    if (await copyToSharePoint(storedUrl, folder, name) && local) fs.unlinkSync(local);
  } catch (err) {
    console.error(`SharePoint upload failed for ${storedUrl}; kept on the volume:`, err instanceof Error ? err.message : err);
  }
}

// Saves a generated file (report, export) and returns its stored URL: in SharePoint when
// configured, otherwise on the volume under reports/.
export async function saveGeneratedFile(data: Buffer, filename: string, target: { projectId?: string | null; folder?: ProjectFolder; companyFolder?: string }): Promise<{ url: string; webUrl: string | null }> {
  const dir = path.join(UPLOAD_ROOT, "reports");
  fs.mkdirSync(dir, { recursive: true });
  const unique = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${path.extname(filename)}`;
  fs.writeFileSync(path.join(dir, unique), data);
  const url = `/uploads/reports/${unique}`;
  if (isSharePointConfigured()) {
    await storeUpload(url, target, filename);
  }
  const row = (await pool.query(`SELECT web_url FROM stored_files WHERE rel = $1`, [`reports/${unique}`])).rows[0];
  return { url, webUrl: row?.web_url ?? null };
}

async function mappedItem(storedUrl: string): Promise<{ drive_id: string; item_id: string } | null> {
  const rel = relOf(storedUrl);
  if (!rel) return null;
  return (await pool.query(`SELECT drive_id, item_id FROM stored_files WHERE rel = $1`, [rel])).rows[0] ?? null;
}

// Streams a stored file to the response. Returns false when there's no such file.
export async function sendStoredFile(storedUrl: string, res: Response): Promise<boolean> {
  const item = await mappedItem(storedUrl);
  if (item) {
    const r = await graphFetch("GET", `/drives/${item.drive_id}/items/${item.item_id}/content`);
    // The Content-Type is set by the caller from the extension, as for volume files.
    const length = r.headers.get("content-length");
    if (length) res.setHeader("Content-Length", length);
    if (!r.body) { res.end(); return true; }
    Readable.fromWeb(r.body as any).pipe(res);
    return true;
  }
  const local = resolveUploadPath(storedUrl);
  if (!local || !fs.existsSync(local)) return false;
  await new Promise<void>((resolve) => res.sendFile(local, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "File not found" });
    resolve();
  }));
  return true;
}

// The file's bytes (for reports that embed photos), or null if it can't be read.
export async function readStoredFile(storedUrl: string): Promise<Buffer | null> {
  try {
    const item = await mappedItem(storedUrl);
    if (item) {
      const r = await graphFetch("GET", `/drives/${item.drive_id}/items/${item.item_id}/content`);
      return Buffer.from(await r.arrayBuffer());
    }
    const local = resolveUploadPath(storedUrl);
    return local && fs.existsSync(local) ? fs.readFileSync(local) : null;
  } catch {
    return null;
  }
}

export async function deleteStoredFile(storedUrl: string): Promise<void> {
  const item = await mappedItem(storedUrl);
  if (item) {
    try { await graphFetch("DELETE", `/drives/${item.drive_id}/items/${item.item_id}`); } catch (err) { console.error("SharePoint delete failed:", err instanceof Error ? err.message : err); }
    await pool.query(`DELETE FROM stored_files WHERE rel = $1`, [relOf(storedUrl)]);
  }
  const local = resolveUploadPath(storedUrl);
  if (local && fs.existsSync(local)) fs.unlinkSync(local);
}

// The project's SharePoint folder (created with its subfolders if needed), for "Open in SharePoint".
export async function projectFolderUrl(projectId: string): Promise<string | null> {
  if (!isSharePointConfigured()) return null;
  const base = await projectFolderPath(projectId);
  if (!base) return null;
  const segments = base.split("/");
  for (let i = 0; i < segments.length + PROJECT_FOLDERS.length; i++) {
    const parent = i < segments.length ? segments.slice(0, i).join("/") : base;
    const name = i < segments.length ? segments[i] : PROJECT_FOLDERS[i - segments.length];
    const parentPath = parent ? `/drives/${driveId()}/root:/${encodePath(parent)}:/children` : `/drives/${driveId()}/root/children`;
    try { await graph("POST", parentPath, { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }); }
    catch (err: any) { if (err?.status !== 409) throw err; }
  }
  const item = await graph<{ webUrl: string }>("GET", `/drives/${driveId()}/root:/${encodePath(base)}`);
  return item.webUrl;
}
