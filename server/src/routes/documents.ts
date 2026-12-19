import { Router, Request, Response } from "express";
import multer from "multer";
import path from "path";
import pool from "../db";
import { deleteStoredFile, storeUpload } from "../lib/storage";
import { DOCUMENTS_DIR, signFileUrl } from "../lib/uploads";
import { requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { logProjectAudit } from "../lib/audit";

const router = Router();
router.param("projectId", requireProjectAccess());

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, DOCUMENTS_DIR),
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  },
});

// Also used by the CAMS integration for as-installed photos, so they are stored the same way.
export const documentUpload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

// GET /api/documents/:projectId
router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const result = await pool.query(
      // The Files tab: photos (kind = 'photo') live on their devices, assets and checklist items instead.
      "SELECT d.*, k.name AS contractor_company_name FROM documents d LEFT JOIN contractor_companies k ON k.id = d.contractor_company_id WHERE d.project_id = $1 AND d.kind NOT IN ('photo', 'order', 'change_order') ORDER BY d.created_at DESC",
      [projectId]
    );
    res.json(result.rows.map(row => ({
      id: row.id, projectId: row.project_id, filename: row.filename,
      fileUrl: signFileUrl(row.file_url, row.filename), fileType: row.file_type, fileSize: row.file_size,
      uploadedBy: row.uploaded_by, createdAt: row.created_at,
      sharedWithClient: row.shared_with_client === true, contractorCompanyName: row.contractor_company_name || undefined,
      // INT-14: only plain project files can go in the handover pack.
      includeInHandover: row.include_in_handover === true, handoverAllowed: row.kind === "file" && !row.purchase_order_id && !row.contractor_company_id && !row.constraint_id && !row.has_prices,
    })));
  } catch (err) {
    console.error("GET /documents/:projectId error:", err);
    res.status(500).json({ error: "Failed to fetch documents" });
  }
});

// POST /api/documents/:projectId
router.post("/:projectId", documentUpload.single("file"), async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    if (!req.file) return res.status(400).json({ error: "No file provided" });
    const fileUrl = `/uploads/documents/${req.file.filename}`;
    // kind "photo": an as-installed, coverage or commissioning photo, kept out of the Files tab.
    const kind = req.body?.kind === "photo" ? "photo" : "file";
    await storeUpload(fileUrl, { projectId, folder: kind === "photo" ? "Photos" : "Documents" }, req.file.originalname);
    const result = await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [projectId, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, sessionUserName(req), kind]
    );
    const row = result.rows[0];
    res.status(201).json({
      id: row.id, projectId: row.project_id, filename: row.filename,
      fileUrl: signFileUrl(row.file_url, row.filename), fileType: row.file_type, fileSize: row.file_size,
      uploadedBy: row.uploaded_by, createdAt: row.created_at,
    });
  } catch (err) {
    console.error("POST /documents/:projectId error:", err);
    res.status(500).json({ error: "Failed to upload document" });
  }
});

// PATCH /api/documents/:projectId/:id { sharedWithClient } — "Share with client": the client's
// portal users see shared documents on the project (F25). Admin only.
// INT-14: { includeInHandover } — "Include in handover": the file goes in the project's Handover
// Pack (a plain project file only: not a contractor's, an order's, a constraint's or one with prices).
router.patch("/:projectId/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (req.body?.includeInHandover !== undefined && req.body?.sharedWithClient === undefined) {
      if (typeof req.body.includeInHandover !== "boolean") return res.status(400).json({ error: "includeInHandover must be true or false" });
      const r = await pool.query(
        `UPDATE documents SET include_in_handover = $3 WHERE id::text = $1 AND project_id = $2 AND kind = 'file' AND purchase_order_id IS NULL AND change_order_id IS NULL
           AND contractor_company_id IS NULL AND constraint_id IS NULL AND NOT COALESCE(has_prices, FALSE) RETURNING id, filename, include_in_handover`,
        [req.params.id, req.params.projectId, req.body.includeInHandover]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "This file can't go in the handover pack" });
      await logProjectAudit(req, req.params.projectId, "Handover pack", `${r.rows[0].filename} ${r.rows[0].include_in_handover ? "included in" : "taken out of"} the handover pack`);
      return res.json({ id: r.rows[0].id, includeInHandover: r.rows[0].include_in_handover });
    }
    if (typeof req.body?.sharedWithClient !== "boolean") return res.status(400).json({ error: "sharedWithClient must be true or false" });
    const result = await pool.query(
      "UPDATE documents SET shared_with_client = $3 WHERE id::text = $1 AND project_id = $2 AND kind NOT IN ('photo', 'change_order') RETURNING id, shared_with_client",
      [req.params.id, req.params.projectId, req.body.sharedWithClient]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Document not found" });
    res.json({ id: result.rows[0].id, sharedWithClient: result.rows[0].shared_with_client });
  } catch (err) {
    console.error("PATCH /documents/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to update document" });
  }
});

// DELETE /api/documents/:projectId/:id
router.delete("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    // Change order documents (EEST-020) are removed from their change order, by an admin.
    const result = await pool.query("SELECT file_url FROM documents WHERE id = $1 AND project_id = $2 AND kind <> 'change_order'", [id, req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Document not found" });
    await deleteStoredFile(result.rows[0].file_url);
    await pool.query("DELETE FROM documents WHERE id = $1", [id]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /documents/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to delete document" });
  }
});

export default router;