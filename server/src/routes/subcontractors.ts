import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { signFileUrl, toStoredFileUrl } from "../lib/uploads";
import { notifyContractorAddedToProject, portalUrl } from "../lib/portal";

const withSignedDocs = (row: any) => ({ ...row, documents: (row.documents || []).map((d: any) => ({ ...d, fileUrl: signFileUrl(d.fileUrl, d.filename) })) });

const mapAsk = (a: any) => ({
  id: a.id, title: a.title, note: a.note || "", requestedBy: a.requested_by || null, requestedAt: a.created_at, fulfilledAt: a.fulfilled_at || null,
  document: a.file_url ? { filename: a.filename, fileUrl: signFileUrl(a.file_url, a.filename) } : null,
});

const router = Router();
router.param("projectId", requireProjectAccess());
router.param("subId", requireProjectAccess(async (req) => {
  const result = await pool.query(`SELECT project_id FROM subcontractors WHERE id::text = $1`, [req.params.subId]);
  return result.rows[0]?.project_id;
}));

// GET /api/subcontractors/public/:token — the retired share link (F25): access moved to the portal.
router.get("/public/:token", (_req: Request, res: Response) => {
  res.status(410).json({ error: "Access has moved to the E-Tech portal", portalUrl: `${portalUrl()}/portal/login` });
});

// GET /api/subcontractors/:projectId
router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const result = await pool.query(
      `SELECT s.id, s.project_id AS "projectId", s.name, s.trade, s.email,
              s.contractor_company_id AS "contractorCompanyId", (SELECT name FROM contractor_companies k WHERE k.id = s.contractor_company_id) AS "contractorCompanyName", s.created_at AS "createdAt",
              COALESCE(json_agg(json_build_object(
                'id', sd.id,
                'filename', sd.filename,
                'fileUrl', sd.file_url,
                'uploadedBy', sd.uploaded_by,
                'createdAt', sd.created_at
              ) ORDER BY sd.created_at DESC) FILTER (WHERE sd.id IS NOT NULL), '[]') AS documents
       FROM subcontractors s
       LEFT JOIN subcontractor_documents sd ON sd.subcontractor_id = s.id
       WHERE s.project_id = $1
       GROUP BY s.id
       ORDER BY s.name`,
      [projectId]
    );
    // Paperwork asked of each one through the portal (open first, then the latest answered).
    const asks = (await pool.query(
      `SELECT r.id, r.subcontractor_id, r.title, r.note, r.requested_by, r.created_at, r.fulfilled_at, d.filename, d.file_url
       FROM contractor_paperwork_requests r LEFT JOIN documents d ON d.id = r.document_id
       WHERE r.project_id = $1 ORDER BY (r.fulfilled_at IS NOT NULL), r.created_at DESC`, [projectId]
    )).rows;
    res.json(result.rows.map((row) => ({
      ...withSignedDocs(row),
      paperworkRequests: asks.filter((a) => a.subcontractor_id === row.id).map(mapAsk),
    })));
  } catch (err) {
    console.error("GET /subcontractors/:projectId error:", err);
    res.status(500).json({ error: "Failed to fetch subcontractors" });
  }
});

// POST /api/subcontractors/:projectId
router.post("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const { name, trade, email } = req.body;
    // Linking a contractor company gives its portal users access, so only an admin may set it.
    const companyId = !isTech(req) && typeof req.body.contractorCompanyId === "string" && req.body.contractorCompanyId ? req.body.contractorCompanyId : null;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "name is required" });
    }
    const result = await pool.query(
      `INSERT INTO subcontractors (project_id, name, trade, email, contractor_company_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, project_id AS "projectId", name, trade, email, contractor_company_id AS "contractorCompanyId", created_at AS "createdAt", '[]'::jsonb AS documents`,
      [projectId, name.trim(), trade || null, email || null, companyId]
    );
    // The company is emailed "You've been added to <project>" (once per project; Item D).
    if (companyId) await notifyContractorAddedToProject(projectId, companyId).catch((e) => console.error("[portal] Added-to-project email failed:", e));
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error("POST /subcontractors/:projectId error:", err);
    res.status(500).json({ error: "Failed to add subcontractor" });
  }
});

// PATCH /api/subcontractors/:subId { contractorCompanyId } — which contractor company this row is
// (admin). That company's portal users then see the project, its devices and tasks assigned to
// this row (F25).
router.patch("/:subId", requireAdmin, async (req: Request, res: Response) => {
  try {
    const companyId = req.body?.contractorCompanyId;
    if (companyId !== null && typeof companyId !== "string") return res.status(400).json({ error: "contractorCompanyId must be an id or null" });
    const result = await pool.query(
      `UPDATE subcontractors SET contractor_company_id = $2 WHERE id = $1
       RETURNING id, project_id, contractor_company_id AS "contractorCompanyId", (SELECT name FROM contractor_companies WHERE id = $2) AS "contractorCompanyName"`,
      [req.params.subId, companyId || null]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Subcontractor not found" });
    const { project_id: projectId, ...linked } = result.rows[0];
    if (companyId) await notifyContractorAddedToProject(projectId, companyId).catch((e) => console.error("[portal] Added-to-project email failed:", e));
    result.rows[0] = linked;
    res.json(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === "23503") return res.status(400).json({ error: "Unknown contractor company" });
    console.error("PATCH /subcontractors/:subId error:", err);
    res.status(500).json({ error: "Failed to save" });
  }
});

// DELETE /api/subcontractors/:subId
router.delete("/:subId", async (req: Request, res: Response) => {
  try {
    const { subId } = req.params;
    await pool.query(`DELETE FROM subcontractors WHERE id = $1`, [subId]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /subcontractors/:subId error:", err);
    res.status(500).json({ error: "Failed to delete subcontractor" });
  }
});

// POST /api/subcontractors/:subId/documents
router.post("/:subId/documents", async (req: Request, res: Response) => {
  try {
    const { subId } = req.params;
    const { filename, fileUrl } = req.body;
    if (!filename || !fileUrl) {
      return res.status(400).json({ error: "filename and fileUrl are required" });
    }
    const result = await pool.query(
      `INSERT INTO subcontractor_documents (subcontractor_id, filename, file_url, uploaded_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, filename, file_url AS "fileUrl", uploaded_by AS "uploadedBy", created_at AS "createdAt"`,
      [subId, filename, toStoredFileUrl(fileUrl), sessionUserName(req)]
    );
    res.status(201).json({ ...result.rows[0], fileUrl: signFileUrl(result.rows[0].fileUrl) });
  } catch (err) {
    console.error("POST /subcontractors/:subId/documents error:", err);
    res.status(500).json({ error: "Failed to upload document" });
  }
});

// POST /api/subcontractors/:subId/paperwork-requests { title, note? } — ask this contractor for
// paperwork (Item C). It shows under "Needs you" in their portal until they upload against it.
router.post("/:subId/paperwork-requests", async (req: Request, res: Response) => {
  try {
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 200) : "";
    const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
    if (!title) return res.status(400).json({ error: "Say what paperwork you need" });
    const sub = (await pool.query(`SELECT id, project_id, name, contractor_company_id FROM subcontractors WHERE id = $1`, [req.params.subId])).rows[0];
    if (!sub) return res.status(404).json({ error: "Subcontractor not found" });
    if (!sub.contractor_company_id) return res.status(400).json({ error: "Link this subcontractor to a portal company first, so they can see the request" });
    const row = (await pool.query(
      `INSERT INTO contractor_paperwork_requests (project_id, subcontractor_id, title, note, requested_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [sub.project_id, sub.id, title, note || null, sessionUserName(req)]
    )).rows[0];
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Paperwork requested', $2, $3, $4)`,
      [sub.project_id, `Asked ${sub.name} for "${title}"`, sessionUserName(req), (req as any).user?.email || null]);
    res.status(201).json(mapAsk(row));
  } catch (err) {
    console.error("POST /subcontractors/:subId/paperwork-requests error:", err);
    res.status(500).json({ error: "Failed to send the request" });
  }
});

// DELETE /api/subcontractors/:subId/paperwork-requests/:requestId — withdraw an open request.
router.delete("/:subId/paperwork-requests/:requestId", async (req: Request, res: Response) => {
  try {
    const r = (await pool.query(`DELETE FROM contractor_paperwork_requests WHERE id::text = $1 AND subcontractor_id = $2 AND fulfilled_at IS NULL RETURNING project_id, title`, [req.params.requestId, req.params.subId])).rows[0];
    if (!r) return res.status(404).json({ error: "Request not found, or already answered" });
    await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Paperwork requested', $2, $3, $4)`,
      [r.project_id, `Withdrew the request for "${r.title}"`, sessionUserName(req), (req as any).user?.email || null]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /subcontractors/:subId/paperwork-requests/:requestId error:", err);
    res.status(500).json({ error: "Failed to withdraw the request" });
  }
});

export default router;
