import { Request, Response } from "express";
import crypto from "crypto";

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest();

// The shared X-Integration-Key CAMS sends (CAMS_INTEGRATION_KEY). Sends the error and returns
// false when it's missing or wrong. Hashing both sides first makes the comparison constant-time
// whatever the lengths.
export function checkIntegrationKey(req: Request, res: Response): boolean {
  const key = process.env.CAMS_INTEGRATION_KEY;
  if (!key) { res.status(503).json({ error: "The CAMS integration isn't configured" }); return false; }
  const given = req.header("x-integration-key") || "";
  if (!crypto.timingSafeEqual(sha256(given), sha256(key))) { res.status(401).json({ error: "Invalid integration key" }); return false; }
  return true;
}
