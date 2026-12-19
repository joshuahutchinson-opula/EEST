import pool from "../db";
import { cams, CamsError, isCamsConfigured } from "./cams";
import { camsSlaFields } from "./sla";
import { logosForCams, mapLogos } from "./clientLogos";
import { keepClientSitesInStep } from "./camsSites";

// One client list with CAMS (INT-1). EEST owns the client record: a client created or renamed
// here, and a site created or renamed here, is sent to CAMS (as a client / zone) and linked by id
// (clients.cams_client_id, client_sites.cams_zone_id).
//
// Calls go through cams_outbox (INT-0): queued at save time, sent within a minute, retried with
// backoff, and shown with any error on Clients › CAMS (admins). A user's save never waits for
// CAMS. Rows are keyed by what they refer to, and the latest data is read at send time, so several
// edits before a send go as one. Demo clients never reach CAMS.

const MAX_ATTEMPTS = 12;
let running = false;

export type CamsOutboxKind = "client" | "site" | "device" | "device-removed" | "serviced" | "constraint-notice" | "handover-ready";

// payload is for what can't be read at send time (a deleted device).
export function queueCams(kind: CamsOutboxKind, ref: string, actor?: string | null, payload?: unknown): void {
  if (!isCamsConfigured()) return;
  pool.query(
    `INSERT INTO cams_outbox (kind, ref, actor, payload) VALUES ($1, $2, $3, $4)
     ON CONFLICT (kind, ref) WHERE status = 'pending' DO UPDATE SET next_try_at = NOW(), actor = COALESCE(EXCLUDED.actor, cams_outbox.actor), payload = COALESCE(EXCLUDED.payload, cams_outbox.payload)`,
    [kind, ref, actor || null, payload === undefined ? null : JSON.stringify(payload)]
  ).then(() => setImmediate(() => { void runCamsOutbox(); }))
    .catch((err) => console.error(`[cams-sync] Couldn't queue ${kind} ${ref}:`, err));
}

// INT-9: a CAMS client name used as a client code (up to 10 letters or digits), else none.
export const codeFromCamsName = (name: string): string | null => (/^[A-Za-z0-9]{1,10}$/.test(name.trim()) ? name.trim().toUpperCase() : null);

// Cross-app actions go on EEST's audit log (no project), as "<who> (via CAMS)" when CAMS did it.
export async function logCamsLink(event: string, details: string, userName = "Operations Center"): Promise<void> {
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, $1, $2, $3)`, [event, details, userName]).catch((err) => console.error("[cams-sync] audit failed:", err));
}

// An error retrying won't fix (e.g. a client that needs matching); the item is marked failed.
export class Permanent extends Error {}

type Sender = (ref: string, actor?: string, payload?: any) => Promise<void>;
// Other modules add their kinds (lib/camsDevices.ts: commissioned devices, INT-2).
export function registerCamsSender(kind: CamsOutboxKind, send: Sender): void { SENDERS[kind] = send; }

const SENDERS: Partial<Record<CamsOutboxKind, Sender>> = {
  // New client: created in CAMS and linked. Renamed or its SLA changed: updated in CAMS (EEST owns
  // the name and the maintenance SLA, EEST-015). INT-9: CAMS shows the client by its code, so the
  // CAMS name is the code and the full name goes as full_name (staff only there). A linked client
  // with no code keeps its CAMS name until it gets one; a new one can't be created without one.
  async client(ref, actor) {
    const c = (await pool.query(`SELECT id, name, code, cams_client_id, is_demo, maintenance_sla, sla_start, sla_end, sla_visits_per_year,
      logo_full, logo_full_dark, logo_icon, logo_icon_dark, logo_display, logos_updated_at FROM clients WHERE id::text = $1`, [ref])).rows[0];
    if (!c || c.is_demo) return;
    // INT-7: logos set in EEST go with the client; CAMS keeps its own when they're newer.
    const logos = c.logos_updated_at ? { logos: logosForCams(mapLogos(c)) } : {};
    const code = typeof c.code === "string" && c.code.trim() ? c.code.trim() : null;
    if (c.cams_client_id) {
      await cams("PUT", `/clients/${c.cams_client_id}`, { ...(code ? { name: code } : {}), full_name: c.name, eest_client_id: c.id, ...camsSlaFields(c), ...logos }, actor);
      // INT-24: CAMS's sites win if they differ.
      await keepClientSitesInStep(c.id);
      return;
    }
    if (!code) throw new Permanent(`Add a code to ${c.name} first: CAMS shows clients by their code`);
    try {
      const r = await cams<{ id: number }>("POST", "/clients", { name: code, full_name: c.name, eest_client_id: c.id, ...camsSlaFields(c), ...logos }, actor);
      await pool.query(`UPDATE clients SET cams_client_id = NULL WHERE cams_client_id = $1 AND id <> $2`, [r.id, c.id]);
      await pool.query(`UPDATE clients SET cams_client_id = $1 WHERE id = $2`, [r.id, c.id]);
      await logCamsLink("CAMS link", `Client ${c.name} created in CAMS as ${code} and linked (CAMS client ${r.id}).`);
    } catch (err) {
      if (err instanceof CamsError && err.body?.needs_match) throw new Permanent(`${err.message}`);
      throw err;
    }
  },
  // New or renamed site: the matching CAMS zone is created, linked or renamed.
  async site(ref, actor) {
    const s = (await pool.query(
      `SELECT s.id, s.name, s.cams_zone_id, c.cams_client_id, c.is_demo FROM client_sites s JOIN clients c ON c.id = s.client_id WHERE s.id::text = $1`, [ref]
    )).rows[0];
    if (!s || s.is_demo) return;
    if (!s.cams_client_id) throw new Error("Its client isn't linked to CAMS yet");
    const r = await cams<{ id: number }>("POST", "/zones", { client_id: s.cams_client_id, name: s.name, eest_site_id: s.id }, actor);
    if (r?.id && r.id !== s.cams_zone_id) {
      await pool.query(`UPDATE client_sites SET cams_zone_id = NULL WHERE cams_zone_id = $1 AND id <> $2`, [r.id, s.id]);
      await pool.query(`UPDATE client_sites SET cams_zone_id = $1 WHERE id = $2`, [r.id, s.id]);
    }
  },
};

// Sends one client now (Clients › CAMS "Create in CAMS"); throws CAMS's error.
export async function sendClientNow(clientId: string, actor?: string): Promise<void> {
  try { await SENDERS.client!(clientId, actor); } catch (err) { if (err instanceof Permanent) throw new CamsError(err.message, 409); throw err; }
}

export async function runCamsOutbox(): Promise<void> {
  if (running || !isCamsConfigured()) return;
  running = true;
  try {
    const due = (await pool.query(`SELECT id, kind, ref, attempts, actor, payload FROM cams_outbox WHERE status = 'pending' AND next_try_at <= NOW() ORDER BY id LIMIT 25`)).rows;
    for (const row of due) {
      try {
        const send = SENDERS[row.kind as CamsOutboxKind];
        if (!send) throw new Permanent(`Unknown kind ${row.kind}`);
        await send(row.ref, row.actor || undefined, row.payload || undefined);
        await pool.query(`UPDATE cams_outbox SET status = 'sent', sent_at = NOW(), last_error = NULL, attempts = attempts + 1 WHERE id = $1`, [row.id]);
        await pool.query(`DELETE FROM cams_outbox WHERE kind = $1 AND ref = $2 AND status = 'failed'`, [row.kind, row.ref]);
      } catch (err) {
        const attempts = row.attempts + 1;
        // A 4xx from CAMS (other than a key problem) won't fix itself by retrying.
        const permanent = err instanceof Permanent || (err instanceof CamsError && err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status));
        const failed = permanent || attempts >= MAX_ATTEMPTS;
        const waitMin = Math.min(360, 2 ** (attempts - 1));
        await pool.query(
          `UPDATE cams_outbox SET attempts = $2, last_error = $3, last_error_at = NOW(), status = $4, next_try_at = NOW() + ($5 || ' minutes')::interval WHERE id = $1`,
          [row.id, attempts, (err instanceof Error ? err.message : String(err)).slice(0, 500), failed ? "failed" : "pending", String(waitMin)]
        );
      }
    }
    await pool.query(`DELETE FROM cams_outbox WHERE status = 'sent' AND sent_at < NOW() - INTERVAL '30 days'`);
  } catch (err) {
    console.error("[cams-sync] Outbox run failed:", err);
  } finally {
    running = false;
  }
}

export function startCamsOutbox(): void {
  setTimeout(() => { void runCamsOutbox(); }, 30_000);
  setInterval(() => { void runCamsOutbox(); }, 60_000);
}

// For the admin status panel: last successful send, what's waiting, what gave up and why.
export async function camsSyncStatus() {
  const s = (await pool.query(
    `SELECT MAX(sent_at) AS last_sync, COUNT(*) FILTER (WHERE status = 'pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed FROM cams_outbox`
  )).rows[0];
  const problems = (await pool.query(
    `SELECT o.id, o.kind, o.ref, o.status, o.attempts, o.last_error, o.last_error_at,
            CASE o.kind WHEN 'client' THEN (SELECT name FROM clients WHERE id::text = o.ref) WHEN 'site' THEN (SELECT name FROM client_sites WHERE id::text = o.ref)
              WHEN 'device' THEN (SELECT d.name || ' (' || p.name || ')' FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id WHERE d.id::text = o.ref)
              WHEN 'device-removed' THEN o.payload->>'name'
              WHEN 'serviced' THEN (SELECT 'serviced ' || name FROM maintenance_items WHERE id::text = o.ref) END AS label
     FROM cams_outbox o WHERE o.status = 'failed' OR (o.status = 'pending' AND o.last_error IS NOT NULL) ORDER BY o.last_error_at DESC NULLS LAST LIMIT 20`
  )).rows;
  const closes = (await pool.query(`SELECT COUNT(*)::int AS n FROM tasks WHERE cams_sync_status = 'failed'`)).rows[0].n as number;
  return {
    configured: isCamsConfigured(),
    lastSync: s.last_sync as string | null, pending: s.pending as number, failed: s.failed as number, failedCloses: closes,
    problems: problems.map((p) => ({ id: p.id, kind: p.kind, label: p.label || p.ref, status: p.status, attempts: p.attempts, error: p.last_error, at: p.last_error_at })),
  };
}

export async function retryCamsOutbox(): Promise<number> {
  await pool.query(
    `DELETE FROM cams_outbox f WHERE f.status = 'failed' AND (f.id < (SELECT MAX(id) FROM cams_outbox g WHERE g.kind = f.kind AND g.ref = f.ref AND g.status = 'failed')
       OR EXISTS (SELECT 1 FROM cams_outbox p WHERE p.kind = f.kind AND p.ref = f.ref AND p.status = 'pending'))`
  );
  const r = await pool.query(`UPDATE cams_outbox SET status = 'pending', attempts = 0, next_try_at = NOW() WHERE status IN ('failed', 'pending')`);
  void runCamsOutbox();
  return r.rowCount ?? 0;
}
