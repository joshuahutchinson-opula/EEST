import { Router, Request, Response } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import pool from "../db";
import { DOCUMENTS_DIR, resolveUploadPath, signFileUrl } from "../lib/uploads";
import { requireProjectAccess, sessionUserName } from "../lib/roles";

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
      "SELECT * FROM documents WHERE project_id = $1 AND kind <> 'photo' ORDER BY created_at DESC",
      [projectId]
    );
    res.json(result.rows.map(row => ({
      id: row.id, projectId: row.project_id, filename: row.filename,
      fileUrl: signFileUrl(row.file_url), fileType: row.file_type, fileSize: row.file_size,
      uploadedBy: row.uploaded_by, createdAt: row.created_at,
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
    const result = await pool.query(
      `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [projectId, req.file.originalname, fileUrl, req.file.mimetype, req.file.size, sessionUserName(req), kind]
    );
    const row = result.rows[0];
    res.status(201).json({
      id: row.id, projectId: row.project_id, filename: row.filename,
      fileUrl: signFileUrl(row.file_url), fileType: row.file_type, fileSize: row.file_size,
      uploadedBy: row.uploaded_by, createdAt: row.created_at,
    });
  } catch (err) {
    console.error("POST /documents/:projectId error:", err);
    res.status(500).json({ error: "Failed to upload document" });
  }
});

// DELETE /api/documents/:projectId/:id
router.delete("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await pool.query("SELECT file_url FROM documents WHERE id = $1 AND project_id = $2", [id, req.params.projectId]);
    if (result.rows.length === 0) return res.status(404).json({ error: "Document not found" });
    const filePath = resolveUploadPath(result.rows[0].file_url);
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    await pool.query("DELETE FROM documents WHERE id = $1", [id]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /documents/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to delete document" });
  }
});

export default router;