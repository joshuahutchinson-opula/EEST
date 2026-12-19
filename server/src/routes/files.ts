import { Router, Request, Response } from "express";
import path from "path";
import { verifyFileSignature } from "../lib/uploads";
import { sendStoredFile } from "../lib/storage";
import { contentDisposition } from "../lib/contentDisposition";

const router = Router();

// Types safe to render inline from the API origin. Anything else (HTML, SVG, ...) is forced to
// download so an uploaded file can't run as a page here.
const INLINE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".pdf", ".txt"]);

// GET /api/files/<relative path>?exp=&sig= — no session needed; the signature is the credential
// (see lib/uploads.ts signFileUrl).
router.get("/*", async (req: Request, res: Response) => {
  let rel: string;
  try {
    rel = decodeURIComponent(req.path.replace(/^\//, ""));
  } catch {
    return res.status(400).json({ error: "Bad file path" });
  }
  const { exp, sig } = req.query as { exp?: string; sig?: string };
  if (!verifyFileSignature(rel, exp, sig)) return res.status(403).json({ error: "Link expired or invalid" });

  const inline = INLINE_EXTENSIONS.has(path.extname(rel).toLowerCase());
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=600");
  res.type(path.extname(rel) || "bin");
  if (!inline) res.attachment(path.basename(rel));
  // INT-14: a download name (the Handover Pack's), saved under it instead of the stored name.
  const name = typeof req.query.name === "string" ? req.query.name.trim().slice(0, 200) : "";
  if (name) res.setHeader("Content-Disposition", contentDisposition(name));
  // From SharePoint when the file was moved there (F28), else from the volume.
  try {
    if (!(await sendStoredFile(`/uploads/${rel}`, res)) && !res.headersSent) res.status(404).json({ error: "File not found" });
  } catch (err) {
    console.error("GET /files error:", err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(502).json({ error: "Couldn't load the file" });
  }
});

export default router;
