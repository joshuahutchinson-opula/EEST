import fs from "fs";
import path from "path";
import crypto from "crypto";
import pool from "../db";
import { storeUpload } from "./storage";
import { DOCUMENTS_DIR, signFileUrl } from "./uploads";

// Change order documents (EEST-020): the revised quote, drawings, site photos, the client's PO.
// Stored in the project's SharePoint folder under "Change orders/<title>". Each is shared with the
// client in CAMS or not (off by default), and a file marked "Has prices" is for admins only (quotes
// are marked by default). The client may attach one file when approving or declining in CAMS.

export const coFolder = (title: string) => ["Change orders", title || "Change order"];

// Quotes and other priced papers default to "Has prices: admins only".
export const looksPriced = (filename: string) => /quot|estimate|pric|invoice|proposal|costing/i.test(filename);

export const mapCoDoc = (d: any) => ({
  id: d.id, filename: d.filename, fileUrl: signFileUrl(d.file_url, d.filename), fileType: d.file_type, fileSize: d.file_size,
  uploadedBy: d.uploaded_by, createdAt: d.created_at, sharedWithClient: d.shared_with_client === true, hasPrices: d.has_prices === true,
});

// What a client in CAMS gets: shared files only, never the stored path.
export const clientCoDoc = (d: any) => ({ id: d.id, filename: d.filename, fileType: d.file_type, fileSize: d.file_size, createdAt: d.created_at });

// The cost the client is shown for a change order: only when an admin switched it on.
export const clientCostOf = (co: { show_cost_to_client?: boolean; cost_impact?: unknown }) => (co.show_cost_to_client ? Number(co.cost_impact) || 0 : null);

// Shared documents of these change orders, by change order id.
export async function sharedCoDocs(coIds: string[]): Promise<Map<string, ReturnType<typeof clientCoDoc>[]>> {
  const m = new Map<string, ReturnType<typeof clientCoDoc>[]>();
  if (!coIds.length) return m;
  const rows = (await pool.query(
    `SELECT id, change_order_id, filename, file_type, file_size, created_at FROM documents WHERE change_order_id = ANY($1::uuid[]) AND shared_with_client ORDER BY created_at`, [coIds]
  )).rows;
  for (const r of rows) m.set(r.change_order_id, [...(m.get(r.change_order_id) || []), clientCoDoc(r)]);
  return m;
}

export class AttachmentError extends Error { constructor(public status: number, message: string) { super(message); } }
export const MAX_CLIENT_ATTACHMENT = 7 * 1024 * 1024;
const ALLOWED_EXT = /\.(pdf|png|jpe?g|gif|webp|heic|docx?|xlsx?|csv|txt)$/i;

// Checks a client's attachment ({ filename, data: base64 }) before the decision is recorded.
export function checkClientAttachment(a: any): { filename: string; buf: Buffer; mimetype: string } | null {
  if (a === undefined || a === null) return null;
  const filename = typeof a?.filename === "string" ? path.basename(a.filename).replace(/[\\/:*?"<>|]/g, "_").replace(/\p{Cc}/gu, "_").slice(0, 150).trim() : "";
  if (!filename || !ALLOWED_EXT.test(filename)) throw new AttachmentError(400, "Attach a PDF, image, Word, Excel or text file");
  if (typeof a?.data !== "string" || !/^[A-Za-z0-9+/=\s]+$/.test(a.data)) throw new AttachmentError(400, "The attachment couldn't be read");
  const buf = Buffer.from(a.data, "base64");
  if (!buf.length) throw new AttachmentError(400, "The attachment is empty");
  if (buf.length > MAX_CLIENT_ATTACHMENT) throw new AttachmentError(400, "Attachments can be at most 7 MB");
  const mimetype = typeof a?.mimetype === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(a.mimetype) ? a.mimetype : "application/octet-stream";
  return { filename, buf, mimetype };
}

// Adds a client's attachment to the change order's documents (shared back to them) and the audit log.
export async function saveClientAttachment(project: { id: string }, coId: string, file: { filename: string; buf: Buffer; mimetype: string }, user: { name: string; email: string }) {
  const co = (await pool.query(`SELECT title FROM change_orders WHERE id::text = $1 AND project_id = $2`, [coId, project.id])).rows[0];
  if (!co) return;
  const stored = `${Date.now()}-${crypto.randomInt(1e9)}${path.extname(file.filename).toLowerCase()}`;
  fs.writeFileSync(path.join(DOCUMENTS_DIR, stored), file.buf);
  const fileUrl = `/uploads/documents/${stored}`;
  await storeUpload(fileUrl, { projectId: project.id, subPath: coFolder(co.title) }, file.filename);
  await pool.query(
    `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, change_order_id, shared_with_client, has_prices) VALUES ($1, $2, $3, $4, $5, $6, 'change_order', $7, TRUE, FALSE)`,
    [project.id, file.filename, fileUrl, file.mimetype, file.buf.length, `${user.name} (via CAMS)`, coId]
  );
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Change Order Document', $2, $3, $4)`,
    [project.id, `${user.name} attached ${file.filename} via CAMS to change order "${co.title}"`, `${user.name} (via CAMS)`, user.email]);
}
