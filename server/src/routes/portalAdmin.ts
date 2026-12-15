import { Router, Request, Response } from "express";
import pool from "../db";
import { requireAdmin, sessionUserName } from "../lib/roles";
import { PortalError, domainAllowed, isEmail, parseDomains, sendInvite } from "../lib/portal";
import { demoClause } from "../lib/demo";

// /api/external-access (F25, admins only): email domains and portal users for contractor companies,
// and the companies themselves. Clients use CAMS as their portal (EEST-010): no client invites,
// resends or reactivations here; their old accounts stay in the database, deactivated.

const router = Router();
router.use(requireAdmin);

type Kind = "clients" | "contractors";
const TABLE: Record<Kind, string> = { clients: "clients", contractors: "contractor_companies" };
const USER_COL: Record<Kind, string> = { clients: "client_id", contractors: "contractor_company_id" };
const ROLE: Record<Kind, string> = { clients: "client", contractors: "contractor" };

function sendError(res: Response, err: unknown, fallback: string, where: string) {
  if (err instanceof PortalError) return res.status(err.status).json({ error: err.message });
  const code = (err as { code?: string })?.code;
  if (code === "23505") return res.status(409).json({ error: "That email already has portal access (each address belongs to one company)" });
  if (code === "22P02") return res.status(404).json({ error: "Not found" });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: fallback });
}

const mapUser = (u: any) => ({ id: u.id, email: u.email, name: u.name || "", role: u.role, active: u.active, showDemo: u.show_demo, invitedBy: u.invited_by || undefined, invitedAt: u.invited_at || undefined, lastLogin: u.last_login || undefined });

const kindOf = (req: Request): Kind | null => (req.params.kind === "clients" || req.params.kind === "contractors" ? req.params.kind : null);
const CLIENTS_USE_CAMS = "Clients use CAMS as their portal now, so they can't be given EEST portal access";

// GET /api/external-access/contractors — contractor companies, with their users and projects.
router.get("/contractors", async (req: Request, res: Response) => {
  try {
    const rows = (await pool.query(
      `SELECT c.*,
         (SELECT COUNT(*) FROM external_users u WHERE u.contractor_company_id = c.id AND u.active)::int AS users,
         COALESCE((SELECT json_agg(DISTINCT jsonb_build_object('id', p.id, 'name', p.name)) FROM subcontractors s JOIN projects p ON p.id = s.project_id
                   WHERE s.contractor_company_id = c.id AND p.deleted_at IS NULL), '[]') AS projects
       FROM contractor_companies c WHERE TRUE${demoClause(req, "c.is_demo")} ORDER BY c.archived, lower(c.name)`
    )).rows;
    res.json(rows.map((c) => ({ id: c.id, name: c.name, emailDomains: c.email_domains, archived: c.archived, isDemo: c.is_demo || undefined, activeUsers: c.users, projects: c.projects })));
  } catch (err) {
    sendError(res, err, "Failed to load contractor companies", "GET /external-access/contractors");
  }
});

// POST /api/external-access/contractors { name, emailDomains }
router.post("/contractors", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 200) : "";
    if (!name) return res.status(400).json({ error: "Enter the company name" });
    const domains = parseDomains(req.body?.emailDomains);
    const row = (await pool.query(`INSERT INTO contractor_companies (name, email_domains) VALUES ($1, $2) RETURNING *`, [name, domains])).rows[0];
    res.status(201).json({ id: row.id, name: row.name, emailDomains: row.email_domains, archived: row.archived, activeUsers: 0, projects: [] });
  } catch (err) {
    sendError(res, err, "Failed to add the company", "POST /external-access/contractors");
  }
});

// PATCH /api/external-access/contractors/:id { name?, archived? }
router.patch("/contractors/:id", async (req: Request, res: Response) => {
  try {
    const { name, archived } = req.body || {};
    const row = (await pool.query(
      `UPDATE contractor_companies SET name = COALESCE($2, name), archived = COALESCE($3, archived), updated_at = NOW() WHERE id::text = $1 RETURNING *`,
      [req.params.id, typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : null, typeof archived === "boolean" ? archived : null]
    )).rows[0];
    if (!row) return res.status(404).json({ error: "Company not found" });
    res.json({ id: row.id, name: row.name, emailDomains: row.email_domains, archived: row.archived });
  } catch (err) {
    sendError(res, err, "Failed to save the company", "PATCH /external-access/contractors/:id");
  }
});

// GET /api/external-access/:kind/:id — the company's email domains and portal users.
router.get("/:kind/:id", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    const company = (await pool.query(`SELECT id, name, email_domains FROM ${TABLE[kind]} WHERE id::text = $1`, [req.params.id])).rows[0];
    if (!company) return res.status(404).json({ error: "Not found" });
    const users = (await pool.query(`SELECT * FROM external_users WHERE ${USER_COL[kind]} = $1 ORDER BY active DESC, lower(email)`, [company.id])).rows;
    res.json({ id: company.id, name: company.name, emailDomains: company.email_domains, users: users.map(mapUser) });
  } catch (err) {
    sendError(res, err, "Failed to load portal access", "GET /external-access/:kind/:id");
  }
});

// PUT /api/external-access/:kind/:id/domains { emailDomains }
router.put("/:kind/:id/domains", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    const domains = parseDomains(req.body?.emailDomains);
    const row = (await pool.query(`UPDATE ${TABLE[kind]} SET email_domains = $2 WHERE id::text = $1 RETURNING email_domains`, [req.params.id, domains])).rows[0];
    if (!row) return res.status(404).json({ error: "Not found" });
    res.json({ emailDomains: row.email_domains });
  } catch (err) {
    sendError(res, err, "Failed to save the domains", "PUT /external-access/:kind/:id/domains");
  }
});

// POST /api/external-access/:kind/:id/users { email, name } — invite someone at one of the
// company's domains. The invite email goes out whenever Graph and MAIL_SENDER are set.
router.post("/:kind/:id/users", async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    if (!kind) return res.status(404).json({ error: "Not found" });
    if (kind === "clients") return res.status(410).json({ error: CLIENTS_USE_CAMS });
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : null;
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
    const company = (await pool.query(`SELECT id, name, email_domains FROM ${TABLE[kind]} WHERE id::text = $1`, [req.params.id])).rows[0];
    if (!company) return res.status(404).json({ error: "Not found" });
    if (!company.email_domains?.length) return res.status(400).json({ error: "Add the company's email domain first" });
    if (!domainAllowed(email, company.email_domains)) return res.status(400).json({ error: `Only addresses at ${company.email_domains.map((d: string) => `@${d}`).join(" or ")} can be invited` });
    const row = (await pool.query(
      `INSERT INTO external_users (email, name, role, ${USER_COL[kind]}, invited_by, invited_at) VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING *`,
      [email, name, ROLE[kind], company.id, sessionUserName(req)]
    )).rows[0];
    const emailed = await sendInvite({ email, name }, company.name, sessionUserName(req));
    res.status(201).json({ ...mapUser(row), emailed });
  } catch (err) {
    sendError(res, err, "Failed to invite", "POST /external-access/:kind/:id/users");
  }
});

// PATCH /api/external-access/users/:userId { active?, name?, showDemo? }
router.patch("/users/:userId", async (req: Request, res: Response) => {
  try {
    const { active, name, showDemo } = req.body || {};
    if (active === true && (await pool.query(`SELECT 1 FROM external_users WHERE id::text = $1 AND role = 'client'`, [req.params.userId])).rows.length) return res.status(410).json({ error: CLIENTS_USE_CAMS });
    const row = (await pool.query(
      `UPDATE external_users SET active = COALESCE($2, active), name = COALESCE($3, name), show_demo = COALESCE($4, show_demo) WHERE id::text = $1 RETURNING *`,
      [req.params.userId, typeof active === "boolean" ? active : null, typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : null, typeof showDemo === "boolean" ? showDemo : null]
    )).rows[0];
    if (!row) return res.status(404).json({ error: "User not found" });
    res.json(mapUser(row));
  } catch (err) {
    sendError(res, err, "Failed to save", "PATCH /external-access/users/:userId");
  }
});

// POST /api/external-access/users/:userId/resend — send the invite again.
router.post("/users/:userId/resend", async (req: Request, res: Response) => {
  try {
    const u = (await pool.query(
      `SELECT u.*, COALESCE(c.name, k.name) AS company_name FROM external_users u LEFT JOIN clients c ON c.id = u.client_id LEFT JOIN contractor_companies k ON k.id = u.contractor_company_id WHERE u.id::text = $1 AND u.active AND u.role = 'contractor'`,
      [req.params.userId]
    )).rows[0];
    if (!u) return res.status(404).json({ error: "User not found or deactivated" });
    res.json({ emailed: await sendInvite({ email: u.email, name: u.name }, u.company_name, sessionUserName(req)) });
  } catch (err) {
    sendError(res, err, "Failed to resend", "POST /external-access/users/:userId/resend");
  }
});

export default router;
