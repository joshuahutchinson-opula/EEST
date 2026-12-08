import { Router, Request, Response } from "express";
import crypto from "crypto";
import {
  isMicrosoftAuthConfigured,
  buildAuthorizeUrl,
  exchangeCodeForIdToken,
  verifyMicrosoftIdToken,
  isAllowedDomain,
  getRoleForEmail,
  signSessionToken,
  verifySessionToken,
  ALLOWED_EMAIL_DOMAIN,
} from "../lib/microsoftAuth";
import { sessionIdentity } from "../lib/team";
import { isDemoAuthConfigured, verifyDemoCredentials } from "../lib/demoAuth";
import { workbookEnabled } from "../lib/features";

const router = Router();

const APP_BASE_URL = process.env.APP_BASE_URL || "http://localhost:5173";
const OAUTH_COOKIE = "ms_oauth_state";

function base64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

// GET /api/auth/microsoft/login — redirect to Microsoft's OAuth2/OIDC authorize endpoint
router.get("/microsoft/login", (req: Request, res: Response) => {
  if (!isMicrosoftAuthConfigured()) {
    return res.status(500).send("Microsoft sign-in is not configured. Set MS_CLIENT_ID, MS_CLIENT_SECRET, and MS_REDIRECT_URI.");
  }
  const state = base64url(crypto.randomBytes(16));
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());

  const cookiePayload = base64url(Buffer.from(JSON.stringify({ state, codeVerifier })));
  res.setHeader("Set-Cookie", `${OAUTH_COOKIE}=${cookiePayload}; Max-Age=300; Path=/; HttpOnly; SameSite=Lax${req.secure ? "; Secure" : ""}`);
  res.redirect(buildAuthorizeUrl(state, codeChallenge));
});

// GET /api/auth/microsoft/callback — Microsoft redirects here with ?code=&state=
router.get("/microsoft/callback", async (req: Request, res: Response) => {
  const clearCookie = `${OAUTH_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`;
  try {
    const { code, state, error } = req.query as Record<string, string | undefined>;
    if (error) return res.redirect(`${APP_BASE_URL}/?auth_error=microsoft_${encodeURIComponent(error)}`);
    if (!code || !state) return res.redirect(`${APP_BASE_URL}/?auth_error=missing_code`);

    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[OAUTH_COOKIE];
    if (!raw) { res.setHeader("Set-Cookie", clearCookie); return res.redirect(`${APP_BASE_URL}/?auth_error=missing_state`); }
    const { state: expectedState, codeVerifier } = JSON.parse(Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
    res.setHeader("Set-Cookie", clearCookie);
    if (state !== expectedState) return res.redirect(`${APP_BASE_URL}/?auth_error=state_mismatch`);

    const idToken = await exchangeCodeForIdToken(code, codeVerifier);
    const identity = await verifyMicrosoftIdToken(idToken);

    if (!isAllowedDomain(identity.email)) {
      console.warn(`Rejected sign-in from disallowed domain: ${identity.email}`);
      return res.redirect(`${APP_BASE_URL}/?auth_error=domain_not_allowed`);
    }

    const role = getRoleForEmail(identity.email);
    const sessionToken = await signSessionToken({ ...identity, ...sessionIdentity(identity.email, identity.name), role });
    res.redirect(`${APP_BASE_URL}/#auth_token=${encodeURIComponent(sessionToken)}`);
  } catch (err) {
    console.error("GET /auth/microsoft/callback error:", err);
    res.setHeader("Set-Cookie", clearCookie);
    res.redirect(`${APP_BASE_URL}/?auth_error=sign_in_failed`);
  }
});

// POST /api/auth/demo/login — hardcoded demo account, entirely separate from Microsoft SSO.
// Issues the same session JWT format as Microsoft login, always with role "admin".
router.post("/demo/login", async (req: Request, res: Response) => {
  if (!isDemoAuthConfigured()) {
    return res.status(500).send("Demo sign-in is not configured. Set DEMO_USERNAME and DEMO_PASSWORD_HASH.");
  }
  try {
    const { username, password } = req.body as { username?: string; password?: string };
    if (typeof username !== "string" || typeof password !== "string") {
      return res.status(401).json({ error: "Invalid credentials" });
    }
    const valid = await verifyDemoCredentials(username, password);
    if (!valid) return res.status(401).json({ error: "Invalid credentials" });

    const sessionToken = await signSessionToken({
      email: "demo@example.com",
      name: "Demo User",
      oid: "demo-account",
      role: "admin",
    });
    res.json({ token: sessionToken });
  } catch (err) {
    console.error("POST /auth/demo/login error:", err);
    res.status(401).json({ error: "Invalid credentials" });
  }
});

// GET /api/auth/me — returns the signed-in user's identity for the current session token
router.get("/me", async (req: Request, res: Response) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Unauthorized" });
  try {
    const payload = await verifySessionToken(token);
    // Client and contractor tokens (F25) are for the portal only, never the staff app.
    if ((payload as any).external || payload.role === ("client" as string) || payload.role === ("contractor" as string)) return res.status(403).json({ error: "Forbidden for this role" });
    // Tokens issued before team names went into the session carry the display name as `name`.
    const { name, displayName } = sessionIdentity(payload.email, payload.displayName ?? payload.name);
    res.json({ email: payload.email, name, displayName, oid: payload.oid, role: payload.role || "admin", allowedDomain: ALLOWED_EMAIL_DOMAIN, workbookEnabled: workbookEnabled() });
  } catch {
    res.status(401).json({ error: "Invalid or expired session" });
  }
});

export default router;
