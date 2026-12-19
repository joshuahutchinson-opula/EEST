import { camsPublicUrl, clientSafeCamsUrl } from "./camsPublicUrl";
import pool from "../db";
import { cams, CamsError, isCamsConfigured } from "./cams";
import { teamDirectory } from "./team";

// CAMS service requests ↔ EEST support tasks (F26). CAMS posts each request to EEST when it's
// created or changes; EEST keeps one task per request on the client's Support item. Completing
// that task in EEST closes the request in CAMS, retried until CAMS accepts it.

// A service request as CAMS stores it (service_requests row), plus the CAMS link it sends.
export interface CamsRequest {
  id: number;
  sr_id?: string | null;
  client_id?: number | null;
  client?: string | null;
  site?: string | null;
  category?: string | null;
  subject?: string | null;
  body?: string | null;
  priority?: string | null;
  status?: string | null;
  created_by?: string | null;
  assigned_to?: string | null;
  url?: string | null;
}

// CAMS statuses that end a request.
const CLOSED_STATUSES = ["resolved", "retracted"];
export const isClosedInCams = (status: unknown) => CLOSED_STATUSES.includes(String(status || "").trim().toLowerCase());

const PRIORITY: Record<string, string> = { critical: "high", urgent: "high", high: "high", medium: "medium", normal: "medium", low: "low" };

// The request's CAMS link, always the public address (INT-18): never localhost or azurewebsites.
function camsLink(r: CamsRequest): string {
  if (typeof r.url === "string" && /^https?:\/\//.test(r.url)) return clientSafeCamsUrl(r.url);
  return camsPublicUrl();
}

// The first CAMS assignee who is on the EEST team (CAMS stores "Roger, Akeem"), by name.
function assigneeFor(assignedTo: unknown): string | null {
  const names = String(assignedTo || "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s && s !== "unassigned");
  const team = teamDirectory();
  for (const n of names) {
    const m = team.find((t) => t.name.toLowerCase() === n);
    if (m) return m.name;
  }
  return null;
}

export function parseCamsRequest(body: any): CamsRequest | null {
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const clientId = Number(body?.client_id);
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? null : String(v));
  return {
    id,
    sr_id: str(body.sr_id), client_id: Number.isInteger(clientId) && clientId > 0 ? clientId : null, client: str(body.client),
    site: str(body.site), category: str(body.category), subject: str(body.subject), body: str(body.body),
    priority: str(body.priority), status: str(body.status), created_by: str(body.created_by), assigned_to: str(body.assigned_to), url: str(body.url),
  };
}

// The client's Support item: its latest live Support-stage project, or a new "<Client> – Support".
export async function supportProjectFor(clientId: string): Promise<string> {
  const found = await pool.query(
    `SELECT id FROM projects WHERE client_id = $1 AND pipeline_type = 'project' AND project_stage = 'support' AND deleted_at IS NULL AND NOT is_demo
     ORDER BY updated_at DESC LIMIT 1`,
    [clientId]
  );
  if (found.rows.length) return found.rows[0].id;
  const client = (await pool.query(`SELECT name FROM clients WHERE id = $1`, [clientId])).rows[0];
  const created = await pool.query(
    `INSERT INTO projects (name, client, client_id, stage, risk, pipeline_type, project_stage, summary, stage_history)
     VALUES ($1, $2, $3, 'win', 'low', 'project', 'support', 'Service requests from CAMS.', $4) RETURNING id`,
    [`${client.name} – Support`, client.name, clientId, JSON.stringify([{ stage: "support", date: new Date().toISOString() }])]
  );
  return created.rows[0].id;
}

export type IngestResult = { taskId: string; created: boolean } | { unmatched: true };

// Creates or updates the task for one request. Requests for a CAMS client that isn't linked to an
// EEST client wait in cams_unmatched_requests. A request closed in CAMS completes its task; other
// CAMS status changes leave the EEST status alone (EEST's own progress wins).
export async function ingestCamsRequest(r: CamsRequest): Promise<IngestResult> {
  const existing = (await pool.query(`SELECT id, status, project_id FROM tasks WHERE cams_request_id = $1`, [r.id])).rows[0];
  const client = r.client_id ? (await pool.query(`SELECT id FROM clients WHERE cams_client_id = $1`, [r.client_id])).rows[0] : undefined;
  if (!existing && !client) {
    await pool.query(
      `INSERT INTO cams_unmatched_requests (cams_request_id, cams_client_id, cams_client_name, payload) VALUES ($1, $2, $3, $4)
       ON CONFLICT (cams_request_id) DO UPDATE SET cams_client_id = EXCLUDED.cams_client_id, cams_client_name = EXCLUDED.cams_client_name, payload = EXCLUDED.payload, received_at = NOW()`,
      [r.id, r.client_id ?? null, r.client ?? null, JSON.stringify(r)]
    );
    return { unmatched: true };
  }
  await pool.query(`DELETE FROM cams_unmatched_requests WHERE cams_request_id = $1`, [r.id]);

  const code = r.sr_id || `SR #${r.id}`;
  const title = `${code}: ${r.subject || "Service request"}`;
  const description = [r.body, r.site ? `Site: ${r.site}` : null, r.category ? `Category: ${r.category}` : null].filter(Boolean).join("\n") || null;
  const priority = PRIORITY[String(r.priority || "").toLowerCase()] || "medium";
  const closed = isClosedInCams(r.status);
  const common = [r.id, title, description, priority, r.sr_id ?? null, camsLink(r), r.created_by ?? null, r.status ?? null];

  if (existing) {
    // Closed in CAMS: complete the task, nothing to send back. Already-complete tasks keep their sync state.
    const result = await pool.query(
      `UPDATE tasks SET title = $2, description = $3, priority = $4, cams_sr_code = $5, cams_url = $6, cams_requester = $7, cams_status = $8,
         status = CASE WHEN $9 THEN 'complete' ELSE status END,
         completed_at = CASE WHEN $9 THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
         cams_sync_status = CASE WHEN $9 AND status <> 'complete' THEN 'closed_in_cams' ELSE cams_sync_status END,
         updated_at = NOW()
       WHERE cams_request_id = $1 RETURNING id`,
      [...common, closed]
    );
    return { taskId: result.rows[0].id, created: false };
  }
  const projectId = await supportProjectFor(client.id);
  const result = await pool.query(
    `INSERT INTO tasks (project_id, cams_request_id, title, description, priority, cams_sr_code, cams_url, cams_requester, cams_status,
       assignee, status, completed_at, cams_sync_status)
     VALUES ($9, $1, $2, $3, $4, $5, $6, $7, $8, $10, $11, CASE WHEN $11 = 'complete' THEN NOW() END, $12) RETURNING id`,
    [...common, projectId, assigneeFor(r.assigned_to), closed ? "complete" : "todo", closed ? "closed_in_cams" : null]
  );
  return { taskId: result.rows[0].id, created: true };
}

// Links a CAMS client to an EEST client and files its waiting requests.
export async function assignCamsClient(camsClientId: number, clientId: string): Promise<number> {
  await pool.query(`UPDATE clients SET cams_client_id = NULL WHERE cams_client_id = $1 AND id <> $2`, [camsClientId, clientId]);
  await pool.query(`UPDATE clients SET cams_client_id = $1 WHERE id = $2`, [camsClientId, clientId]);
  const waiting = await pool.query(`SELECT payload FROM cams_unmatched_requests WHERE cams_client_id = $1`, [camsClientId]);
  for (const row of waiting.rows) await ingestCamsRequest(row.payload as CamsRequest);
  return waiting.rows.length;
}

// Backfill: every open request in CAMS, once. Returns counts.
export async function importOpenCamsRequests(): Promise<{ total: number; created: number; updated: number; unmatched: number }> {
  const rows = await cams<any[]>("GET", "/service-requests");
  const open = (Array.isArray(rows) ? rows : []).filter((r) => !isClosedInCams(r?.status));
  const counts = { total: open.length, created: 0, updated: 0, unmatched: 0 };
  for (const raw of open) {
    const r = parseCamsRequest(raw);
    if (!r) continue;
    const result = await ingestCamsRequest(r);
    if ("unmatched" in result) counts.unmatched++;
    else if (result.created) counts.created++;
    else counts.updated++;
  }
  return counts;
}

// --- EEST → CAMS ------------------------------------------------------------------------------

// Called when a task's status changes. Completing a CAMS task queues the close (with who and
// any notes); reopening it clears the sync state. Demo tasks never reach CAMS.
export async function taskStatusChanged(taskId: string, status: string, by: string, notes?: string | null): Promise<void> {
  const task = (await pool.query(
    `SELECT t.cams_request_id, t.cams_sync_status, p.is_demo FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1`, [taskId]
  )).rows[0];
  if (!task?.cams_request_id) return;
  if (status === "complete") {
    if (["done", "closed_in_cams", "pending"].includes(task.cams_sync_status)) return;
    await pool.query(
      `UPDATE tasks SET cams_sync_status = $2, cams_sync_error = NULL, cams_sync_attempts = 0, cams_close_by = $3, cams_close_notes = $4 WHERE id = $1`,
      [taskId, task.is_demo ? "done" : "pending", by, (notes || "").trim() || null]
    );
    if (!task.is_demo) void closeInCams(taskId);
  } else if (task.cams_sync_status) {
    // Reopened: a close that hasn't gone yet is dropped; completing it again closes it again.
    await pool.query(`UPDATE tasks SET cams_sync_status = NULL, cams_sync_error = NULL WHERE id = $1`, [taskId]);
  }
}

// One attempt to close a task's request in CAMS (status Resolved, with a stamped note naming the
// tech). CAMS's own Resolved handling sends its usual emails.
export async function closeInCams(taskId: string): Promise<void> {
  const task = (await pool.query(`SELECT * FROM tasks WHERE id = $1 AND cams_sync_status IN ('pending', 'failed')`, [taskId])).rows[0];
  if (!task) return;
  try {
    if (!isCamsConfigured()) throw new CamsError("CAMS isn't configured", 503);
    const note = `Closed in Operations Center by ${task.cams_close_by || "E-Tech"}${task.cams_close_notes ? `: ${task.cams_close_notes}` : "."}`;
    await cams("PUT", `/service-requests/${task.cams_request_id}`, { status: "Resolved", append_note: note }, task.cams_close_by || undefined);
    await pool.query(
      `UPDATE tasks SET cams_sync_status = 'done', cams_sync_error = NULL, cams_sync_attempts = cams_sync_attempts + 1, cams_sync_at = NOW(), cams_status = 'Resolved' WHERE id = $1`,
      [taskId]
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await pool.query(
      `UPDATE tasks SET cams_sync_status = 'failed', cams_sync_error = $2, cams_sync_attempts = cams_sync_attempts + 1, cams_sync_at = NOW() WHERE id = $1`,
      [taskId, message.slice(0, 300)]
    );
  }
}

// Retries failed closes every 5 minutes (and any left pending by a restart).
export async function retryCamsCloses(): Promise<void> {
  try {
    const due = await pool.query(`SELECT id FROM tasks WHERE cams_sync_status IN ('pending', 'failed') AND (cams_sync_at IS NULL OR cams_sync_at < NOW() - INTERVAL '4 minutes')`);
    for (const row of due.rows) await closeInCams(row.id);
  } catch (err) {
    console.error("CAMS close retry failed:", err);
  }
}

export function startCamsCloseRetries(): void {
  setInterval(() => { void retryCamsCloses(); }, 5 * 60 * 1000);
}

// A message from the CAMS request's chat (FEAT-005). A repeat delivery changes nothing.
export async function saveCamsMessage(m: { messageId: number; requestId: number; side: "etech" | "client"; author: string | null; body: string; sentAt: string | null }): Promise<void> {
  await pool.query(
    `INSERT INTO cams_request_messages (cams_message_id, cams_request_id, side, author, body, sent_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (cams_message_id) DO NOTHING`,
    [m.messageId, m.requestId, m.side, m.author, m.body, m.sentAt]
  );
}

// A CAMS task's messages as comments, oldest first: "Client: …" / "E-Tech: …".
export async function camsMessagesFor(requestId: number) {
  const rows = (await pool.query(
    `SELECT cams_message_id, side, author, body, COALESCE(sent_at, received_at) AS at FROM cams_request_messages WHERE cams_request_id = $1 ORDER BY cams_message_id`,
    [requestId]
  )).rows;
  return rows.map((r) => ({ id: r.cams_message_id, side: r.side, author: r.author || null, comment: `${r.side === "client" ? "Client" : "E-Tech"}: ${r.body}`, at: r.at }));
}

// For the task list query: how many CAMS messages each task's request has.
export const CAMS_MESSAGE_COUNT = `(SELECT COUNT(*) FROM cams_request_messages crm WHERE crm.cams_request_id = tasks.cams_request_id) AS cams_messages`;

// What the task list shows about a CAMS task.
export const mapCamsFields = (row: any) =>
  row.cams_request_id
    ? {
        cams: {
          requestId: row.cams_request_id, srCode: row.cams_sr_code || null, url: row.cams_url || null, requester: row.cams_requester || null,
          camsStatus: row.cams_status || null, syncStatus: row.cams_sync_status || null, syncError: row.cams_sync_error || null,
          syncAttempts: row.cams_sync_attempts || 0, syncAt: row.cams_sync_at || null, messages: Number(row.cams_messages ?? 0),
        },
      }
    : {};
