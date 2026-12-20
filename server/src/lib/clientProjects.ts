import pool from "../db";
import { changeOrderLink } from "./links";
import { notifyClientApproval } from "./alerts";
import { notifyAdmins } from "./notify";
import { PO_STAGE_LABELS, isLate, type PoStage } from "./procurementMath";
import { todayISO } from "./procurement";
import { siteLabel } from "./installSites";

// What a client sees of its projects, shared by the EEST portal (/api/portal/client) and the CAMS
// client portal (INT-5, /api/integrations/cams/client). Never money: no prices, costs, quotes,
// margins, suppliers, PO numbers, tracking or internal notes.

// Support items (the Support stage: CAMS service-request tasks, maintenance visits and other
// support work, or anything with a support type) and Client SLA items (is_sla_item; a real project
// in the Client SLA column is still a client project) are not client projects (EEST-021). Every list of
// a client's projects for CAMS (Projects tab, dashboard card, counts, Needs your attention, monthly
// report) leaves them out; they reach the client as service requests and maintenance visits.
export const NOT_SUPPORT = `COALESCE(p.project_stage, '') <> 'support' AND NOT COALESCE(p.is_sla_item, FALSE) AND NULLIF(TRIM(COALESCE(p.support_type, '')), '') IS NULL`;

export type ZoneProgress = { name: string; devices: number; installed: number; commissioned: number };

// Installed (status complete) and commissioned (checklist pass) per zone, and the percentage:
// installed plus commissioned over twice the device count.
export async function progressFor(projectIds: string[]) {
  const out = new Map<string, { zones: ZoneProgress[]; percent: number }>();
  if (!projectIds.length) return out;
  const rows = (await pool.query(
    `SELECT z.project_id, ${siteLabel("z")} AS name, z.sort_order, COUNT(d.id)::int AS devices,
            COUNT(d.id) FILTER (WHERE d.status = 'complete')::int AS installed,
            COUNT(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM commissioning_checklists cc WHERE cc.device_id = d.id::text AND cc.status = 'pass'))::int AS commissioned
     FROM install_zones z LEFT JOIN install_devices d ON d.zone_id = z.id
     WHERE z.project_id = ANY($1::uuid[]) GROUP BY z.id ORDER BY z.sort_order NULLS LAST, z.name`,
    [projectIds]
  )).rows;
  for (const id of projectIds) {
    const zones = rows.filter((r) => r.project_id === id && r.devices > 0).map((r) => ({ name: r.name, devices: r.devices, installed: r.installed, commissioned: r.commissioned }));
    const total = zones.reduce((s, z) => s + z.devices, 0);
    const done = zones.reduce((s, z) => s + z.installed + z.commissioned, 0);
    out.set(id, { zones, percent: total ? Math.round((done / (2 * total)) * 100) : 0 });
  }
  return out;
}

const day = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : null);

// Equipment orders as a client sees them: stage, dated steps, expected arrival, late, and the items
// with quantities. Nothing else from the order.
export async function clientProcurement(projectIds: string[]) {
  if (!projectIds.length) return [];
  const rows = (await pool.query(
    `SELECT po.id, po.project_id, po.stage, po.expected_arrival,
       COALESCE((SELECT json_agg(json_build_object('description', i.description, 'quantity', i.quantity) ORDER BY i.sort_order) FROM purchase_order_items i WHERE i.order_id = po.id), '[]') AS items,
       COALESCE((SELECT json_agg(json_build_object('stage', e.stage, 'occurredAt', e.occurred_at) ORDER BY e.occurred_at, e.created_at) FROM purchase_order_events e WHERE e.order_id = po.id), '[]') AS events
     FROM purchase_orders po WHERE po.project_id = ANY($1::uuid[]) ORDER BY po.created_at`, [projectIds])).rows;
  return rows.map((o) => ({
    id: o.id as string, projectId: o.project_id as string, stage: o.stage as PoStage, stageLabel: PO_STAGE_LABELS[o.stage as PoStage], expectedArrival: day(o.expected_arrival),
    late: isLate({ stage: o.stage, expectedArrival: day(o.expected_arrival) }, todayISO()), items: o.items, events: o.events,
  }));
}

export class DecisionError extends Error { constructor(public status: number, message: string) { super(message); } }

// Records a client's decision on a change order waiting for one: an approval with the signer's
// typed name and drawn signature, or a decline with an optional note. Audited as a client approval
// and notified to the admins, as the EEST portal always has. via: "portal" or "CAMS".
export async function decideChangeOrder(opts: {
  project: { id: string; name: string; is_demo?: boolean }; coId: string; approve: boolean;
  signerName?: string; signature?: string; note?: string | null; name: string; email: string;
  ip?: string | null; userAgent?: string; via: "portal" | "CAMS";
  // EEST-020: the cost the client was shown in CAMS (null = none shown). Checked against the change
  // order so the record holds what they actually saw.
  costSeen?: number | null;
}) {
  const { project: p, approve } = opts;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const co = (await client.query(`SELECT id, status, title, show_cost_to_client, cost_impact FROM change_orders WHERE id::text = $1 AND project_id = $2 FOR UPDATE`, [opts.coId, p.id])).rows[0];
    if (!co) throw new DecisionError(404, "Change order not found");
    if (co.status !== "submitted") throw new DecisionError(409, "This change order isn't waiting for a decision");
    // What the client saw: the amount only when the cost is shown to them (CAMS), else "not shown".
    const shownCost = opts.via === "CAMS" && co.show_cost_to_client ? Number(co.cost_impact) || 0 : null;
    if (opts.via === "CAMS" && (opts.costSeen ?? null) !== shownCost) throw new DecisionError(409, "This change order has changed. Reload it and check it again.");
    const by = approve ? String(opts.signerName).trim() : opts.name;
    if (approve) {
      await client.query(
        `INSERT INTO approvals (project_id, target_type, target_id, signer_name, signature, ip_address, user_agent, cost_shown_to_client, cost_shown) VALUES ($1, 'change_order', $2, $3, $4, $5, $6, $7, $8)`,
        [p.id, co.id, by, opts.signature, opts.ip ?? null, String(opts.userAgent || "").slice(0, 300), shownCost !== null, shownCost]
      );
    }
    const noteText = typeof opts.note === "string" && opts.note.trim() ? opts.note.trim().slice(0, 2000) : null;
    await client.query(`UPDATE change_orders SET status = $2, client_decision_note = $3, client_cost_shown = $4, client_cost_seen = $5, updated_at = NOW() WHERE id = $1`, [co.id, approve ? "approved" : "rejected", noteText, shownCost !== null, shownCost]);
    const where = opts.via === "CAMS" ? "in CAMS" : "on the portal";
    const seen = shownCost === null ? "" : ` They were shown: ${shownCost < 0 ? "reduces by" : "adds"} US$${Math.abs(shownCost).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`;
    const details = `${by} (${opts.email}) ${approve ? "approved" : "declined"} change order "${co.title}" for ${p.name} ${where}.${noteText ? ` Note: ${noteText}` : ""}${seen}`;
    const userName = opts.via === "CAMS" ? `${by} (via CAMS)` : by;
    await client.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email, notification_type, action_url) VALUES ($1, $2, $3, $4, $5, 'client-approval', $6)`,
      [p.id, approve ? "Client Approval" : "Client Declined", details, userName, opts.email, changeOrderLink(p.id, co.id)]);
    await client.query("COMMIT");
    if (!p.is_demo) {
      if (approve) void notifyClientApproval({ projectName: p.name, what: `change order "${co.title}"`, signerName: by, projectId: p.id, changeOrderId: co.id });
      // Approved (EEST-020): admins choose the follow-through from the change order (Create order).
      void notifyAdmins(approve
        ? { type: "change-order-approved", title: `Change order approved: ${co.title}`, details, projectId: p.id, link: changeOrderLink(p.id, co.id) }
        : { type: "client-approval", title: "Change order declined", details, projectId: p.id, link: changeOrderLink(p.id, co.id) });
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const MAX_SIGNATURE_LENGTH = 400_000;
// The approval inputs the portal has always required: a typed full name and a drawn PNG signature.
export function approvalInputError(signerName: unknown, signature: unknown): string | null {
  if (typeof signerName !== "string" || !signerName.trim() || signerName.length > 120) return "Type your full name to approve";
  if (typeof signature !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > MAX_SIGNATURE_LENGTH) return "A drawn signature is required";
  return null;
}
