import { Router, Request, Response } from "express";
import pool from "../db";
import { requireAdmin, sessionUserName } from "../lib/roles";
import { PortalError, isEmail, parseDomains, sendInvite } from "../lib/portal";
import { demoClause } from "../lib/demo";

// /api/external-access (F25, admins only): contractor companies and the named people who can sign
// in to the portal for them (Item D: no domain-based access; people who had access through a domain
// are listed under Review access until an admin keeps or removes them). Clients use CAMS as their
// portal (EEST-010): no client invites, resends or reactivations here; their old accounts stay in
// the database, deactivated.

const router = Router();
router.use(requireAdmin);

type Kind = "clients" | "contractors";
const TABLE: Record<Kind, string> = { clients: "clients", contractors: "contractor_companies" };
const USER_COL: Record<Kind, string> = { clients: "client_id", contractors: "contractor_company_id" };

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof PortalError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "23505") return res.status(409).json({ error: "That email already has portal access (each address belongs to one company)" });
  if (code === "22P02") return res.status(404).json({ error: "Not found" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

const mapUser = (u: any) => ({
  id: u.id, email: u.email, name: u.name || "", role: u.role, active: u.active, showDemo: u.show_demo,
  isMainContact: u.is_main_contact === true || undefined, needsAccessReview: u.needs_access_review === true || undefined,
  invitedBy: u.invited_by || undefined, invitedAt: u.invited_at || undefined, lastLogin: u.last_login || undefined,
});
const ymd = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : null);
const mapCompany = (c: any) => ({
  id: c.id, name: c.name, trade: c.trade || "", contactName: c.contact_name || "", contactEmail: c.contact_email || "", contactPhone: c.contact_phone || "",
  otherContacts: c.other_contacts || [], insuranceExpiry: ymd(c.insurance_expiry), notes: c.notes || "",
  emailDomains: c.email_domains || [], archived: c.archived, isDemo: c.is_demo || undefined,
  activeUsers: c.users ?? 0, reviewCount: c.review ?? 0, projects: c.projects ?? [],
});

const kindOf = (req: Request): Kind | null => (req.params.kind === "clients" || req.params.kind === "contractors" ? req.params.kind : null);
const CLIENTS_USE_CAMS = "Clients use CAMS as their portal now, so they can't be given EEST portal access";
const NAMED_ONLY = "Contractor portal access is for named people only: invite each person by email instead";

// ── Field checks ───────────────────────────────────────────────────────────
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
function dateOrNull(v: unknown, label: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new PortalError(`${label} must be a date (YYYY-MM-DD)`);
  return v;
}
// Other contacts are records on the company (name, role, email, phone), not portal access.
function otherContacts(v: unknown): { name: string; role: string; email: string; phone: string }[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new PortalError("Other contacts must be a list");
  if (v.length > 20) throw new PortalError("Up to 20 other contacts");
  return v.map((c: any) => ({ name: text(c?.name, 120), role: text(c?.role, 80), email: text(c?.email, 254).toLowerCase(), phone: text(c?.phone, 40) }))
    .filter((c) => c.name || c.email || c.phone)
    .map((c) => { if (c.email && !isEmail(c.email)) throw new PortalError(`"${c.email}" isn't an email address`); return c; });
}

const COMPANY_SELECT = `SELECT c.*,
   (SELECT COUNT(*) FROM external_users u WHERE u.contractor_company_id = c.id AND u.active)::int AS users,
   (SELECT COUNT(*) FROM external_users u WHERE u.contractor_company_id = c.id AND u.active AND u.needs_access_review)::int AS review,
   COALESCE((SELECT json_agg(DISTINCT jsonb_build_object('id', p.id, 'name', p.name)) FROM subcontractors s JOIN projects p ON p.id = s.project_id
             WHERE s.contractor_company_id = c.id AND p.deleted_at IS NULL), '[]') AS projects
 FROM contractor_companies c`;

// GET /api/external-access/contractors — contractor companies, with their details, people and projects.
router.get("/contractors", async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(`${COMPANY_SELECT} WHERE TRUE${demoClause(req, "c.is_demo")} ORDER BY c.archived, lower(c.name)`)).rows;
    res.json(rows.map(mapCompany));
  } catch (err) {
    sendError(res, err, "Failed to load contractor companies", "GET /external-access/contractors");
  }
});

// GET /api/external-access/review — people who had portal access through their company's email
// domain (before named-only access) and still need an admin to keep or remove them.
router.get("/review", async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `SELECT u.*, k.id AS company_id, k.name AS company_name FROM external_users u JOIN contractor_companies k ON k.id = u.contractor_company_id
       WHERE u.role = 'contractor' AND u.active AND u.needs_access_review AND NOT k.archived${demoClause(req, "k.is_demo")} ORDER BY lower(k.name), lower(u.email)`
    )).rows;
    res.json(rows.map((u) => ({ ...mapUser(u), companyId: u.company_id, companyName: u.company_name })));
  } catch (err) {
    sendError(res, err, "Failed to load the review list", "GET /external-access/review");
  }
});

// POST /api/external-access/contractors { name, trade, contactName, contactEmail, contactPhone,
// otherContacts?, insuranceExpiry?, notes? } — adds the company and invites its main contact.
router.post("/contractors", async (req: Request, res: Response) => {
  const b = req.body || {};
  const name = text(b.name, 200);
  const contactName = text(b.contactName, 120);
  const contactEmail = text(b.contactEmail, 254).toLowerCase();
  let fields: { others: ReturnType<typeof otherContacts>; insurance: string | null };
  try {
    if (!name) throw new PortalError("Enter the company name");
    if (!contactName) throw new PortalError("Enter the main contact's name");
    if (!isEmail(contactEmail)) throw new PortalError("Enter the main contact's email address");
    fields = { others: otherContacts(b.otherContacts), insurance: dateOrNull(b.insuranceExpiry, "Insurance expiry") };
  } catch (err) {
    return sendError(res, err, "Failed to add the company", "POST /external-access/contractors");
  }
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const company = (await db.query(
      `INSERT INTO contractor_companies (name, trade, contact_name, contact_email, contact_phone, other_contacts, insurance_expiry, notes)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING *`,
      [name, text(b.trade, 80) || null, contactName, contactEmail, text(b.contactPhone, 40) || null, JSON.stringify(fields.others), fields.insurance, text(b.notes, 2000) || null]
    )).rows[0];
    await db.query(
      `INSERT INTO external_users (email, name, role, contractor_company_id, invited_by, invited_at, is_main_contact, needs_access_review)
       VALUES ($1, $2, 'contractor', $3, $4, NOW(), TRUE, FALSE)`,
      [contactEmail, contactName, company.id, sessionUserName(req)]
    );
    await db.query("COMMIT");
    const emailed = await sendInvite({ email: contactEmail, name: contactName }, company.name, sessionUserName(req));
    res.status(201).json({ ...mapCompany({ ...company, users: 1, review: 0, projects: [] }), emailed });
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    sendError(res, err, "Failed to add the company", "POST /external-access/contractors");
  } finally {
    db.release();
  }
});

// PATCH /api/external-access/contractors/:id { name?, trade?, contactName?, contactEmail?, contactPhone?,
// otherContacts?, insuranceExpiry?, notes?, archived? } — archived: true deactivates the company,
// which signs all its people out at once.
router.patch("/contractors/:id", async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    const sets: string[] = [];
    const params: unknown[] = [req.params.id];
    const set = (sql: string, v: unknown) => { params.push(v); sets.push(sql.replace("?", `$${params.length}`)); };
    if (has("name")) { const v = text(b.name, 200); if (!v) throw new PortalError("Enter the company name"); set("name = ?", v); }
    if (has("trade")) set("trade = ?", text(b.trade, 80) || null);
    if (has("contactName")) set("contact_name = ?", text(b.contactName, 120) || null);
    if (has("contactEmail")) { const v = text(b.contactEmail, 254).toLowerCase(); if (v && !isEmail(v)) throw new PortalError("Enter a valid email address"); set("contact_email = ?", v || null); }
    if (has("contactPhone")) set("contact_phone = ?", text(b.contactPhone, 40) || null);
    if (has("otherContacts")) set("other_contacts = ?::jsonb", JSON.stringify(otherContacts(b.otherContacts)));
    if (has("insuranceExpiry")) {
      set("insurance_expiry = ?::date", dateOrNull(b.insuranceExpiry, "Insurance expiry"));
      // A new expiry date gets its own reminder.
      sets.push(`insurance_reminded_for = CASE WHEN insurance_expiry IS NOT DISTINCT FROM $${params.length}::date THEN insurance_reminded_for END`);
    }
    if (has("notes")) set("notes = ?", text(b.notes, 2000) || null);
    if (has("archived")) { if (typeof b.archived !== "boolean") throw new PortalError("archived must be true or false"); set("archived = ?", b.archived); }
    if (!sets.length) throw new PortalError("Nothing to change");
    const row = (await pool.query(`UPDATE contractor_companies SET ${sets.join(", ")}, updated_at = NOW() WHERE id::text = $1 RETURNING id`, params)).rows[0];
    if (!row) return res.status(404).json({ error: "Company not found" });
    res.json(mapCompany((await pool.query(`${COMPANY_SELECT} WHERE c.id = $1`, [row.id])).rows[0]));
  } catch (err) {
    sendError(res, err, "Failed to save the company", "PATCH /external-access/contractors/:id");
  }
});

// GET /api/external-access/:kind/:id — the company and its portal people.
router.get("/:kind/:id", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    const company = (await pool.query(`SELECT id, name, email_domains FROM ${TABLE[kind]} WHERE id::text = $1`, [req.params.id])).rows[0];
    if (!company) return res.status(404).json({ error: "Not found" });
    const users = (await pool.query(`SELECT * FROM external_users WHERE ${USER_COL[kind]} = $1 ORDER BY active DESC, ${kind === "contractors" ? "is_main_contact DESC, " : ""}lower(email)`, [company.id])).rows;
    res.json({ id: company.id, name: company.name, emailDomains: company.email_domains, users: users.map(mapUser) });
  } catch (err) {
    sendError(res, err, "Failed to load portal access", "GET /external-access/:kind/:id");
  }
});

// PUT /api/external-access/:kind/:id/domains { emailDomains } — kept for client records; contractor
// access no longer goes by domain.
router.put("/:kind/:id/domains", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    if (kind === "contractors") return res.status(410).json({ error: NAMED_ONLY });
    const domains = parseDomains(req.body?.emailDomains);
    const row = (await pool.query(`UPDATE ${TABLE[kind]} SET email_domains = $2 WHERE id::text = $1 RETURNING email_domains`, [req.params.id, domains])).rows[0];
    if (!row) return res.status(404).json({ error: "Not found" });
    res.json({ emailDomains: row.email_domains });
  } catch (err) {
    sendError(res, err, "Failed to save the domains", "PUT /external-access/:kind/:id/domains");
  }
});

// POST /api/external-access/:kind/:id/users { email, name } — invite a named person (any address).
// Someone deactivated at the same company is reactivated. The invite email goes out whenever Graph
// and MAIL_SENDER are set.
router.post("/:kind/:id/users", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    if (kind === "clients") return res.status(410).json({ error: CLIENTS_USE_CAMS });
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : null;
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
    if (!name) return res.status(400).json({ error: "Enter the person's name" });
    const company = (await pool.query(`SELECT id, name, archived FROM contractor_companies WHERE id::text = $1`, [req.params.id])).rows[0];
    if (!company) return res.status(404).json({ error: "Not found" });
    if (company.archived) return res.status(400).json({ error: "Reactivate the company first" });
    const existing = (await pool.query(`SELECT * FROM external_users WHERE lower(email) = $1`, [email])).rows[0];
    let row;
    if (existing && existing.contractor_company_id === company.id) {
      if (existing.active) return res.status(409).json({ error: "That person already has access" });
      row = (await pool.query(
        `UPDATE external_users SET active = TRUE, name = $2, invited_by = $3, invited_at = NOW(), needs_access_review = FALSE WHERE id = $1 RETURNING *`,
        [existing.id, name, sessionUserName(req)]
      )).rows[0];
    } else {
      row = (await pool.query(
        `INSERT INTO external_users (email, name, role, contractor_company_id, invited_by, invited_at, needs_access_review) VALUES ($1, $2, 'contractor', $3, $4, NOW(), FALSE) RETURNING *`,
        [email, name, company.id, sessionUserName(req)]
      )).rows[0];
    }
    const emailed = await sendInvite({ email, name }, company.name, sessionUserName(req));
    res.status(201).json({ ...mapUser(row), emailed });
  } catch (err) {
    sendError(res, err, "Failed to invite", "POST /external-access/:kind/:id/users");
  }
});

// PATCH /api/external-access/users/:userId { active?, name?, showDemo?, reviewed?, isMainContact? }
// active: false signs the person out at once. reviewed: true keeps someone from the Review access
// list. isMainContact: true makes them the company's main contact (and its contact details).
router.patch("/users/:userId", async (req: Request, res: Response) => {
  try {
    const { active, name, showDemo, reviewed, isMainContact } = req.body || {};
    const user = (await pool.query(`SELECT * FROM external_users WHERE id::text = $1`, [req.params.userId])).rows[0];
    if (!user) return res.status(404).json({ error: "User not found" });
    if (active === true && user.role === "client") return res.status(410).json({ error: CLIENTS_USE_CAMS });
    if (isMainContact === true && !user.active && active !== true) return res.status(400).json({ error: "Reactivate them first" });
    let row = (await pool.query(
      `UPDATE external_users SET active = COALESCE($2, active), name = COALESCE($3, name), show_demo = COALESCE($4, show_demo),
              needs_access_review = CASE WHEN $5::boolean OR $2::boolean = FALSE THEN FALSE ELSE needs_access_review END,
              is_main_contact = CASE WHEN $2::boolean = FALSE THEN FALSE ELSE is_main_contact END
       WHERE id = $1 RETURNING *`,
      [user.id, typeof active === "boolean" ? active : null, typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : null, typeof showDemo === "boolean" ? showDemo : null, reviewed === true]
    )).rows[0];
    if (isMainContact === true && row.role === "contractor") {
      await pool.query(`UPDATE external_users SET is_main_contact = (id = $1) WHERE contractor_company_id = $2`, [row.id, row.contractor_company_id]);
      await pool.query(`UPDATE contractor_companies SET contact_name = $2, contact_email = $3, updated_at = NOW() WHERE id = $1`, [row.contractor_company_id, row.name, row.email]);
      row = (await pool.query(`SELECT * FROM external_users WHERE id = $1`, [row.id])).rows[0];
    }
    res.json(mapUser(row));
  } catch (err) {
    sendError(res, err, "Failed to save", "PATCH /external-access/users/:userId");
  }
});

// POST /api/external-access/users/:userId/resend — send the invite again.
router.post("/users/:userId/resend", async (req: Request, res: Response) => {
  try {
    const u = (await pool.query(
      `SELECT u.*, k.name AS company_name FROM external_users u JOIN contractor_companies k ON k.id = u.contractor_company_id WHERE u.id::text = $1 AND u.active AND u.role = 'contractor' AND NOT k.archived`,
      [req.params.userId]
    )).rows[0];
    if (!u) return res.status(404).json({ error: "User not found or deactivated" });
    res.json({ emailed: await sendInvite({ email: u.email, name: u.name }, u.company_name, sessionUserName(req)) });
  } catch (err) {
    sendError(res, err, "Failed to resend", "POST /external-access/users/:userId/resend");
  }
});

export default router;
