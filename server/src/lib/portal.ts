import crypto from "crypto";
import pool from "../db";
import { isExternalMailConfigured, sendExternalMail } from "./alerts";
import { signExternalToken, type ExternalRole } from "./microsoftAuth";
import { emailForTeamMember } from "./team";
import { TEAM_MEMBERS } from "./teamMembers";

// Contractor portal (F25; clients moved to CAMS in EEST-010): sign-in codes, invites, branded mail and the "Your E-Tech
// team" card. Routes are in routes/portal.ts (the portal) and routes/portalAdmin.ts (staff side).

export const CODE_TTL_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
const EMAIL_LIMIT = { count: 3, minutes: 10 }; // code requests per address
const IP_LIMIT = { count: 10, minutes: 10 }; // code requests per IP

export class PortalError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export function portalUrl(): string {
  return (process.env.PORTAL_URL || process.env.APP_BASE_URL || "http://localhost:5173").replace(/\/+$/, "");
}

// Clients use CAMS as their portal (INT-5, EEST-010): approval requests and the "moved" message
// on the EEST portal sign-in point there.
export function camsPortalUrl(): string {
  const cams = (process.env.CAMS_APP_URL || process.env.CAMS_API_URL || "").replace(/\/+$/, "").replace(/\/api$/, "");
  return `${cams || "https://cams.e-techsystemsja.com"}/`;
}
export const CLIENT_PORTAL_MOVED = "Your project portal has moved to CAMS";

// Is this address a client's portal account (active or not)? Clients no longer sign in here.
export async function isClientPortalEmail(rawEmail: string): Promise<boolean> {
  return (await pool.query(`SELECT 1 FROM external_users WHERE lower(email) = $1 AND role = 'client' LIMIT 1`, [rawEmail.trim().toLowerCase()])).rows.length > 0;
}

// ── Domains ────────────────────────────────────────────────────────────────
export const emailDomain = (email: string) => email.trim().toLowerCase().split("@")[1] || "";
export const isEmail = (v: unknown): v is string => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) && v.length <= 254;

// "acme.com, @acme.co.uk" -> ["acme.com", "acme.co.uk"]. Throws on anything that isn't a domain.
export function parseDomains(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,;]+/) : [];
  const out = [...new Set(list.map((d) => String(d).trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];
  for (const d of out) if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new PortalError(`"${d}" isn't an email domain`);
  return out;
}
export const domainAllowed = (email: string, domains: string[]) => domains.includes(emailDomain(email));

// A contractor company's own email domains (EEST-025). Public mail services can never be one (an
// address there is approved on its own instead), nor can E-Tech's own domain.
export const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com", "hotmail.com", "hotmail.co.uk", "outlook.com",
  "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "protonmail.com", "proton.me", "pm.me", "gmx.com", "gmx.net",
  "mail.com", "zoho.com", "zohomail.com", "yandex.com", "tutanota.com", "hey.com", "fastmail.com", "inbox.com", "att.net", "comcast.net",
  "verizon.net", "flowja.com", "cwjamaica.com",
]);
export function parseCompanyDomains(v: unknown): string[] {
  const out = parseDomains(v);
  for (const d of out) {
    if (PUBLIC_EMAIL_DOMAINS.has(d)) throw new PortalError(`${d} is a public email service, so it can't be a company domain. Invite each address there on its own and tick "Allow this exact address".`);
    if (d === "e-techsystemsja.com") throw new PortalError("That's E-Tech's own domain");
  }
  return out;
}
// May an admin invite this address to the company? At one of its domains, or one exact outside
// address the admin approves (allowOutside). Returns whether it is an outside address.
export function checkInviteAddress(email: string, domains: string[], allowOutside: unknown): boolean {
  if (domainAllowed(email, domains)) return false;
  if (allowOutside === true) return true;
  throw new PortalError(domains.length
    ? `${email} isn't at the company's email domain (${domains.join(", ")}). Tick "Allow this exact address" to approve it.`
    : `The company has no email domain yet, so tick "Allow this exact address" to approve ${email}, or add the company's domain first.`);
}

// The company an external user belongs to, with its domains.
export async function companyFor(role: ExternalRole, companyId: string): Promise<{ id: string; name: string; domains: string[]; isDemo: boolean } | null> {
  const r = role === "client"
    ? (await pool.query(`SELECT id, name, email_domains, is_demo FROM clients WHERE id::text = $1 AND NOT archived`, [companyId])).rows[0]
    : (await pool.query(`SELECT id, name, email_domains, is_demo FROM contractor_companies WHERE id::text = $1 AND NOT archived`, [companyId])).rows[0];
  return r ? { id: r.id, name: r.name, domains: r.email_domains || [], isDemo: r.is_demo === true } : null;
}

// ── Branded mail ───────────────────────────────────────────────────────────
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export function brandedEmail(heading: string, paragraphs: string[], extra = "", button?: { label: string; href: string }): string {
  return `<div style="background:#f3f6fa;padding:24px 0;font-family:Calibri,Arial,sans-serif;color:#1f2937">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
    <div style="background:#1D4D89;padding:18px 24px"><img src="${esc(portalUrl())}/etech-logo.png" alt="E-Tech Systems" height="40" style="height:40px;background:#ffffff;border-radius:6px;padding:4px 8px"></div>
    <div style="padding:24px">
      <h2 style="color:#1D4D89;margin:0 0 12px;font-size:20px">${esc(heading)}</h2>
      ${paragraphs.map((p) => `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">${esc(p)}</p>`).join("")}
      ${extra}
      ${button ? `<p style="margin:20px 0 8px"><a href="${esc(button.href)}" style="background:#0069B8;color:#ffffff;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:8px;display:inline-block">${esc(button.label)}</a></p>` : ""}
    </div>
    <div style="background:#f9fafb;padding:12px 24px;color:#6b7280;font-size:12px">Operations Center by E-Tech Systems</div>
  </div>
</div>`;
}

// ── Invites ────────────────────────────────────────────────────────────────
// invitedBy is an E-Tech admin, or (fromCompany) a colleague at the contractor company. project:
// their first project, when one was picked (EEST-025). Sent from support@ (CONTRACTOR_MAIL_SENDER).
export const CONTRACTOR_MAIL_SENDER = () => process.env.CONTRACTOR_MAIL_SENDER || "support@e-techsystemsja.com";
export async function sendInvite(u: { email: string; name: string | null }, companyName: string, invitedBy: string, opts: { fromCompany?: boolean; project?: string | null } = {}): Promise<boolean> {
  const link = `${portalUrl()}/portal/login?email=${encodeURIComponent(u.email)}`;
  const html = brandedEmail("You're invited to the E-Tech contractor portal", [
    `Hello${u.name ? ` ${u.name}` : ""},`,
    opts.fromCompany
      ? `${invitedBy} has added you to the E-Tech contractor portal for ${companyName}.`
      : `${invitedBy} at E-Tech Systems has added you to the E-Tech contractor portal for ${companyName}.`,
    ...(opts.project ? [`Your first project: ${opts.project}.`] : []),
    "There you'll see the devices and tasks assigned to you, mark work done and upload paperwork.",
  ], `<p style="font-size:13px;color:#6b7280;margin:0">No password: we email you a 6-digit code each time you sign in.</p>`, { label: "Open the portal", href: link });
  const sent = await sendExternalMail(u.email, "You're invited to the E-Tech contractor portal", html, CONTRACTOR_MAIL_SENDER());
  if (!sent) console.log(`[portal] Invite for ${u.email} not emailed (Graph or MAIL_SENDER not set). Link: ${link}`);
  return sent;
}

// ── Sign-in codes ──────────────────────────────────────────────────────────
const hashCode = (email: string, code: string) =>
  crypto.createHmac("sha256", process.env.SESSION_JWT_SECRET || "insecure-dev-only-secret-set-SESSION_JWT_SECRET").update(`${email.toLowerCase()}:${code}`).digest("hex");

// Sends a code if the address belongs to an active, named portal user of an active contractor
// company (no domain-based access, Item D). Says nothing either way (the route always answers the
// same). Rate limits count every request, known address or not. Codes are single-use and work for
// CODE_TTL_MINUTES.
export async function requestCode(rawEmail: string, ip: string | null): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  const recent = (await pool.query(
    `SELECT COUNT(*) FILTER (WHERE lower(email) = $1 AND created_at > NOW() - make_interval(mins => $3))::int AS by_email,
            COUNT(*) FILTER (WHERE ip = $2 AND created_at > NOW() - make_interval(mins => $4))::int AS by_ip
     FROM portal_login_codes WHERE created_at > NOW() - make_interval(mins => GREATEST($3, $4))`,
    [email, ip, EMAIL_LIMIT.minutes, IP_LIMIT.minutes]
  )).rows[0];
  if (recent.by_email >= EMAIL_LIMIT.count || (ip && recent.by_ip >= IP_LIMIT.count)) throw new PortalError("Too many code requests. Wait a few minutes and try again.", 429);

  // Only contractors sign in to the EEST portal; clients use CAMS (EEST-010).
  const u = (await pool.query(`SELECT * FROM external_users WHERE lower(email) = $1 AND active AND role = 'contractor'`, [email])).rows[0];
  const company = u ? await companyFor(u.role, u.client_id || u.contractor_company_id) : null;
  const ok = !!(u && company);
  const code = ok ? String(crypto.randomInt(0, 1_000_000)).padStart(6, "0") : null;
  await pool.query(
    `INSERT INTO portal_login_codes (email, ip, external_user_id, code_hash, expires_at) VALUES ($1, $2, $3, $4, NOW() + make_interval(mins => $5))`,
    [email, ip, ok ? u.id : null, code ? hashCode(email, code) : null, CODE_TTL_MINUTES]
  );
  if (!ok || !code) return;
  // Earlier unused codes stop working once a new one is sent.
  await pool.query(`UPDATE portal_login_codes SET used_at = NOW() WHERE lower(email) = $1 AND used_at IS NULL AND code_hash IS NOT NULL AND code_hash <> $2`, [email, hashCode(email, code)]);
  const html = brandedEmail("Your sign-in code", [
    `Use this code to sign in to the E-Tech portal. It works for ${CODE_TTL_MINUTES} minutes.`,
  ], `<p style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#0D0D0D;margin:8px 0 16px">${code}</p><p style="font-size:13px;color:#6b7280;margin:0">If you didn't ask for this, you can ignore this email.</p>`);
  const sent = await sendExternalMail(email, `${code} is your E-Tech portal code`, html);
  if (!sent) console.log(`[portal] Sign-in code for ${email}: ${code}${isExternalMailConfigured() ? " (email failed)" : " (mail not configured)"}`);
}

// Checks a code: the latest unexpired one for the address, at most CODE_MAX_TRIES tries. Returns a
// session token (ended sooner if the person or company is deactivated): 30 days with "Keep me signed
// in" (EEST-025), else 12 hours, kept by the portal only until the browser closes.
export async function verifyCode(rawEmail: string, rawCode: string, remember = true): Promise<{ token: string; role: ExternalRole; remember: boolean }> {
  const email = rawEmail.trim().toLowerCase();
  const code = String(rawCode || "").replace(/\D/g, "");
  const fail = new PortalError("That code isn't right or has expired. Request a new one.", 400);
  const row = (await pool.query(
    `SELECT * FROM portal_login_codes WHERE lower(email) = $1 AND code_hash IS NOT NULL AND used_at IS NULL AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1`,
    [email]
  )).rows[0];
  if (!row || code.length !== 6) throw fail;
  if (row.attempts >= CODE_MAX_TRIES) throw fail;
  const match = crypto.timingSafeEqual(Buffer.from(row.code_hash, "hex"), Buffer.from(hashCode(email, code), "hex"));
  if (!match) {
    const tries = (await pool.query(`UPDATE portal_login_codes SET attempts = attempts + 1, used_at = CASE WHEN attempts + 1 >= $2 THEN NOW() END WHERE id = $1 RETURNING attempts`, [row.id, CODE_MAX_TRIES])).rows[0].attempts;
    throw new PortalError(tries >= CODE_MAX_TRIES ? "Too many wrong tries. Request a new code." : "That code isn't right or has expired. Request a new one.", 400);
  }
  await pool.query(`UPDATE portal_login_codes SET used_at = NOW() WHERE id = $1`, [row.id]);
  const u = (await pool.query(`SELECT * FROM external_users WHERE id = $1 AND active AND role = 'contractor'`, [row.external_user_id])).rows[0];
  const companyId = u?.client_id || u?.contractor_company_id;
  const company = u ? await companyFor(u.role, companyId) : null;
  if (!u || !company) throw fail;
  await pool.query(`UPDATE external_users SET last_login = NOW() WHERE id = $1`, [u.id]);
  return { token: await signExternalToken({ email: u.email, name: u.name || u.email, role: u.role, extUserId: u.id, companyId: String(companyId) }, remember ? "30d" : "12h"), role: u.role, remember };
}

// "You've been added to <project>" (Item D): to the company's active portal people, once per project
// and company. No money, and nothing for demo projects or companies. Returns how many were emailed.
export async function notifyContractorAddedToProject(projectId: string, companyId: string | null): Promise<number> {
  if (!companyId) return 0;
  const p = (await pool.query(`SELECT id, name, location, is_demo, deleted_at FROM projects WHERE id::text = $1`, [projectId])).rows[0];
  const company = (await pool.query(`SELECT id, name, archived, is_demo FROM contractor_companies WHERE id::text = $1`, [companyId])).rows[0];
  if (!p || p.is_demo || p.deleted_at || !company || company.archived || company.is_demo) return 0;
  const people = (await pool.query(`SELECT email, name FROM external_users WHERE contractor_company_id = $1 AND active AND role = 'contractor' ORDER BY is_main_contact DESC, lower(email)`, [company.id])).rows;
  if (!people.length) return 0;
  const first = (await pool.query(`INSERT INTO contractor_project_notices (project_id, contractor_company_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`, [p.id, company.id])).rows.length > 0;
  if (!first) return 0;
  let sent = 0;
  for (const person of people) {
    const html = brandedEmail(`You've been added to ${p.name}`, [
      `Hello${person.name ? ` ${person.name}` : ""},`,
      `E-Tech Systems has added ${company.name} to ${p.name}${p.location ? ` (${p.location})` : ""}.`,
      "Sign in to the E-Tech portal to see the devices and tasks assigned to you, mark work done and upload paperwork.",
    ], "", { label: "Open the E-Tech portal", href: `${portalUrl()}/portal/login?email=${encodeURIComponent(person.email)}` });
    if (await sendExternalMail(person.email, `You've been added to ${p.name}`, html)) sent++;
    else console.log(`[portal] "Added to ${p.name}" for ${person.email} not emailed (Graph or MAIL_SENDER not set)`);
  }
  return sent;
}

// ── "Your E-Tech team" ─────────────────────────────────────────────────────
// TEAM_PHONES ("Name=+1 876 555 0100, Name=...") gives the Call buttons a number.
function teamPhone(name: string): string | null {
  for (const pair of (process.env.TEAM_PHONES || "").split(",")) {
    const [n, p] = pair.split("=").map((s) => s.trim());
    if (n && p && n.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}
export interface TeamContact { name: string; role: string; initials: string; color: string; email: string | null; phone: string | null }
function contactFor(name: string | null | undefined, role: string): TeamContact | null {
  if (!name) return null;
  const style = TEAM_MEMBERS.find((m) => m.name === name);
  return { name, role, initials: style?.initials ?? name.slice(0, 2).toUpperCase(), color: style?.color ?? "#0069B8", email: emailForTeamMember(name), phone: teamPhone(name) };
}
// Account manager: the owner of the client's latest sales deal, else the project's assignee.
// Project lead: the project's assignee.
export async function teamCard(clientId: string | null, projectAssignee: string | null): Promise<TeamContact[]> {
  const owner = clientId ? (await pool.query(
    `SELECT assignee_name FROM projects WHERE client_id = $1 AND COALESCE(pipeline_type, 'sales') = 'sales' AND deleted_at IS NULL AND COALESCE(assignee_name, '') <> '' ORDER BY updated_at DESC LIMIT 1`,
    [clientId]
  )).rows[0]?.assignee_name : null;
  return [contactFor(owner || projectAssignee, "Account manager"), contactFor(projectAssignee, "Project lead")].filter((c): c is TeamContact => !!c);
}
