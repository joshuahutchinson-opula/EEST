import type * as Jose from "jose";

// `jose` ships ESM-only (no CommonJS build), but this server's tsconfig compiles
// with "module": "CommonJS", so a static `import ... from "jose"` becomes a
// `require("jose")` at runtime and crashes with ERR_REQUIRE_ESM. A plain
// `import("jose")` doesn't help either — targeting CommonJS, tsc downlevels
// dynamic import() into `Promise.resolve().then(() => require("jose"))`, which
// still calls the same broken require() under the hood, just a tick later.
// Constructing the import() call via `new Function(...)` hides it from tsc's
// transformer entirely, so the emitted code contains a real dynamic import()
// that Node's runtime (not tsc) resolves — which *does* know how to load ESM
// from a CommonJS module. Cached so the import only happens once.
const dynamicImportJose = new Function("return import('jose')") as () => Promise<typeof Jose>;
let josePromise: Promise<typeof Jose> | null = null;
function loadJose(): Promise<typeof Jose> {
  if (!josePromise) josePromise = dynamicImportJose();
  return josePromise;
}

const TENANT_ID = process.env.MS_TENANT_ID || "common";
const CLIENT_ID = process.env.MS_CLIENT_ID || "";
const CLIENT_SECRET = process.env.MS_CLIENT_SECRET || "";
const REDIRECT_URI = process.env.MS_REDIRECT_URI || "";
export const ALLOWED_EMAIL_DOMAIN = (process.env.ALLOWED_EMAIL_DOMAIN || "e-techsystemsja.com").toLowerCase();

const AUTHORIZE_URL = `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize`;
const TOKEN_URL = `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`;
const JWKS_URI = `https://login.microsoftonline.com/${TENANT_ID}/discovery/v2.0/keys`;

let msJwks: ReturnType<typeof Jose.createRemoteJWKSet> | null = null;
async function getMsJwks() {
  if (!msJwks) {
    const { createRemoteJWKSet } = await loadJose();
    msJwks = createRemoteJWKSet(new URL(JWKS_URI));
  }
  return msJwks;
}

const SESSION_SECRET = process.env.SESSION_JWT_SECRET;
if (!SESSION_SECRET) {
  console.warn("WARNING: SESSION_JWT_SECRET is not set. Using an insecure, process-local fallback — sessions will not survive a restart and this must not be used in production.");
}
const sessionSecretKey = new TextEncoder().encode(SESSION_SECRET || "insecure-dev-only-secret-set-SESSION_JWT_SECRET");

export function isMicrosoftAuthConfigured(): boolean {
  return Boolean(CLIENT_ID && CLIENT_SECRET && REDIRECT_URI);
}

export function buildAuthorizeUrl(state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    response_mode: "query",
    scope: "openid profile email",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCodeForIdToken(code: string, codeVerifier: string): Promise<string> {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: codeVerifier,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Microsoft token exchange failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  if (!data.id_token) throw new Error("Microsoft token response did not include an id_token");
  return data.id_token as string;
}

export interface MicrosoftIdentity {
  email: string;
  name: string;
  oid: string;
}

export async function verifyMicrosoftIdToken(idToken: string): Promise<MicrosoftIdentity> {
  const { jwtVerify } = await loadJose();
  const jwks = await getMsJwks();
  const { payload } = await jwtVerify(idToken, jwks, {
    audience: CLIENT_ID,
  });
  if (!payload.iss || !String(payload.iss).startsWith("https://login.microsoftonline.com/")) {
    throw new Error("Unexpected token issuer");
  }
  const email = String(payload.email || payload.preferred_username || "").toLowerCase();
  if (!email) throw new Error("Microsoft account did not return an email claim");
  return {
    email,
    name: String(payload.name || email),
    oid: String(payload.oid || payload.sub || ""),
  };
}

export function isAllowedDomain(email: string): boolean {
  return email.toLowerCase().endsWith(`@${ALLOWED_EMAIL_DOMAIN}`);
}

// Two roles, decided by an allow-list rather than a database table (EEST-013): only the addresses in
// ADMIN_EMAILS (comma-separated env var) are "admin"; everyone else at E-Tech is "tech". The
// built-in default is the same six people, so a missing setting never widens Admin. The role is
// worked out again on every request (middleware/auth.ts), so a change applies on the next request.
const DEFAULT_ADMIN_EMAILS = "roger@e-techsystemsja.com,donovan@e-techsystemsja.com,michael@e-techsystemsja.com,rochelle@e-techsystemsja.com,denise@e-techsystemsja.com,joshua@e-techsystemsja.com";
const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS || DEFAULT_ADMIN_EMAILS).split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)
);

export type Role = "admin" | "tech";

// Who is Admin, for the "Admins: …" line admins see in their menu.
export const adminEmailList = (): string[] => [...ADMIN_EMAILS].sort();

export function getRoleForEmail(email: string | null | undefined): Role {
  return email && ADMIN_EMAILS.has(email.trim().toLowerCase()) ? "admin" : "tech";
}

// EEST-031: the people who may switch their own session between admin and tech view
// (VIEW_SWITCH_EMAILS, comma-separated). They must also still be in ADMIN_EMAILS.
const VIEW_SWITCH_EMAILS = new Set(
  (process.env.VIEW_SWITCH_EMAILS || "joshua@e-techsystemsja.com").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)
);
export function canSwitchView(email: string | null | undefined): boolean {
  return !!email && VIEW_SWITCH_EMAILS.has(email.trim().toLowerCase()) && getRoleForEmail(email) === "admin";
}
// The role a staff session acts with: the real role, except tech while a view switcher has chosen
// tech view (the choice is in the session token as viewAs).
export function effectiveRole(payload: { email?: unknown; viewAs?: unknown }): Role {
  const email = String(payload.email || "");
  const real = getRoleForEmail(email);
  return real === "admin" && payload.viewAs === "tech" && canSwitchView(email) ? "tech" : real;
}

// The retired demo account's tokens (demo login is switched off, EEST-013). Any still in a browser
// are refused.
export const isRetiredDemoSession = (payload: { oid?: unknown; email?: unknown }) =>
  payload.oid === "demo-account" || String(payload.email || "").toLowerCase() === "demo@example.com";

// `name` is how the person is recorded everywhere (their team name when they're on the team, see
// lib/team.ts sessionIdentity); `displayName` is their full Microsoft name, for the user menu.
export interface SessionUser { email: string; name: string; displayName?: string; oid: string; role: Role; viewAs?: Role }

// expiresAt (seconds) keeps an existing session's end when its token is reissued (EEST-031 view switch).
export async function signSessionToken(user: SessionUser, expiresAt?: number): Promise<string> {
  const { SignJWT } = await loadJose();
  return new SignJWT({ email: user.email, name: user.name, displayName: user.displayName ?? user.name, oid: user.oid, role: user.role, ...(user.viewAs === "tech" ? { viewAs: "tech" } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiresAt ?? "7d")
    .sign(sessionSecretKey);
}

// External portal accounts (F25): clients and contractors. Their token carries the role, the
// external user id and their company; authMiddleware only lets them reach /api/portal/*.
export type ExternalRole = "client" | "contractor";
export interface ExternalSession { email: string; name: string; role: ExternalRole; extUserId: string; companyId: string }
// ttl: "Keep me signed in" (EEST-025) gives 30 days; without it the portal keeps the token only
// until the browser closes, and it lasts 12 hours at most.
export async function signExternalToken(s: ExternalSession, ttl: "30d" | "12h" | "14d" = "14d"): Promise<string> {
  const { SignJWT } = await loadJose();
  return new SignJWT({ email: s.email, name: s.name, role: s.role, extUserId: s.extUserId, companyId: s.companyId, external: true })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(ttl) // contractor sessions end then, or sooner on deactivation (middleware/auth.ts)
    .sign(sessionSecretKey);
}

export async function verifySessionToken(token: string): Promise<Jose.JWTPayload & Partial<SessionUser>> {
  const { jwtVerify } = await loadJose();
  const { payload } = await jwtVerify(token, sessionSecretKey);
  return payload;
}
