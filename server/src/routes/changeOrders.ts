import { contentDisposition, projectNaming } from "../lib/contentDisposition";
import { buildFileName } from "../lib/fileNames";
import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { buildChangeOrderDocx } from "../lib/docxDocuments";
import { projectClientLogo } from "../lib/clientLogos";
import { logProjectAudit } from "../lib/audit";
import { sendApprovalRequest } from "../lib/clientReminders";
import { documentUpload } from "./documents";
import { deleteStoredFile, storeUpload } from "../lib/storage";
import { coFolder, looksPriced, mapCoDoc } from "../lib/changeOrderFiles";

const router = Router();
router.param("projectId", requireProjectAccess());

const STATUSES = new Set(["draft", "submitted", "approved", "rejected"]);

// A change order for the Change orders sub-tab. Money (the cost, whether the client is shown it, and
// what the client saw when deciding) is for admins only. orders: purchase orders made from it (EEST-020).
const ORDERS_SQL = `(SELECT COALESCE(json_agg(json_build_object('id', po.id, 'poNumber', po.po_number, 'supplier', po.supplier) ORDER BY po.created_at), '[]') FROM purchase_orders po WHERE po.change_order_id = co.id) AS orders`;
function mapCO(row: any, tech: boolean) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    ...(tech ? {} : {
      costImpact: Number(row.cost_impact),
      showCostToClient: row.show_cost_to_client === true,
      ...(row.client_cost_shown === true || row.client_cost_shown === false ? { clientSaw: row.client_cost_shown ? Number(row.client_cost_seen) : null } : {}),
    }),
    status: row.status,
    submittedAt: row.submitted_at || undefined,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    orders: Array.isArray(row.orders) ? row.orders : [],
  };
}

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
      `SELECT co.*, ${ORDERS_SQL} FROM change_orders co WHERE co.project_id = $1 ORDER BY co.created_at DESC`,
      [projectId]
    );
    res.json(
      result.rows.map((row) => (mapCO(row, tech)))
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
    res.status(201).json(mapCO(row, tech));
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
    const { title, description, costImpact, status, showCostToClient } = req.body;
    // Approving/rejecting/submitting a change order is an admin decision, as is showing its cost to the client.
    if (tech && (status !== undefined || showCostToClient !== undefined)) return res.status(403).json({ error: "Forbidden for this role" });
    if (showCostToClient !== undefined && typeof showCostToClient !== "boolean") return res.status(400).json({ error: "showCostToClient must be true or false" });
    if (status !== undefined && status !== null && !STATUSES.has(status)) return res.status(400).json({ error: "Unknown status" });
    const before = (await pool.query(`SELECT status, show_cost_to_client FROM change_orders WHERE id = $1 AND project_id = $2`, [id, req.params.projectId])).rows[0];
    // Sending it to the client (again) starts the waiting clock and its reminders afresh (EEST-007).
    const result = await pool.query(
      `UPDATE change_orders SET
         title = COALESCE($2, title),
         description = COALESCE($3, description),
         cost_impact = COALESCE($4, cost_impact),
         status = COALESCE($5::text, status),
         show_cost_to_client = COALESCE($7::boolean, show_cost_to_client),
         submitted_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NOW() ELSE submitted_at END,
         reminder_3_sent_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NULL ELSE reminder_3_sent_at END,
         reminder_7_sent_at = CASE WHEN $5::text = 'submitted' AND status <> 'submitted' THEN NULL ELSE reminder_7_sent_at END,
         updated_at = NOW()
       WHERE id = $1 AND project_id = $6 RETURNING *, ${ORDERS_SQL.replace(/co\.id/g, "change_orders.id")}`,
      [id, title, description, tech ? undefined : costImpact, status, req.params.projectId, showCostToClient ?? null]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Change order not found" });
    const row = result.rows[0];
    if (before && typeof showCostToClient === "boolean" && before.show_cost_to_client !== row.show_cost_to_client) {
      await logProjectAudit(req, req.params.projectId, "Change order cost shown", `The cost of change order "${row.title}" is ${row.show_cost_to_client ? "now shown" : "no longer shown"} to the client in CAMS.`);
    }
    if (before && before.status !== row.status && row.status === "submitted") {
      await logProjectAudit(req, req.params.projectId, "Change order sent to client", `Change order "${row.title}" was sent to the client for approval.`);
      void sendApprovalRequest(row.id);
    }
    res.json(mapCO(row, tech));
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
    const shared = (await pool.query(`SELECT filename FROM documents WHERE change_order_id = $1 AND shared_with_client ORDER BY created_at`, [row.id])).rows.map((d) => d.filename as string);
    const buffer = await buildChangeOrderDocx({
      attachments: shared,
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
    const naming = await projectNaming(projectId);
    const filename = buildFileName({ client: naming.client, what: "Change order", subject: row.title, ext: "docx" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", contentDisposition(filename));
    res.send(buffer);
  } catch (err) {
    console.error("GET /change-orders/:projectId/:id/docx error:", err);
    res.status(500).json({ error: "Failed to generate change order document" });
  }
});

// ---- Documents on a change order (EEST-020) ----
async function coOf(req: Request, res: Response) {
  const co = (await pool.query(`SELECT id, title, project_id FROM change_orders WHERE id::text = $1 AND project_id = $2`, [req.params.id, req.params.projectId])).rows[0];
  if (!co) res.status(404).json({ error: "Change order not found" });
  return co || null;
}
// GET — admins see every file; techs don't see files marked "Has prices".
router.get("/:projectId/:id/documents", async (req: Request, res: Response) => {
  try {
    const co = await coOf(req, res);
    if (!co) return;
    const rows = (await pool.query(`SELECT * FROM documents WHERE change_order_id = $1${isTech(req) ? " AND NOT has_prices" : ""} ORDER BY created_at DESC`, [co.id])).rows;
    res.json(rows.map(mapCoDoc));
  } catch (err) {
    console.error("GET /change-orders/:projectId/:id/documents error:", err);
    res.status(500).json({ error: "Failed to load the documents" });
  }
});
// POST (multipart "files") — admins and techs. Not shared with the client; quotes marked "Has prices".
router.post("/:projectId/:id/documents", documentUpload.array("files", 20), async (req: Request, res: Response) => {
  try {
    const co = await coOf(req, res);
    if (!co) return;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) return res.status(400).json({ error: "No file provided" });
    const out = [];
    for (const f of files) {
      const fileUrl = `/uploads/documents/${f.filename}`;
      await storeUpload(fileUrl, { projectId: co.project_id, subPath: coFolder(co.title) }, f.originalname);
      const doc = (await pool.query(
        `INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, change_order_id, shared_with_client, has_prices) VALUES ($1, $2, $3, $4, $5, $6, 'change_order', $7, FALSE, $8) RETURNING *`,
        [co.project_id, f.originalname, fileUrl, f.mimetype, f.size, sessionUserName(req), co.id, looksPriced(f.originalname)]
      )).rows[0];
      out.push(mapCoDoc(doc));
    }
    await logProjectAudit(req, co.project_id, "Change Order Document", `${files.map((f) => f.originalname).join(", ")} added to change order "${co.title}"`);
    res.status(201).json(isTech(req) ? out.filter((d) => !d.hasPrices) : out);
  } catch (err) {
    console.error("POST /change-orders/:projectId/:id/documents error:", err);
    res.status(500).json({ error: "Failed to upload the documents" });
  }
});
// PATCH { sharedWithClient?, hasPrices? } — admins.
router.patch("/:projectId/:id/documents/:docId", requireAdmin, async (req: Request, res: Response) => {
  try {
    const co = await coOf(req, res);
    if (!co) return;
    const { sharedWithClient, hasPrices } = req.body || {};
    if ((sharedWithClient !== undefined && typeof sharedWithClient !== "boolean") || (hasPrices !== undefined && typeof hasPrices !== "boolean")) return res.status(400).json({ error: "Switches must be true or false" });
    const doc = (await pool.query(
      `UPDATE documents SET shared_with_client = COALESCE($3, shared_with_client), has_prices = COALESCE($4, has_prices) WHERE id::text = $1 AND change_order_id = $2 RETURNING *`,
      [req.params.docId, co.id, sharedWithClient ?? null, hasPrices ?? null]
    )).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    if (typeof sharedWithClient === "boolean") await logProjectAudit(req, co.project_id, "Change Order Document", `${doc.filename} on change order "${co.title}" ${sharedWithClient ? "shared with" : "no longer shared with"} the client`);
    res.json(mapCoDoc(doc));
  } catch (err) {
    console.error("PATCH /change-orders/:projectId/:id/documents/:docId error:", err);
    res.status(500).json({ error: "Failed to update the document" });
  }
});
// DELETE — admins.
router.delete("/:projectId/:id/documents/:docId", requireAdmin, async (req: Request, res: Response) => {
  try {
    const co = await coOf(req, res);
    if (!co) return;
    const doc = (await pool.query(`DELETE FROM documents WHERE id::text = $1 AND change_order_id = $2 RETURNING file_url, filename`, [req.params.docId, co.id])).rows[0];
    if (!doc) return res.status(404).json({ error: "Document not found" });
    await deleteStoredFile(doc.file_url).catch(() => {});
    await logProjectAudit(req, co.project_id, "Change Order Document", `${doc.filename} removed from change order "${co.title}"`);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /change-orders/:projectId/:id/documents/:docId error:", err);
    res.status(500).json({ error: "Failed to remove the document" });
  }
});

// DELETE /api/change-orders/:projectId/:id
router.delete("/:projectId/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    // Its documents go with it (EEST-020).
    const files = (await pool.query(`SELECT d.file_url FROM documents d JOIN change_orders co ON co.id = d.change_order_id WHERE co.id::text = $1 AND co.project_id = $2`, [id, req.params.projectId])).rows;
    for (const f of files) await deleteStoredFile(f.file_url).catch(() => {});
    await pool.query("DELETE FROM change_orders WHERE id = $1 AND project_id = $2", [id, req.params.projectId]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /change-orders/:projectId/:id error:", err);
    res.status(500).json({ error: "Failed to delete change order" });
  }
});

export default router;