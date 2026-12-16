import { Request, Response, NextFunction } from "express";
import pool from "../db";
import { verifySessionToken, effectiveRole, isRetiredDemoSession, isAllowedDomain } from "../lib/microsoftAuth";
import { sessionIdentity } from "../lib/team";

// Paths (relative to the mount point, e.g. mounted at app.use("/api", authMiddleware))
// that must remain reachable without a session: the entire OAuth login/callback/me flow
// (each of its routes enforces whatever it individually needs), the health check, the retired
// share links (they only say access has moved to the portal), the portal's sign-in, signed file
// URLs (the signature secures them), and the CAMS server-to-server API (its integration key
// secures it).
const PUBLIC_PATH_PATTERNS = [
  /^\/auth\//,
  /^\/health$/,
  /^\/subcontractors\/public\//,
  /^\/public\/status\//,
  /^\/portal\/auth\//,
  /^\/portal\/config$/,
  /^\/files\//,
  /^\/integrations\/cams\//,
];

// The only paths a client or contractor session may reach (F25). Everything else under /api is
// staff-only, enforced here once rather than route by route.
const EXTERNAL_PATH_PATTERNS = [/^\/portal\//, /^\/files\//];

// The portal's own web address (PORTAL_URL). Requests made from it may only reach the portal.
const portalOrigin = (() => {
  try { return process.env.PORTAL_URL ? new URL(process.env.PORTAL_URL).origin : null; } catch { return null; }
})();

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (portalOrigin && req.headers.origin === portalOrigin && !EXTERNAL_PATH_PATTERNS.some((rx) => rx.test(req.path)) && !PUBLIC_PATH_PATTERNS.some((rx) => rx.test(req.path))) {
    return res.status(403).json({ error: "Not available on the portal" });
  }
  if (PUBLIC_PATH_PATTERNS.some((rx) => rx.test(req.path))) return next();

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Unauthorized" });

  let payload: Awaited<ReturnType<typeof verifySessionToken>>;
  try {
    payload = await verifySessionToken(token);
  } catch {
    return res.status(401).json({ error: "Invalid or expired session" });
  }

  const role = (payload as any).role;
  // Client portal accounts were closed when clients moved to CAMS (EEST-010).
  if (role === "client") return res.status(401).json({ error: "Your project portal has moved to CAMS", movedToCams: true });
  if (role === "contractor") {
    // External account: portal routes only, and only while the account is still active, its
    // company is unchanged and the company isn't deactivated (deactivating either signs them out at once).
    if (!EXTERNAL_PATH_PATTERNS.some((rx) => rx.test(req.path))) return res.status(403).json({ error: "Forbidden for this role" });
    try {
      const u = (await pool.query(
        `SELECT u.id, u.email, u.name, u.role, COALESCE(u.client_id, u.contractor_company_id) AS company_id, u.show_demo, u.is_main_contact
         FROM external_users u JOIN contractor_companies k ON k.id = u.contractor_company_id
         WHERE u.id::text = $1 AND u.active AND NOT k.archived`,
        [String((payload as any).extUserId || "")]
      )).rows[0];
      if (!u || u.role !== role || String(u.company_id) !== String((payload as any).companyId)) return res.status(401).json({ error: "Invalid or expired session" });
      (req as any).user = { email: u.email, name: u.name || u.email, displayName: u.name || u.email, role: u.role, extUserId: u.id, companyId: u.company_id, showDemo: u.show_demo === true, isMainContact: u.is_main_contact === true };
      return next();
    } catch (err) {
      console.error("authMiddleware external user check error:", err);
      return res.status(500).json({ error: "Failed to check the session" });
    }
  }

  // Staff: the retired demo account and any address outside the domain are refused, and the role is
  // worked out from ADMIN_EMAILS on every request rather than trusted from the token (EEST-013). A view
  // switcher in tech view (EEST-031) acts as tech: effectiveRole.
  if (isRetiredDemoSession(payload as any) || !isAllowedDomain(String(payload.email || ""))) return res.status(401).json({ error: "Invalid or expired session" });
  // Staff never use the portal's data routes (their sign-in is Microsoft, not a code).
  if (/^\/portal\//.test(req.path)) return res.status(403).json({ error: "The portal is for client and contractor accounts" });
  // Re-resolved from the email so tokens issued before team names went into the session
  // (whose `name` is the Microsoft display name) record people the same way.
  (req as any).user = { ...payload, ...sessionIdentity(payload.email, payload.displayName ?? payload.name), role: effectiveRole(payload) };
  next();
}
