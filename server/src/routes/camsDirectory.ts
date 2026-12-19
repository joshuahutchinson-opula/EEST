import { Router, Request, Response, NextFunction } from "express";
import pool from "../db";
import { checkIntegrationKey } from "../lib/integrationKey";
import { codeFromCamsName, logCamsLink } from "../lib/camsSync";
import { siteNameCase } from "../lib/siteName";
import { ingestServiceDue } from "../lib/maintenance";
import { ingestRenewals, requestRenewalQuote } from "../lib/renewals";
import { clientSummary } from "../lib/clientSummary";
import { applyCamsLogos } from "../lib/clientLogos";

// One client list (INT-1), CAMS → EEST: a client or zone created in CAMS. CAMS's server calls these
// with the shared X-Integration-Key (no user). Each returns the EEST id CAMS stores for the link.
// A client EEST already has under that name is not linked automatically: it's refused (409,
// needs_match) and waits for an admin to match it on Clients › CAMS.
const router = Router();
const keyed = (req: Request, res: Response, next: NextFunction) => { if (checkIntegrationKey(req, res)) next(); };

const VIA = "CAMS (via CAMS)";
const posInt = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// POST /api/integrations/cams/clients { cams_client_id, name }
router.post("/clients", keyed, async (req: Request, res: Response) => {
  const camsId = posInt(req.body?.cams_client_id);
  const name = text(req.body?.name, 200);
  if (!camsId || !name) return res.status(400).json({ error: "cams_client_id and name are required" });
  try {
    const linked = (await pool.query(`SELECT id FROM clients WHERE cams_client_id = $1`, [camsId])).rows[0];
    if (linked) return res.json({ eest_client_id: linked.id });
    // INT-9: CAMS names clients by their code, so the name is matched against codes too.
    const same = (await pool.query(`SELECT id FROM clients WHERE lower(trim(name)) = lower($1) OR lower(trim(code)) = lower($1)`, [name])).rows[0];
    if (same) return res.status(409).json({ error: `Operations Center already has a client called ${name}. An admin can match them on Clients › CAMS.`, needs_match: true });
    // Its CAMS name becomes its code (when it can be one) and its name until an admin adds the full name.
    const code = codeFromCamsName(name);
    const created = (await pool.query(`INSERT INTO clients (name, code, cams_client_id, full_name_needed) VALUES ($1, $2, $3, TRUE) RETURNING id`, [name, code, camsId])).rows[0];
    await logCamsLink("CAMS link", `Client ${name} created from CAMS and linked (CAMS client ${camsId}).`, VIA);
    res.status(201).json({ eest_client_id: created.id });
  } catch (err) {
    console.error("POST /integrations/cams/clients error:", err);
    res.status(500).json({ error: "Failed to create the client" });
  }
});

// PUT /api/integrations/cams/clients/logos { cams_client_id, logos } — INT-7: logos changed in CAMS's
// client form (or a client just linked). Applied when newer than EEST's own (latest change wins).
router.put("/clients/logos", keyed, async (req: Request, res: Response) => {
  const camsId = posInt(req.body?.cams_client_id);
  if (!camsId) return res.status(400).json({ error: "cams_client_id is required" });
  try {
    const client = (await pool.query(`SELECT id, name FROM clients WHERE cams_client_id = $1`, [camsId])).rows[0];
    if (!client) return res.status(409).json({ error: "That CAMS client isn't linked to an Operations Center client yet" });
    const applied = await applyCamsLogos(client.id, req.body?.logos);
    if (applied) await logCamsLink("CAMS link", `Logos for ${client.name} updated from CAMS.`, VIA);
    res.json({ applied });
  } catch (err) {
    console.error("PUT /integrations/cams/clients/logos error:", err);
    res.status(500).json({ error: "Failed to save the logos" });
  }
});

// POST /api/integrations/cams/sites { cams_client_id, cams_zone_id, name }
router.post("/sites", keyed, async (req: Request, res: Response) => {
  const camsClientId = posInt(req.body?.cams_client_id);
  const zoneId = posInt(req.body?.cams_zone_id);
  const name = siteNameCase(text(req.body?.name, 200) || "");
  if (!camsClientId || !zoneId || !name) return res.status(400).json({ error: "cams_client_id, cams_zone_id and name are required" });
  try {
    const client = (await pool.query(`SELECT id, name FROM clients WHERE cams_client_id = $1`, [camsClientId])).rows[0];
    if (!client) return res.status(409).json({ error: "That CAMS client isn't linked to an Operations Center client yet" });
    const linked = (await pool.query(`SELECT id, name FROM client_sites WHERE cams_zone_id = $1`, [zoneId])).rows[0];
    if (linked) {
      // INT-24: CAMS's name wins for a linked site.
      if (linked.name !== name) {
        await pool.query(`UPDATE client_sites SET name = $2, updated_at = NOW() WHERE id = $1`, [linked.id, name]);
        await pool.query(`UPDATE install_zones SET name = $2 WHERE site_id = $1`, [linked.id, name]);
        await logCamsLink("CAMS link", `Site ${linked.name} (${client.name}) renamed to ${name}, as in CAMS.`, VIA);
      }
      return res.json({ eest_site_id: linked.id });
    }
    const same = (await pool.query(`SELECT id, cams_zone_id FROM client_sites WHERE client_id = $1 AND lower(trim(name)) = lower($2)`, [client.id, name])).rows[0];
    if (same && same.cams_zone_id) return res.status(409).json({ error: `Site ${name} is already linked to another CAMS site` });
    if (same) {
      await pool.query(`UPDATE client_sites SET cams_zone_id = $1, updated_at = NOW() WHERE id = $2`, [zoneId, same.id]);
      await logCamsLink("CAMS link", `Site ${name} (${client.name}) linked to its CAMS site.`, VIA);
      return res.json({ eest_site_id: same.id });
    }
    const created = (await pool.query(`INSERT INTO client_sites (client_id, name, cams_zone_id) VALUES ($1, $2, $3) RETURNING id`, [client.id, name, zoneId])).rows[0];
    await logCamsLink("CAMS link", `Site ${name} (${client.name}) created from a CAMS site and linked.`, VIA);
    res.status(201).json({ eest_site_id: created.id });
  } catch (err) {
    console.error("POST /integrations/cams/sites error:", err);
    res.status(500).json({ error: "Failed to create the site" });
  }
});

// POST /api/integrations/cams/service-due { window_days, clients: [{ cams_client_id, name, zones: [{ zone_id, zone,
// assets: [{ type, id, name, next_service_due, eest_device_id }] }] }] } — CAMS's daily list of assets
// due for service (INT-3). Books maintenance visits for SLA clients and SLA leads for the rest.
router.post("/service-due", keyed, async (req: Request, res: Response) => {
  const clients = Array.isArray(req.body?.clients) ? req.body.clients : null;
  if (!clients) return res.status(400).json({ error: "clients must be a list" });
  try {
    const result = await ingestServiceDue(clients.filter((c: any) => posInt(c?.cams_client_id)).map((c: any) => ({ cams_client_id: Number(c.cams_client_id), name: c.name, zones: Array.isArray(c.zones) ? c.zones : [] })));
    res.json(result);
  } catch (err) {
    console.error("POST /integrations/cams/service-due error:", err);
    res.status(500).json({ error: "Failed to book maintenance visits" });
  }
});

// POST /api/integrations/cams/renewals { window_days, clients: [{ cams_client_id, name, items: [{ key, name,
// type, label, site, expiry_date }] }] } — CAMS's daily list of warranties and MSAs expiring in the
// next 90 days (INT-4). One renewal lead per client per quarter.
router.post("/renewals", keyed, async (req: Request, res: Response) => {
  const clients = Array.isArray(req.body?.clients) ? req.body.clients : null;
  if (!clients) return res.status(400).json({ error: "clients must be a list" });
  try {
    res.json(await ingestRenewals(clients.filter((c: any) => posInt(c?.cams_client_id)).map((c: any) => ({ cams_client_id: Number(c.cams_client_id), name: c.name, items: Array.isArray(c.items) ? c.items.slice(0, 2000) : [] }))));
  } catch (err) {
    console.error("POST /integrations/cams/renewals error:", err);
    res.status(500).json({ error: "Failed to update renewal leads" });
  }
});

// POST /api/integrations/cams/renewals/quote-request { cams_client_id, items: [{ key, name, type, label,
// site, expiry_date }], user: { name, email } } — the client asked for a renewal quote from CAMS
// (FEAT-006): the items go on the client's renewal lead, marked "Client requested a quote via CAMS".
router.post("/renewals/quote-request", keyed, async (req: Request, res: Response) => {
  const camsId = posInt(req.body?.cams_client_id);
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
  const email = typeof req.body?.user?.email === "string" ? req.body.user.email.trim().slice(0, 200) : "";
  const name = typeof req.body?.user?.name === "string" && req.body.user.name.trim() ? req.body.user.name.trim().slice(0, 120) : email;
  if (!camsId || !items.length || !email) return res.status(400).json({ error: "cams_client_id, items and user.email are required" });
  try {
    const r = await requestRenewalQuote(camsId, items, { name, email });
    if (!r.clientFound) return res.status(404).json({ error: "Client not found" });
    res.json(r);
  } catch (err) {
    console.error("POST /integrations/cams/renewals/quote-request error:", err);
    res.status(500).json({ error: "Failed to record the quote request" });
  }
});

// GET /api/integrations/cams/client-summary?client=<eest id>&month=YYYY-MM — the EEST sections of
// CAMS's monthly client report (INT-6): projects, maintenance and service times. No prices.
router.get("/client-summary", keyed, async (req: Request, res: Response) => {
  const id = String(req.query.client || "");
  const month = String(req.query.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: "month must be YYYY-MM" });
  try {
    const client = (await pool.query(`SELECT id, name FROM clients WHERE id::text = $1`, [id])).rows[0];
    if (!client) return res.status(404).json({ error: "Client not found" });
    const summary = await clientSummary(client.id, month);
    await logCamsLink("Client report", `Monthly report sections for ${client.name} (${month}) sent to CAMS.`, VIA);
    res.json({ client: { id: client.id, name: client.name }, ...summary });
  } catch (err) {
    console.error("GET /integrations/cams/client-summary error:", err);
    res.status(500).json({ error: "Failed to build the client summary" });
  }
});

export default router;
