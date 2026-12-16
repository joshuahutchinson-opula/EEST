import type { PoolClient } from "pg";
import pool from "../db";
import { TEAM_MEMBERS } from "./teamMembers";
import { syncAssetLineItem } from "./assetSync";
import { syncAssetDevices } from "./installSync";

// Demo projects for one real client (EEST-016), so its CAMS portal has something real-looking to
// show (CAMS FEAT-007 shows them only while that client's demo switch is on). Three projects, all
// flagged is_demo: one in Installation with devices part-installed across the client's own sites,
// one in Procurement with an equipment order on the way and a change order waiting on the client,
// and one completed last month. Rows are inserted directly (no notification, email or calendar
// helpers run), tasks have outlook_sync off, and every send path skips demo projects as well
// (overdue and late-order alerts, client reminders, calendar, Send to CAMS, notifications).

export class DemoError extends Error { constructor(public status: number, message: string) { super(message); } }

const TAG = "Demo: ";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
const day = (offset: number) => { const d = new Date(`${today()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const at = (offset: number, hour = 10) => `${day(offset)}T${String(hour).padStart(2, "0")}:00:00-05:00`;
function member(name: string) {
  const m = TEAM_MEMBERS.find((t) => t.name === name);
  return { name, initials: m?.initials ?? name.slice(0, 2).toUpperCase(), color: m?.color ?? "#3b82f6" };
}

// The client's demo projects (live or deleted).
const DEMO_OF = `SELECT id FROM projects WHERE client_id = $1 AND is_demo`;

export async function demoProjectCount(clientId: string): Promise<number> {
  return Number((await pool.query(`SELECT COUNT(*)::int AS n FROM projects WHERE client_id = $1 AND is_demo AND deleted_at IS NULL`, [clientId])).rows[0].n);
}

type Asset = { zone: string; category: string; system: string; purpose: string; qty: number; cost: number };

async function project(c: PoolClient, client: { id: string; name: string }, site: { id: string; name: string } | null, p: {
  name: string; stage: string; owner: string; team: string[]; dueIn: number; history: [string, number][]; summary: string; completedAgo?: number;
}): Promise<string> {
  const owner = member(p.owner);
  const created = Math.max(...p.history.map(([, ago]) => ago));
  const id = (await c.query(
    `INSERT INTO projects (name, client, client_id, site_id, stage, risk, assignee_name, assignee_initials, assignee_color, due_date, location, summary,
       collaborators, stage_history, pipeline_type, project_stage, completed_at, is_demo, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'win', 'low', $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, 'project', $13, $14, TRUE, $15, $16) RETURNING id`,
    [TAG + p.name, client.name, client.id, site?.id ?? null, owner.name, owner.initials, owner.color, day(p.dueIn), site?.name ?? "", p.summary,
     JSON.stringify(p.team.map((n) => ({ ...member(n), role: "Collaborator" }))), JSON.stringify(p.history.map(([stage, ago]) => ({ stage, date: day(-ago) }))),
     p.stage, p.completedAgo != null ? at(-p.completedAgo, 15) : null, at(-created, 9), at(-(p.completedAgo ?? 1), 14)]
  )).rows[0].id;
  await c.query(`INSERT INTO audit_logs (project_id, event, details, user_name, created_at) VALUES ($1, 'Demo data', 'Demo project added for the client portal (nothing is sent for it).', 'Operations Center', NOW())`, [id]);
  return id;
}

async function assets(c: PoolClient, projectId: string, list: Asset[]) {
  const zones = new Map<string, string>();
  for (const a of list) {
    if (!zones.has(a.zone)) zones.set(a.zone, (await c.query(`INSERT INTO install_zones (project_id, name, sort_order) VALUES ($1, $2, $3) RETURNING id`, [projectId, a.zone, zones.size])).rows[0].id);
    const asset = (await c.query(
      `INSERT INTO project_assets (project_id, category, system, unit_cost, quantity, location, zone_id, purpose) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [projectId, a.category, a.system, a.cost, a.qty, a.zone, zones.get(a.zone), a.purpose])).rows[0].id;
    await syncAssetLineItem(c, asset);
    await syncAssetDevices(c, asset);
  }
}

async function tasks(c: PoolClient, projectId: string, rows: [title: string, assignee: string, status: string, dueIn: number][]) {
  for (const [title, assignee, status, dueIn] of rows) {
    const done = status === "complete";
    await c.query(
      `INSERT INTO tasks (project_id, title, assignee, status, priority, due_date, completed_at, outlook_sync) VALUES ($1, $2, $3, $4, 'medium', $5, $6, FALSE)`,
      [projectId, title, assignee, status, at(dueIn, 12), done ? at(Math.min(dueIn, -1), 15) : null]);
  }
}

// Devices on a project, marked done: the first `done` of every `of` complete, one in progress.
async function installProgress(c: PoolClient, projectId: string, done: number, of: number, ago: number) {
  const devices = (await c.query(`SELECT d.id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = $1 ORDER BY z.sort_order, d.name`, [projectId])).rows;
  const techs = ["Marvin", "Akeem", "Shavene", "Venessa"];
  for (const [i, d] of devices.entries()) {
    const k = i % of;
    if (k < done) {
      await c.query(`UPDATE install_devices SET status = 'complete', assignee = $2, serial_number = $3, completed_at = $4, updated_at = $4 WHERE id = $1`,
        [d.id, techs[i % techs.length], `DMO-${String(i + 1).padStart(4, "0")}`, at(-Math.max(1, ago - i), 13)]);
    } else if (k === done) {
      await c.query(`UPDATE install_devices SET status = 'in-progress', assignee = $2, updated_at = $3 WHERE id = $1`, [d.id, techs[i % techs.length], at(-1, 11)]);
    }
  }
}

export async function addClientDemo(clientId: string): Promise<{ projects: number }> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const client = (await c.query(`SELECT id, name, is_demo, archived FROM clients WHERE id::text = $1 FOR UPDATE`, [clientId])).rows[0];
    if (!client) throw new DemoError(404, "Client not found");
    if (client.is_demo) throw new DemoError(400, "This is a demo client already");
    if (client.archived) throw new DemoError(400, "Restore the client first");
    if ((await c.query(`SELECT 1 FROM projects WHERE client_id = $1 AND is_demo AND deleted_at IS NULL LIMIT 1`, [client.id])).rowCount) throw new DemoError(409, "This client already has demo projects");
    const sites = (await c.query(`SELECT id, name FROM client_sites WHERE client_id = $1 AND NOT archived ORDER BY created_at`, [client.id])).rows as { id: string; name: string }[];
    const site = (i: number) => (sites.length ? sites[i % sites.length] : null);

    // Installation, part-installed, across the client's sites.
    const install = await project(c, client, site(0), {
      name: "Camera upgrade", stage: "installation", owner: "Roger", team: ["Marvin", "Akeem"], dueIn: 21,
      history: [["planning", 60], ["procurement", 40], ["installation", 18]], summary: "New IP cameras at the entrances, car park and corridors, with a new recorder.",
    });
    const zone = (i: number, fallback: string) => site(i)?.name ? `${site(i)!.name}${sites.length > 1 ? "" : ` – ${fallback}`}` : fallback;
    await assets(c, install, [
      { zone: zone(0, "Entrance"), category: "camera", system: "VSS", purpose: "IP camera", qty: 4, cost: 420 },
      { zone: zone(1, "Car park"), category: "camera", system: "VSS", purpose: "IP camera", qty: 4, cost: 610 },
      { zone: zone(2, "Corridors"), category: "camera", system: "VSS", purpose: "IP camera", qty: 3, cost: 420 },
      { zone: zone(0, "Server room"), category: "network-hardware", system: "VSS", purpose: "NVR, 32-channel", qty: 1, cost: 2850 },
    ]);
    await installProgress(c, install, 3, 5, 16);
    await tasks(c, install, [["Mount entrance cameras", "Marvin", "complete", -10], ["Run cable to the car park", "Akeem", "in-progress", 4], ["Configure the recorder", "Marvin", "todo", 10], ["Client walkthrough", "Roger", "todo", 19]]);
    await c.query(`INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, shared_with_client, created_at) VALUES ($1, 'Installation schedule.txt', '/demo/installation-schedule.txt', 'text/plain', 330, 'Roger', 'file', TRUE, $2)`, [install, at(-17, 10)]);

    // Procurement: equipment on the way and a change order waiting on the client.
    const proc = await project(c, client, site(1), {
      name: "Access control", stage: "procurement", owner: "Denise", team: ["Shavene"], dueIn: 45,
      history: [["planning", 25], ["procurement", 8]], summary: "Card readers on the main doors and the server room, with two door controllers.",
    });
    await assets(c, proc, [
      { zone: zone(1, "Main doors"), category: "access-control", system: "EAC", purpose: "Card reader", qty: 4, cost: 310 },
      { zone: zone(1, "Server room"), category: "access-control", system: "EAC", purpose: "Door controller, 2-door", qty: 2, cost: 980 },
    ]);
    await tasks(c, proc, [["Confirm door hardware", "Shavene", "complete", -5], ["Book the installation", "Denise", "todo", 12]]);
    const po = (await c.query(
      `INSERT INTO purchase_orders (project_id, supplier, po_number, carrier, tracking_number, ordered_date, expected_arrival, stage, shipping_cost, created_by, created_at, updated_at)
       VALUES ($1, 'Demo supplier', 'DEMO-PO-' || floor(random() * 9000 + 1000)::int, 'FedEx', 'DEMO-TRACK', $2, $3, 'shipped', 0, 'Denise', $4, $5) RETURNING id`,
      [proc, day(-7), day(6), at(-7, 9), at(-3, 15)])).rows[0].id;
    await c.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, sort_order) VALUES ($1, 'Card reader', 4, 310, 0), ($1, 'Door controller, 2-door', 2, 980, 1)`, [po]);
    await c.query(`INSERT INTO purchase_order_events (order_id, stage, occurred_at, location, logged_by) VALUES ($1, 'ordered', $2, 'Miami, FL', 'Denise'), ($1, 'shipped', $3, 'Miami, FL', 'Denise')`, [po, at(-7, 11), at(-3, 11)]);
    await c.query(`INSERT INTO change_orders (project_id, title, description, cost_impact, status, created_by, submitted_at, created_at, updated_at) VALUES ($1, 'Add a reader at the back gate', 'Covers the staff entrance at the back gate.', 640, 'submitted', 'Denise', $2, $2, $2)`, [proc, at(-2, 10)]);
    await c.query(`INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, shared_with_client, created_at) VALUES ($1, 'Door schedule.txt', '/demo/installation-schedule.txt', 'text/plain', 330, 'Denise', 'file', TRUE, $2)`, [proc, at(-6, 10)]);

    // Completed last month.
    const done = await project(c, client, site(2), {
      name: "Intercom installation", stage: "complete", owner: "Rochelle", team: ["Akeem"], dueIn: -30, completedAgo: 32,
      history: [["planning", 110], ["procurement", 90], ["installation", 70], ["commissioning", 45], ["complete", 32]], summary: "Video door stations at reception with handsets in the offices.",
    });
    await assets(c, done, [
      { zone: zone(2, "Reception"), category: "intercom", system: "Intercom", purpose: "Video door station", qty: 2, cost: 690 },
      { zone: zone(2, "Offices"), category: "intercom", system: "Intercom", purpose: "Indoor answering unit", qty: 3, cost: 240 },
    ]);
    await installProgress(c, done, 1, 1, 50);
    await tasks(c, done, [["Install door stations", "Akeem", "complete", -50], ["Handover", "Rochelle", "complete", -32]]);

    await c.query("COMMIT");
    return { projects: 3 };
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

// Deletes the client's demo projects and everything attached to them. Real projects are untouched.
export async function removeClientDemo(clientId: string): Promise<{ projects: number }> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const client = (await c.query(`SELECT id FROM clients WHERE id::text = $1`, [clientId])).rows[0];
    if (!client) throw new DemoError(404, "Client not found");
    const n = Number((await c.query(`SELECT COUNT(*)::int AS n FROM projects WHERE client_id = $1 AND is_demo`, [client.id])).rows[0].n);
    // Tables that reference projects without ON DELETE CASCADE (as the demo seed's removal).
    for (const table of ["quotes", "commissioning_checklists", "install_zones", "project_assets", "change_orders", "purchase_orders", "canvas_layouts", "audit_logs"]) {
      await c.query(`DELETE FROM ${table} WHERE project_id IN (${DEMO_OF})`, [client.id]);
    }
    await c.query(`DELETE FROM subcontractors WHERE project_id IN (${DEMO_OF})`, [client.id]);
    await c.query(`DELETE FROM projects WHERE client_id = $1 AND is_demo`, [client.id]); // cascades to tasks, documents, notifications
    await c.query("COMMIT");
    return { projects: n };
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}
