import { contentDisposition } from "../lib/contentDisposition";
import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { buildChangeOrderDocx } from "../lib/docxDocuments";
import { projectClientLogo } from "../lib/clientLogos";
import { logProjectAudit } from "../lib/audit";
import { sendApprovalRequest } from "../lib/clientReminders";

const router = Router();
router.param("projectId", requireProjectAccess());

const STATUSES = new Set(["draft", "submitted", "approved", "rejected"]);

// GET /api/change-orders/:projectId/client-reminders — whether the 3- and 7-day reminders to the
// client are on for this project (EEST-007). PUT { off } turns them off or on (admins).
router.get("/:projectId/client-reminders", async (req: Request, res: Response) => {
  try {
    const row = (await pool.query(`SELECT client_reminders_off FROM projects WHERE id = $1`, [req.params.projectId])).rows[0];
    res.json({ off: row?.client_reminders_off === true });
  } catch (err) {
    console.error("GET /change-orders/:projectId/client-reminders error:", err);
    res.status(500).json({ error: "Failed to load the reminder setting" });
  }
});
router.put("/:projectId/client-reminders", requireAdmin, async (req: Request, res: Response) => {
  try {
    const off = req.body?.off === true;
    await pool.query(`UPDATE projects SET client_reminders_off = $2 WHERE id = $1`, [req.params.projectId, off]);
    await logProjectAudit(req, req.params.projectId, off ? "Client reminders off" : "Client reminders on",
      off ? "Automatic reminders to the client about change orders waiting for approval were turned off." : "Automatic reminders to the client about change orders waiting for approval were turned on.");
    res.json({ off });
  } catch (err) {
    console.error("PUT /change-orders/:projectId/client-reminders error:", err);
    res.status(500).json({ error: "Failed to save the reminder setting" });
  }
});

// GET /api/change-orders/:projectId
router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const tech = isTech(req);
    const result = await pool.query(
      "SELECT * FROM change_orders WHERE project_id = $1 ORDER BY created_at DESC",
      [projectId]
    );
    res.json(
      result.rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        title: row.title,
        description: row.description,
        ...(tech ? {} : { costImpact: Number(row.cost_impact) }),
        status: row.status,
        submittedAt: row.submitted_at || undefined,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }))
    );
  } catch (err) {
    console.error("GET /change-orders/:projectId error:", err);
    res.status(500).json({ error: "Failed to fetch change orders" });
  }
});

// POST /api/change-orders/:projectId
router.post("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const tech = isTech(req);
    const { title, description, costImpact, status } = req.body;
    if (status !== undefined && !STATUSES.has(status)) return res.status(400).json({ error: "Unknown status" });
    const result = await pool.query(
      `INSERT INTO change_orders (project_id, title, description, cost_impact, status, created_by, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'submitted' THEN NOW() END) RETURNING *`,
      [projectId, title, description || null, tech ? 0 : (costImpact || 0), tech ? "draft" : (status || "draft"), sessionUserName(req)]
    );
    const row = result.rows[0];
    if (row.status === "submitted") void sendApprovalRequest(row.id);
    res.status(201).json({
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      description: row.description,
      ...(tech ? {} : { costImpact: Number(row.cost_impact) }),
      status: row.status,
      submittedAt: row.submitted_at || undefined,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  } catch (err) {
    console.error("POST /change-orders/:projectId error:", err);
    res.status(500).json({ error: "Failed to create change order" });
  }
});

// PATCH /api/change-orders/:projectId/:id
router.patch("/:projectId/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tech = isTech(req);
    const { title, description, costImpact, status } = req.body;
    // Approving/rejecting/submitting a change order is an admin decision.
    if (tech && status !== undefined) return res.status(403).json({ error: "Forbidden for this role" });
    if (status !== undefined && status !== null && !STATUSES.has(status)) return res.status(400).json({ error: "Unknown status" });
    const before = (await pool.query(`SELECT status FROM change_orders WHERE id = $1 AND project_id = $2`, [id, req.params.projectId])).rows[0];
    // Sending it to the client (again) starts the waiting clock and its reminders afresh (EEST-007).
    const result = await pool.query(
      `UPDATE change_orders SET
         title = COALESCE($2, title),
         description = COALESCE($3, description),
         cost_impact = COALESCE($4, cost_impact),
         status = COALESCE($5::text, status),
         submitted_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NOW() ELSE submitted_at END,
         reminder_3_sent_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NULL ELSE reminder_3_sent_at END,
         reminder_7_sent_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NULL ELSE reminder_7_sent_at END,
         updated_at = NOW()
       WHERE id = $1 AND project_id = $6 RETURNING *`,
      [id, title, description, tech ? undefined : costImpact, status, req.params.projectId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Change order not found" });
    const row = result.rows[0];
    if (before && before.status !== row.status && row.status === "submitted") {
      await logProjectAudit(req, req.params.projectId, "Change order sent to client", `Change order "${row.title}" was sent to the client for approval.`);
      void sendApprovalRequest(row.id);
    }
    res.json({
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      description: row.description,
      ...(tech ? {} : { costImpact: Number(row.cost_impact) }),
      status: row.status,
      submittedAt: row.submitted_at || undefined,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  } catch (err) {
    console.error("PATCH /change-orders/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to update change order" });
  }
});

// GET /api/change-orders/:projectId/:id/docx — always priced (the client needs the price to
// approve it), so this is the one document type in Phase 6 that stays admin-only end to end.
router.get("/:projectId/:id/docx", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { projectId, id } = req.params;
    const [projectResult, coResult] = await Promise.all([
      pool.query(`SELECT name, client FROM projects WHERE id = $1`, [projectId]),
      pool.query(`SELECT * FROM change_orders WHERE id = $1 AND project_id = $2`, [id, projectId]),
    ]);
    if (projectResult.rows.length === 0 || coResult.rows.length === 0) return res.status(404).json({ error: "Change order not found" });
    const row = coResult.rows[0];
    const buffer = await buildChangeOrderDocx({
      project: projectResult.rows[0],
      clientLogo: await projectClientLogo(projectId),
      changeOrder: {
        id: row.id,
        title: row.title,
        description: row.description,
        costImpact: Number(row.cost_impact),
        status: row.status,
        createdBy: row.created_by,
        createdAt: row.created_at,
      },
    });
    const filename = `${(row.title as string).replace(/\s+/g, "-")}-change-order.docx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", contentDisposition(filename));
    res.send(buffer);
  } catch (err) {
    console.error("GET /change-orders/:projectId/:id/docx error:", err);
    res.status(500).json({ error: "Failed to generate change order document" });
  }
});

// DELETE /api/change-orders/:projectId/:id
router.delete("/:projectId/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await pool.query("DELETE FROM change_orders WHERE id = $1 AND project_id = $2", [id, req.params.projectId]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /change-orders/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to delete change order" });
  }
});

export default router;