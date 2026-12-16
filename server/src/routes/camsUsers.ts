import { Router, Request, Response } from "express";
import pool from "../db";
import { cams, CamsError, isCamsConfigured } from "../lib/cams";
import { sendClientNow } from "../lib/camsSync";
import { requireAdmin, sessionUserName } from "../lib/roles";

// CAMS client portal users, managed from EEST (INT-8). CAMS keeps the accounts, sign-in and
// passwords; these routes relay to CAMS's own admin user routes with the shared integration key,
// so the checks, invite and reset emails and activity entries are CAMS's own ("<admin> (via
// Operations Center)"). Nothing is copied into EEST: every read is live from CAMS. Admins only
// (ADMIN_EMAILS), checked here on the server. Passwords and reset links never come back to EEST.
const router = Router();
router.use(requireAdmin);

export interface CamsPortalUser {
  id: number; email: string; first_name: string | null; last_name: string | null; role: "client_admin" | "client_user";
  status: string; created_at: string; onboarded_at: string | null; client_id: number; client_name: string; zones: string[];
}
export interface CamsPortalInvite {
  id: number; email: string; first_name: string | null; last_name: string | null; role: "client_admin" | "client_user";
  client_id: number; client_name: string; expires_at: string; created_at: string; zones: string[];
}

const posInt = (v: unknown): number | null => (/^\d+$/.test(String(v ?? "")) && Number(v) > 0 && Number(v) < 2147483647 ? Number(v) : null);
const actor = (req: Request) => sessionUserName(req);

function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof CamsError) return res.status(err.status).json({ error: err.message });
  console.error(`${what} error:`, err);
  res.status(500).json({ error: `Failed to ${what}` });
}

// The CAMS client of an EEST client, or null (not linked yet).
async function camsClientOf(clientId: string): Promise<number | null> {
  const row = (await pool.query(`SELECT cams_client_id FROM clients WHERE id::text = $1`, [clientId])).rows[0];
  return row?.cams_client_id ?? null;
}

// EEST clients by their CAMS id, to label and link the all-users view.
async function eestClientsByCamsId(): Promise<Map<number, { id: string; name: string }>> {
  const rows = (await pool.query(`SELECT id, name, cams_client_id FROM clients WHERE cams_client_id IS NOT NULL`)).rows;
  return new Map(rows.map((r) => [Number(r.cams_client_id), { id: String(r.id), name: r.name }]));
}

const withEest = <T extends { client_id: number }>(rows: T[], map: Map<number, { id: string; name: string }>) =>
  rows.map((r) => ({ ...r, eest_client_id: map.get(r.client_id)?.id ?? null, eest_client_name: map.get(r.client_id)?.name ?? null }));

// GET /api/cams-users?client=<eestClientId> — that client's users, invites and CAMS zones. Without
// client: every client's users and invites (Clients › Portal users).
router.get("/", async (req: Request, res: Response) => {
  if (!isCamsConfigured()) return res.status(503).json({ error: "CAMS isn't configured" });
  try {
    const clientId = typeof req.query.client === "string" ? req.query.client : "";
    if (clientId) {
      const camsId = await camsClientOf(clientId);
      if (!camsId) return res.status(409).json({ error: "Link to CAMS first", notLinked: true });
      const [data, zones] = await Promise.all([
        cams<{ users: CamsPortalUser[]; invites: CamsPortalInvite[] }>("GET", `/users?client_id=${camsId}`),
        cams<{ id: number; name: string }[]>("GET", `/zones?client_id=${camsId}`),
      ]);
      return res.json({ camsClientId: camsId, users: data.users, invites: data.invites, zones });
    }
    const [data, map] = await Promise.all([cams<{ users: CamsPortalUser[]; invites: CamsPortalInvite[] }>("GET", "/users"), eestClientsByCamsId()]);
    res.json({ users: withEest(data.users, map), invites: withEest(data.invites, map) });
  } catch (err) { sendError(res, err, "load portal users"); }
});

// POST /api/cams-users/invite { client, firstName, lastName, email, role, zoneIds }
// A client added a moment ago may not be in CAMS yet: it's sent now first.
router.post("/invite", async (req: Request, res: Response) => {
  const b = req.body || {};
  const clientId = typeof b.client === "string" ? b.client : "";
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  const firstName = typeof b.firstName === "string" ? b.firstName.trim() : "";
  const lastName = typeof b.lastName === "string" ? b.lastName.trim() : "";
  const role = b.role === "client_admin" || b.role === "client_user" ? b.role : null;
  if (!clientId || !role) return res.status(400).json({ error: "client and role are required" });
  if (!firstName || !lastName) return res.status(400).json({ error: "First and last name are required" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address" });
  const zoneIds = role === "client_user" && Array.isArray(b.zoneIds) ? b.zoneIds.map(posInt).filter((n: number | null): n is number => n != null) : [];
  try {
    let camsId = await camsClientOf(clientId);
    if (!camsId) {
      await sendClientNow(clientId, actor(req)).catch(() => undefined);
      camsId = await camsClientOf(clientId);
    }
    if (!camsId) return res.status(409).json({ error: "Link to CAMS first", notLinked: true });
    await cams("POST", "/users/invite", { client_id: camsId, role, email, first_name: firstName, last_name: lastName, zone_ids: zoneIds }, actor(req));
    res.status(201).json({ success: true });
  } catch (err) { sendError(res, err, "send the invite"); }
});

// Per user. Each is CAMS's own admin route.
const userAction = (method: "PUT" | "POST" | "DELETE", path: (id: number) => string, body: (req: Request) => unknown, what: string) =>
  async (req: Request, res: Response) => {
    const id = posInt(req.params.id);
    if (!id) return res.status(404).json({ error: "Not found" });
    try { await cams(method, path(id), body(req), actor(req)); res.json({ success: true }); } catch (err) { sendError(res, err, what); }
  };

router.put("/:id/zones", userAction("PUT", (id) => `/my-team/${id}/zones`,
  (req) => ({ zone_ids: Array.isArray(req.body?.zoneIds) ? req.body.zoneIds.map(posInt).filter((n: number | null) => n != null) : [] }), "update zones"));
router.put("/:id/name", userAction("PUT", (id) => `/my-team/${id}/name`,
  (req) => ({ first_name: req.body?.firstName, last_name: req.body?.lastName }), "update the name"));
router.put("/:id/status", (req, res, next) => {
  if (req.body?.status !== "active" && req.body?.status !== "disabled") return res.status(400).json({ error: "status must be active or disabled" });
  next();
}, userAction("PUT", (id) => `/users/${id}/status`, (req) => ({ status: req.body.status }), "update the user"));
router.post("/:id/password-reset", userAction("POST", (id) => `/users/${id}/send-password-reset`, () => undefined, "send the password reset"));
router.post("/:id/reset-walkthrough", userAction("POST", (id) => `/users/${id}/reset-onboarding`, () => undefined, "reset the walkthrough"));
router.delete("/:id", userAction("DELETE", (id) => `/users/${id}`, () => undefined, "remove the user"));
router.post("/invites/:id/resend", userAction("POST", (id) => `/invites/${id}/resend`, () => undefined, "resend the invite"));
router.delete("/invites/:id", userAction("DELETE", (id) => `/invites/${id}`, () => undefined, "revoke the invite"));

export default router;
