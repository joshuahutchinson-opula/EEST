import { Router, Request, Response } from "express";
import { ExportError, exportsFor, runExport } from "../lib/exports";
import { isSharePointConfigured, saveGeneratedFile } from "../lib/storage";

// Exports (F29). Staff only (external accounts never reach this). Each export applies its own
// role rules; see lib/exports.ts.
const router = Router();

function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof ExportError) return res.status(err.status).json({ error: err.message });
  console.error(`${what} error:`, err);
  res.status(500).json({ error: "Failed to build the export" });
}

// GET /api/exports — the exports this person can run, and whether Save to SharePoint is available.
router.get("/", (req: Request, res: Response) => {
  res.json({
    sharePoint: isSharePointConfigured(),
    exports: exportsFor(req).map(({ key, label, description, format, scope, range, adminOnly }) => ({ key, label, description, format, scope, range: !!range, adminOnly: !!adminOnly })),
  });
});

// GET /api/exports/:key?projectId=&from=&to= — download.
router.get("/:key", async (req: Request, res: Response) => {
  try {
    const out = await runExport(req, req.params.key);
    res.setHeader("Content-Type", out.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${out.filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`);
    res.send(out.buffer);
  } catch (err) { sendError(res, err, `GET /exports/${req.params.key}`); }
});

// POST /api/exports/:key/save?projectId=&from=&to= — Save to SharePoint: the project's Reports
// folder, or Operations Center/Reports for company-wide exports.
router.post("/:key/save", async (req: Request, res: Response) => {
  if (!isSharePointConfigured()) return res.status(400).json({ error: "SharePoint isn't set up" });
  try {
    const out = await runExport(req, req.params.key);
    const saved = await saveGeneratedFile(out.buffer, out.filename, out.projectId ? { projectId: out.projectId, folder: "Reports" } : { companyFolder: "Reports" });
    if (!saved.webUrl) return res.status(502).json({ error: "SharePoint didn't take the file" });
    res.json({ filename: out.filename, webUrl: saved.webUrl });
  } catch (err) { sendError(res, err, `POST /exports/${req.params.key}/save`); }
});

export default router;
