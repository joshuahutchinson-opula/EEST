import { Router, Request, Response } from "express";
import path from "path";
import { requireAdmin, sessionUserName } from "../lib/roles";
import { logProjectAudit } from "../lib/audit";
import { sendStoredFile } from "../lib/storage";
import { contentDisposition } from "../lib/contentDisposition";
import { buildHandoverPack, handoverFileUrl, handoverStatus, HandoverError, isBuilding, setHandoverReleased } from "../lib/handoverPack";

// INT-14: the Handover Pack on the project page, for admins: its status, Preview (the PDF), the
// photos and documents ZIP, Rebuild, and Release to client. Mounted at /api.
const router = Router();

// GET /api/projects/:projectId/handover
router.get("/projects/:projectId/handover", requireAdmin, async (req: Request, res: Response) => {
  try {
    const s = await handoverStatus(req.params.projectId);
    if (!s) return res.status(404).json({ error: "Project not found" });
    res.json(s);
  } catch (err) {
    console.error("GET /projects/:id/handover error:", err);
    res.status(500).json({ error: "Failed to load the handover pack" });
  }
});

// POST /api/projects/:projectId/handover/build — builds it now (complete projects; demo ones too).
router.post("/projects/:projectId/handover/build", requireAdmin, async (req: Request, res: Response) => {
  try {
    const s = await handoverStatus(req.params.projectId);
    if (!s) return res.status(404).json({ error: "Project not found" });
    if (!s.complete) return res.status(400).json({ error: "The handover pack is made once the project is Complete" });
    if (isBuilding(req.params.projectId)) return res.status(409).json({ error: "The handover pack is being built" });
    await buildHandoverPack(req.params.projectId, { by: sessionUserName(req) });
    res.json(await handoverStatus(req.params.projectId));
  } catch (err) {
    if (err instanceof HandoverError) return res.status(400).json({ error: err.message });
    console.error("POST /projects/:id/handover/build error:", err);
    res.status(500).json({ error: "The handover pack couldn't be built" });
  }
});

// PATCH /api/projects/:projectId/handover { released } — Release to client (on by default).
router.patch("/projects/:projectId/handover", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (typeof req.body?.released !== "boolean") return res.status(400).json({ error: "released must be true or false" });
    const s = await handoverStatus(req.params.projectId);
    if (!s) return res.status(404).json({ error: "Project not found" });
    await setHandoverReleased(req.params.projectId, req.body.released);
    await logProjectAudit(req, req.params.projectId, "Handover pack", req.body.released ? "Handover pack released to the client" : "Handover pack hidden from the client");
    res.json(await handoverStatus(req.params.projectId));
  } catch (err) {
    console.error("PATCH /projects/:id/handover error:", err);
    res.status(500).json({ error: "Failed to update the handover pack" });
  }
});

// GET /api/projects/:projectId/handover/pdf|zip[?file=<key>][&download=1] — a PDF of the pack (the
// Project overview, or one system's with ?file=vms|access|…; INT-19) opens in the browser (Preview)
// unless download=1; the ZIP of them all always downloads.
router.get("/projects/:projectId/handover/:kind(pdf|zip)", requireAdmin, async (req: Request, res: Response) => {
  try {
    const kind = req.params.kind as "pdf" | "zip";
    const f = await handoverFileUrl(req.params.projectId, kind, false, typeof req.query.file === "string" ? req.query.file : null);
    if (!f) return res.status(404).json({ error: "There's no handover pack yet" });
    res.type(path.extname(f.filename));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", kind === "pdf" && req.query.download !== "1" ? `inline; filename="${f.filename.replace(/[^\x20-\x7e]/g, "-").replace(/["\\]/g, "")}"` : contentDisposition(f.filename));
    if (!(await sendStoredFile(f.url, res)) && !res.headersSent) res.status(404).json({ error: "File not found" });
  } catch (err) {
    console.error("GET /projects/:id/handover/file error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to open the handover pack" });
  }
});

export default router;
