import { Request, Response, NextFunction } from "express";
import { verifySessionToken } from "../lib/microsoftAuth";
import { sessionIdentity } from "../lib/team";

// Paths (relative to the mount point, e.g. mounted at app.use("/api", authMiddleware))
// that must remain reachable without a session: the entire OAuth login/callback/me flow
// (each of its routes enforces whatever it individually needs), the health check, the
// read-only portals (their share tokens secure them), signed file URLs (the signature
// secures them), and the CAMS server-to-server API (its integration key secures it).
const PUBLIC_PATH_PATTERNS = [
  /^\/auth\//,
  /^\/health$/,
  /^\/subcontractors\/public\//,
  /^\/public\/status\//,
  /^\/files\//,
  /^\/integrations\/cams\//,
];

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (PUBLIC_PATH_PATTERNS.some((rx) => rx.test(req.path))) return next();

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Unauthorized" });

  try {
    const payload = await verifySessionToken(token);
    // Re-resolved from the email so tokens issued before team names went into the session
    // (whose `name` is the Microsoft display name) record people the same way.
    (req as any).user = { ...payload, ...sessionIdentity(payload.email, payload.displayName ?? payload.name) };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired session" });
  }
}
