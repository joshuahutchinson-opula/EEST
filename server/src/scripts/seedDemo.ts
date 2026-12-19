// Demo data for showcasing EEST (F24), added alongside the real data and clearly marked.
//
//   npm run seed:demo               removes any old demo data, then creates it fresh
//   npm run seed:demo -- --remove   removes every demo row and everything attached to it
//
// Uses DATABASE_URL. Everything runs in one transaction. Demo rows are flagged is_demo on clients,
// client_sites, projects, inventory_items, inventory_locations and subcontractors; every other demo
// row hangs off one of those, so removal finds them all and never touches real records.
//
// Nothing here reaches anyone outside the app: rows are inserted directly (no notification or email
// helpers), tasks have outlook_sync off, and the app itself keeps demo projects out of the overdue
// check, calendar sync, Send to CAMS, the CAMS mobile jobs list and QuickBooks export.
//
// All dates are relative to the day it runs (Jamaica time). Client names are fictional; team
// members are the real team, so My Dashboard, My items and team filters have something to show.
// Assets go through the same server functions as the API (assetSync / installSync), so quotes,
// install devices and zones are built exactly as the app builds them.
import crypto from "crypto";
import type { PoolClient } from "pg";
import pool, { initDB } from "../db";
import { TEAM_MEMBERS } from "../lib/teamMembers";
import { emailForTeamMember } from "../lib/team";
import { syncAssetLineItem } from "../lib/assetSync";
import { syncAssetDevices } from "../lib/installSync";
import { applyAction, defaultLocationId, type ActionInput } from "../lib/inventory";
import { labelOf, setItemLocation, type ItemLocation } from "../lib/inventoryLocation";
import { receiveOrder } from "../lib/procurement";

// ── Dates (Jamaica, UTC-5, no daylight saving) ─────────────────────────────────
const TODAY = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
const day = (offset: number) => {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
// A moment on the day `offset` days from today, Jamaica time.
const at = (offset: number, hour = 10, minute = 0) => `${day(offset)}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00-05:00`;

// ── Team ────────────────────────────────────────────────────────────────────
function member(name: string) {
  const m = TEAM_MEMBERS.find((t) => t.name === name);
  return { name, initials: m?.initials ?? name.slice(0, 2).toUpperCase(), color: m?.color ?? "#3b82f6" };
}
const actor = (name: string) => ({ name, email: emailForTeamMember(name) });

// ── Removal ─────────────────────────────────────────────────────────────────
const DEMO_PROJECTS = `SELECT id FROM projects WHERE is_demo`;
const DEMO_ZONES = `SELECT id FROM install_zones WHERE project_id IN (${DEMO_PROJECTS})`;
const DEMO_QUOTES = `SELECT id FROM quotes WHERE project_id IN (${DEMO_PROJECTS})`;
const DEMO_SUBS = `SELECT id FROM subcontractors WHERE is_demo OR project_id IN (${DEMO_PROJECTS})`;

// What counts as demo data, table by table: the flagged rows and everything attached to them.
const DEMO_COUNTS: [string, string][] = [
  ["Clients", `SELECT COUNT(*) FROM clients WHERE is_demo`],
  ["Client sites", `SELECT COUNT(*) FROM client_sites WHERE is_demo OR client_id IN (SELECT id FROM clients WHERE is_demo)`],
  ["Sales deals", `SELECT COUNT(*) FROM projects WHERE is_demo AND pipeline_type = 'sales'`],
  ["Project items", `SELECT COUNT(*) FROM projects WHERE is_demo AND pipeline_type = 'project'`],
  ["Tasks", `SELECT COUNT(*) FROM tasks WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Project assets", `SELECT COUNT(*) FROM project_assets WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Install zones", `SELECT COUNT(*) FROM install_zones WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Install devices", `SELECT COUNT(*) FROM install_devices WHERE zone_id IN (${DEMO_ZONES})`],
  ["Quotes", `SELECT COUNT(*) FROM quotes WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Quote line items", `SELECT COUNT(*) FROM quote_line_items WHERE category_id IN (SELECT id FROM quote_categories WHERE quote_id IN (${DEMO_QUOTES}))`],
  ["Commissioning items", `SELECT COUNT(*) FROM commissioning_checklists WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Change orders", `SELECT COUNT(*) FROM change_orders WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Subcontractors", `SELECT COUNT(*) FROM (${DEMO_SUBS}) s`],
  ["Subcontractor documents", `SELECT COUNT(*) FROM subcontractor_documents WHERE subcontractor_id IN (${DEMO_SUBS})`],
  ["Project documents", `SELECT COUNT(*) FROM documents WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Audit entries", `SELECT COUNT(*) FROM audit_logs WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Notifications", `SELECT COUNT(*) FROM notifications WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Inventory items", `SELECT COUNT(*) FROM inventory_items WHERE is_demo`],
  ["Inventory transactions", `SELECT COUNT(*) FROM inventory_transactions WHERE item_id IN (SELECT id FROM inventory_items WHERE is_demo)`],
  ["Inventory locations", `SELECT COUNT(*) FROM inventory_locations WHERE is_demo`],
  ["Contractor companies", `SELECT COUNT(*) FROM contractor_companies WHERE is_demo`],
  ["Portal users", `SELECT COUNT(*) FROM external_users WHERE client_id IN (SELECT id FROM clients WHERE is_demo) OR contractor_company_id IN (SELECT id FROM contractor_companies WHERE is_demo)`],
  ["Purchase orders", `SELECT COUNT(*) FROM purchase_orders WHERE project_id IN (${DEMO_PROJECTS})`],
  ["Purchase order events", `SELECT COUNT(*) FROM purchase_order_events WHERE order_id IN (SELECT id FROM purchase_orders WHERE project_id IN (${DEMO_PROJECTS}))`],
];

async function countDemo(client: PoolClient): Promise<[string, number][]> {
  const out: [string, number][] = [];
  for (const [label, sql] of DEMO_COUNTS) out.push([label, Number((await client.query(sql)).rows[0].count)]);
  return out;
}

// Deletes every demo row and everything attached to it. Real rows that point at demo rows (only if
// someone linked them by hand) lose that link through their ON DELETE SET NULL foreign keys.
async function removeDemo(client: PoolClient): Promise<[string, number][]> {
  const counts = await countDemo(client);
  await client.query(`DELETE FROM inventory_items WHERE is_demo`); // takes its transactions
  // Tables that reference projects without ON DELETE CASCADE. Quotes take their categories, line
  // items and overrides; install zones take their devices.
  for (const table of ["quotes", "commissioning_checklists", "install_zones", "project_assets", "change_orders", "purchase_orders", "canvas_layouts", "audit_logs"]) {
    await client.query(`DELETE FROM ${table} WHERE project_id IN (${DEMO_PROJECTS})`);
  }
  await client.query(`DELETE FROM subcontractors WHERE is_demo`);
  await client.query(`DELETE FROM contractor_companies WHERE is_demo`); // takes its portal users
  // Cascades to tasks, subcontractors and their documents, documents, notifications, approvals,
  // Workbook history and CAMS client choices.
  await client.query(`DELETE FROM projects WHERE is_demo`);
  await client.query(`DELETE FROM client_sites WHERE is_demo`);
  await client.query(`DELETE FROM clients WHERE is_demo`); // takes any sites added to them since
  await client.query(`DELETE FROM inventory_locations WHERE is_demo`);
  return counts;
}

// ── Clients ─────────────────────────────────────────────────────────────────
interface Contact { name: string; title: string; email: string; phone: string }
interface Site { id: string; name: string; address: string }
interface Client { id: string; name: string; code: string | null; contacts: Contact[]; sites: Site[] }

// Emails use .example domains, which can never reach anyone.
function contact(name: string, title: string, domain: string, phone: string): Contact {
  const parts = name.replace(/^(Dr|Mrs|Mr|Ms)\.\s*/, "").toLowerCase().split(" ");
  return { name, title, email: `${parts[0]}.${parts[parts.length - 1]}@${domain}`, phone };
}

async function insertClient(c: PoolClient, name: string, code: string | null, contacts: Contact[], sites: { name: string; address: string; notes?: string }[], archived = false): Promise<Client> {
  const id = (await c.query(
    `INSERT INTO clients (name, code, contacts, archived, is_demo, created_at, updated_at) VALUES ($1, $2, $3::jsonb, $4, TRUE, $5, $5) RETURNING id`,
    [name, code, JSON.stringify(contacts), archived, at(-200)]
  )).rows[0].id;
  const out: Site[] = [];
  for (const [i, s] of sites.entries()) {
    const siteContacts = contacts.slice(i % contacts.length, (i % contacts.length) + 1);
    const siteId = (await c.query(
      `INSERT INTO client_sites (client_id, name, address, notes, contacts, is_demo, created_at, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, TRUE, $6, $6) RETURNING id`,
      [id, s.name, s.address, s.notes ?? null, JSON.stringify(siteContacts), at(-200)]
    )).rows[0].id;
    out.push({ id: siteId, name: s.name, address: s.address });
  }
  return { id, name, code, contacts, sites: out };
}

async function seedClients(c: PoolClient) {
  const hvr = await insertClient(c, "Harbour View Resort", "HVR", [
    contact("Andrea Campbell", "Security Manager", "harbourviewresort.example", "876-555-0141"),
    contact("Marcus Reid", "Facilities Director", "harbourviewresort.example", "876-555-0142"),
  ], [
    { name: "Main Resort", address: "12 Harbour View Drive, Kingston", notes: "Report to security desk in the lobby." },
    { name: "Staff Village", address: "14 Harbour View Drive, Kingston" },
  ]);
  const bml = await insertClient(c, "Blue Mountain Logistics", "BML", [
    contact("Kerry-Ann Thompson", "Operations Manager", "bluemountainlogistics.example", "876-555-0151"),
    contact("Dwayne Morgan", "IT Lead", "bluemountainlogistics.example", "876-555-0152"),
    contact("Sasha Grant", "Procurement Officer", "bluemountainlogistics.example", "876-555-0153"),
  ], [
    { name: "Head Office", address: "45 Spanish Town Road, Kingston 11" },
    { name: "Warehouse 2", address: "47 Spanish Town Road, Kingston 11", notes: "Forklift traffic: hi-vis required." },
  ]);
  const cbmc = await insertClient(c, "Coral Bay Medical Centre", "CBMC", [
    contact("Dr. Natalie Brown", "Hospital Administrator", "coralbaymedical.example", "876-555-0161"),
    contact("Ricardo Lewis", "Head of Security", "coralbaymedical.example", "876-555-0162"),
  ], [
    { name: "Main Campus", address: "8 Coral Bay Road, Montego Bay" },
    { name: "Outpatient Clinic", address: "10 Coral Bay Road, Montego Bay" },
    { name: "Records Annex", address: "3 Church Street, Montego Bay" },
  ]);
  const scps = await insertClient(c, "St. Catherine Prep School", "SCPS", [
    contact("Mrs. Paulette Henry", "Principal", "stcatherineprep.example", "876-555-0171"),
  ], [
    { name: "Junior Campus", address: "22 Old Harbour Road, Spanish Town", notes: "Work only after 3:30 pm on school days." },
  ]);
  const pdh = await insertClient(c, "Portmore Distribution Hub", "PDH", [
    contact("Omar Williams", "Site Manager", "portmorehub.example", "876-555-0181"),
    contact("Tanya Clarke", "Health & Safety Officer", "portmorehub.example", "876-555-0182"),
  ], [
    { name: "Distribution Centre", address: "Lot 9, Portmore Parkway, St. Catherine" },
    { name: "Cold Store", address: "Lot 11, Portmore Parkway, St. Catherine" },
  ]);
  const orm = await insertClient(c, "Ocho Rios Marina", "ORM", [
    contact("Jason Bailey", "Harbour Master", "ochoriosmarina.example", "876-555-0191"),
    contact("Michelle Francis", "Office Manager", "ochoriosmarina.example", "876-555-0192"),
  ], [
    { name: "Marina Office", address: "1 Main Street, Ocho Rios" },
    { name: "Boatyard", address: "5 Main Street, Ocho Rios" },
  ]);
  await insertClient(c, "Negril Cliffside Villas", "NCV", [contact("Gary Spence", "Owner", "negrilcliffside.example", "876-555-0131")],
    [{ name: "Villas", address: "West End Road, Negril" }], true);
  // A near-duplicate of Blue Mountain Logistics, left for the merge demo.
  const bmlDup = await insertClient(c, "Blue Mtn Logistics", null, [contact("Dwayne Morgan", "IT", "bluemountainlogistics.example", "876-555-0152")],
    [{ name: "Head Office", address: "45 Spanish Town Rd, Kingston" }]);
  return { hvr, bml, cbmc, scps, pdh, orm, bmlDup };
}

// ── Projects and deals ───────────────────────────────────────────────────────
interface ProjectInput {
  name: string; client: Client; site?: Site; pipeline: "sales" | "project"; stage: string; projectStage?: string; supportType?: string;
  value: number; owner: string; team: string[]; leadSource?: string; dueIn: number; history: [string, number][];
  summary?: string; notes?: string; lastActivity: number;
}

async function insertProject(c: PoolClient, p: ProjectInput): Promise<string> {
  const owner = member(p.owner);
  const collaborators = p.team.map((n) => ({ ...member(n), role: "Collaborator" }));
  const stageHistory = p.history.map(([stage, ago]) => ({ stage, date: day(-ago) }));
  const createdAgo = Math.max(...p.history.map(([, ago]) => ago));
  const id = (await c.query(
    `INSERT INTO projects (name, client, client_id, site_id, value, stage, risk, assignee_name, assignee_initials, assignee_color, due_date, location, contacts, summary, notes,
       collaborators, lead_source, stage_history, pipeline_type, project_stage, support_type, is_demo, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'low', $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15::jsonb, $16, $17::jsonb, $18, $19, $20, TRUE, $21, $21) RETURNING id`,
    [p.name, p.client.name, p.client.id, p.site?.id ?? null, p.value, p.stage, owner.name, owner.initials, owner.color, day(p.dueIn), p.site?.name ?? "",
     JSON.stringify(p.client.contacts.slice(0, 2)), p.summary ?? null, p.notes ?? null, JSON.stringify(collaborators), p.leadSource ?? null,
     JSON.stringify(stageHistory), p.pipeline, p.projectStage ?? null, p.supportType ?? null, at(-createdAgo, 9)]
  )).rows[0].id;
  // The audit trail of each stage move, by the owner.
  const field = p.pipeline === "sales" ? "stage" : "projectStage";
  for (let i = 1; i < p.history.length; i++) {
    const [from] = p.history[i - 1];
    const [to, ago] = p.history[i];
    await audit(c, id, p.pipeline === "sales" ? "Stage Change" : "Project Stage Change", `Moved from ${from} to ${to}`, p.owner, at(-ago, 11), { field, from, to });
  }
  return id;
}

async function audit(c: PoolClient, projectId: string, event: string, details: string, who: string, when: string, change?: { field: string; from: string; to: string }) {
  await c.query(
    `INSERT INTO audit_logs (project_id, event, details, user_name, user_email, field_path, old_value, new_value, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [projectId, event, details, who, emailForTeamMember(who), change?.field ?? null, change?.from ?? null, change?.to ?? null, when]
  );
}

const SALES_PATH = ["lead", "opportunity", "assessment-scheduled", "assessment-completed", "proposal", "negotiation", "win"];
// Stage history for a deal now at `stage`, one move every `gap` days ending `lastAgo` days ago.
function salesHistory(stage: string, lastAgo: number, gap = 6): [string, number][] {
  const path = stage === "lose" ? [...SALES_PATH.slice(0, 5), "lose"] : SALES_PATH.slice(0, SALES_PATH.indexOf(stage) + 1);
  return path.map((s, i) => [s, lastAgo + (path.length - 1 - i) * gap]);
}

type TaskRow = [title: string, assignee: string, status: string, priority: string, dueIn: number, completedAgo?: number, sub?: string];

async function insertTask(c: PoolClient, projectId: string, t: TaskRow, opts: { createdAgo: number; updatedAgo: number; subId?: string | null }) {
  const [title, assignee, status, priority, dueIn, completedAgo] = t;
  const done = status === "complete";
  const updated = done ? at(-(completedAgo ?? 0), 15) : at(-opts.updatedAgo, 14);
  await c.query(
    `INSERT INTO tasks (project_id, title, assignee, subcontractor_id, status, priority, due_date, created_at, updated_at, completed_at, outlook_sync)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE)`,
    [projectId, title, assignee, opts.subId ?? null, status, priority, at(dueIn, 12), at(-opts.createdAgo, 9), updated, done ? updated : null]
  );
}

const DEMO_CHANCE: Record<string, number> = { lead: 0.1, opportunity: 0.25, "assessment-scheduled": 0.4, "assessment-completed": 0.5, proposal: 0.6, negotiation: 0.75, win: 1, lose: 0 };

async function seedDeals(c: PoolClient, cl: Awaited<ReturnType<typeof seedClients>>) {
  const deals: (Omit<ProjectInput, "pipeline" | "history" | "lastActivity"> & { lastAgo: number; checklist: [string, string][] })[] = [
    { name: "Fuel Dock Camera Extension", client: cl.orm, site: cl.orm.sites[0], stage: "lead", value: 8500, owner: "Michael", team: ["Marvin"], leadSource: "Inbound", dueIn: 5, lastAgo: 2,
      notes: "Harbour Master called in after a break-in at the fuel dock.", checklist: [["Call back Harbour Master", "complete"], ["Send capability statement", "todo"]] },
    { name: "Visitor Management System", client: cl.pdh, site: cl.pdh.sites[0], stage: "opportunity", value: 14200, owner: "Rochelle", team: ["Shanice"], leadSource: "Referral", dueIn: 9, lastAgo: 3,
      notes: "Referred by their sister site in Spanish Town.", checklist: [["Qualify budget and timeline", "complete"], ["Book discovery call", "todo"]] },
    { name: "Pharmacy Access Control", client: cl.cbmc, site: cl.cbmc.sites[0], stage: "assessment-scheduled", value: 22600, owner: "Donovan", team: ["Akeem", "Shavene"], leadSource: "Tender", dueIn: 4, lastAgo: 1,
      notes: "Public tender; site visit is mandatory.", checklist: [["Confirm site visit time", "complete"], ["Download tender pack", "complete"]] },
    { name: "Main Gate Intercom", client: cl.scps, site: cl.scps.sites[0], stage: "assessment-completed", value: 9800, owner: "Joshua", team: ["Venessa"], leadSource: "Recurring Client", dueIn: 12, lastAgo: 4,
      checklist: [["Write up assessment notes", "complete"], ["Price two door station options", "todo"]] },
    { name: "Pool Deck Cameras", client: cl.hvr, site: cl.hvr.sites[0], stage: "proposal", value: 17350, owner: "Roger", team: ["Marvin", "Shanice"], leadSource: "Recurring Client", dueIn: 7, lastAgo: 5,
      notes: "Wants a guest-friendly look: dome cameras only.", checklist: [["Send proposal", "complete"], ["Follow up on proposal", "todo"]] },
    { name: "Fleet Yard Number Plate Recognition", client: cl.bml, site: cl.bml.sites[1], stage: "proposal", value: 31000, owner: "Denise", team: ["Akeem"], leadSource: "Outbound", dueIn: 18, lastAgo: 6,
      checklist: [["Confirm lane widths", "complete"], ["Proposal review with Roger", "todo"]] },
    { name: "Records Annex Upgrade", client: cl.cbmc, site: cl.cbmc.sites[2], stage: "negotiation", value: 46500, owner: "Roger", team: ["Michael", "Venessa"], leadSource: "Single Source", dueIn: 10, lastAgo: 2,
      notes: "Board wants a 5% discount for a two-year support term.", checklist: [["Revise payment terms", "todo"], ["Send revised quote", "todo"]] },
    { name: "Cold Store Cameras", client: cl.pdh, site: cl.pdh.sites[1], stage: "negotiation", value: 12900, owner: "Michael", team: ["Shavene"], leadSource: "Referral", dueIn: 15, lastAgo: 3,
      checklist: [["Confirm low-temperature housings", "complete"], ["Agree install dates", "todo"]] },
    { name: "Boatyard Access Control", client: cl.orm, site: cl.orm.sites[1], stage: "win", value: 27400, owner: "Rochelle", team: ["Marvin"], leadSource: "Inbound", dueIn: 28, lastAgo: 1,
      notes: "Signed. Hand over to Projects next week.", checklist: [["Collect deposit", "complete"], ["Hand over to Projects", "todo"]] },
    { name: "Staff Village Intercom", client: cl.hvr, site: cl.hvr.sites[1], stage: "win", value: 15800, owner: "Shanice", team: ["Venessa"], leadSource: "Recurring Client", dueIn: 35, lastAgo: 8,
      checklist: [["Countersign contract", "complete"], ["Order door stations", "todo"]] },
    { name: "Senior Campus Video Surveillance", client: cl.scps, site: cl.scps.sites[0], stage: "lose", value: 38900, owner: "Donovan", team: ["Joshua"], leadSource: "Tender", dueIn: 2, lastAgo: 9,
      notes: "Lost on price to a lower bid. Ask for feedback.", checklist: [["Request tender feedback", "todo"], ["Log lessons learned", "todo"]] },
    { name: "Dock Door Sensors", client: cl.bmlDup, site: cl.bmlDup.sites[0], stage: "lead", value: 6400, owner: "Denise", team: [], leadSource: "Inbound", dueIn: 42, lastAgo: 1,
      notes: "Came in under a misspelled client name.", checklist: [["Confirm door count", "todo"], ["Merge duplicate client record", "todo"]] },
  ];
  for (const [i, d] of deals.entries()) {
    const history = salesHistory(d.stage, d.lastAgo);
    const id = await insertProject(c, { ...d, name: d.client.code ? `${d.client.code}: ${d.name}` : d.name, pipeline: "sales", history, lastActivity: d.lastAgo });
    for (const [title, status] of d.checklist) {
      await c.query(
        `INSERT INTO tasks (project_id, title, status, priority, created_at, updated_at, completed_at, outlook_sync) VALUES ($1, $2, $3, 'medium', $4, $5, $6, FALSE)`,
        [id, title, status, at(-history[0][1], 9), at(-d.lastAgo, 13), status === "complete" ? at(-d.lastAgo, 13) : null]
      );
    }
    // Forecast fields (F30): system type from the deal, chance from its stage, close month from its due date.
    const close = new Date(at(d.dueIn + 20, 12));
    const system = /camera|surveillance|cctv|video/i.test(d.name) ? "CCTV" : /access|door|badge|card/i.test(d.name) ? "Access Control" : /intercom/i.test(d.name) ? "Intercom" : "Structured Cabling";
    await c.query(
      // Every fifth deal has no value yet, as on the real forecast.
      `UPDATE projects SET updated_at = $2, system_type = $3, chance_of_sale = $4, forecast_close_month = $5, forecast_close_year = $6,
         value = CASE WHEN $7 THEN NULL ELSE value END WHERE id = $1`,
      [id, at(-d.lastAgo, 13), system, DEMO_CHANCE[d.stage] ?? 0.25, close.getMonth() + 1, close.getFullYear(), i % 5 === 4]
    );
  }
  return deals.length;
}

// ── Assets and installation ─────────────────────────────────────────────────
interface LibraryDevice { id: string; manufacturer: string | null; model: string }
type AssetSpec = { zone: string; category: string; system: "VSS" | "EAC" | "Intercom"; device?: LibraryDevice | null; purpose: string; qty: number; cost: number; cable?: { cableType: string; runDescription: string; costPerFt: number; lengthFt: number } };

async function addAssets(c: PoolClient, projectId: string, specs: AssetSpec[]) {
  const zones = new Map<string, string>();
  for (const s of specs) {
    if (!zones.has(s.zone)) {
      zones.set(s.zone, (await c.query(`INSERT INTO install_zones (project_id, name, sort_order) VALUES ($1, $2, $3) RETURNING id`, [projectId, s.zone, zones.size])).rows[0].id);
    }
    const asset = await c.query(
      `INSERT INTO project_assets (project_id, category, system, device_store_ref, cable_spec, unit_cost, quantity, location, zone_id, purpose) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [projectId, s.category, s.system, s.device?.id ?? null, s.cable ? JSON.stringify(s.cable) : null, s.cable ? null : s.cost, s.qty, s.zone, zones.get(s.zone), s.device ? "" : s.purpose]
    );
    await syncAssetLineItem(c, asset.rows[0].id);
    await syncAssetDevices(c, asset.rows[0].id);
  }
}

interface InstallDevice { id: string; name: string; type: string; zone: string }
async function devicesOf(c: PoolClient, projectId: string): Promise<InstallDevice[]> {
  return (await c.query(
    `SELECT d.id, d.name, d.type, z.name AS zone FROM install_devices d JOIN install_zones z ON z.id = d.zone_id WHERE z.project_id = $1 ORDER BY z.sort_order, d.name`,
    [projectId]
  )).rows;
}

let serialSeq = 0;
const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
// As-built details. Serials start DMO- and MACs use a locally administered prefix (02:...), so
// nothing collides with real hardware.
function asBuilt(prefix: string) {
  serialSeq++;
  return { serial: `DMO-${prefix}-${String(serialSeq).padStart(4, "0")}`, mac: `02:DE:00:${hex(serialSeq >> 8)}:${hex(serialSeq & 255)}:${hex(17)}`, ip: `10.20.${Math.floor(serialSeq / 200)}.${(serialSeq % 200) + 20}`, firmware: "10.12.4" };
}

async function completeDevice(c: PoolClient, d: InstallDevice, assignee: string, ago: number, prefix: string) {
  const b = asBuilt(prefix);
  await c.query(
    `UPDATE install_devices SET status = 'complete', assignee = $2, serial_number = $3, mac_address = $4, ip_address = $5, firmware = $6, warranty_expiry = $7, completed_at = $8, updated_at = $8 WHERE id = $1`,
    [d.id, assignee, b.serial, b.mac, b.ip, b.firmware, day(-ago + 3 * 365), at(-ago, 13)]
  );
  return b;
}

// ── Main seed ──────────────────────────────────────────────────────────────
async function seed(c: PoolClient) {
  const cl = await seedClients(c);
  const dealCount = await seedDeals(c, cl);

  // Real Device Library cameras, spread across the list. EAC and Intercom assets use a library
  // device of their category when there is one, and are otherwise described by their purpose.
  const library = async (category: string): Promise<LibraryDevice[]> =>
    (await c.query(`SELECT id, manufacturer, model FROM devices WHERE NOT discontinued AND category = $1 ORDER BY manufacturer, model`, [category])).rows;
  const cameras = await library("camera");
  const pick = (list: LibraryDevice[], i: number) => (list.length ? list[Math.floor((i * list.length) / 5) % list.length] : null);
  const [camA, camB, camC, camD] = [0, 1, 2, 3].map((i) => pick(cameras, i));
  const reader = pick(await library("access-control"), 0);
  const station = pick(await library("intercom"), 0);
  const nvr = pick(await library("nvr"), 0);
  const cam = (zone: string, device: LibraryDevice | null, qty: number, cost: number): AssetSpec => ({ zone, category: "camera", system: "VSS", device, purpose: "IP camera", qty, cost });
  const nvrs = (zone: string, qty: number): AssetSpec => ({ zone, category: "network-hardware", system: "VSS", device: nvr, purpose: "NVR, 32-channel", qty, cost: 2850 });
  const eac = (zone: string, purpose: string, qty: number, cost: number, device: LibraryDevice | null = null): AssetSpec => ({ zone, category: "access-control", system: "EAC", device, purpose, qty, cost });
  const intercom = (zone: string, purpose: string, qty: number, cost: number, device: LibraryDevice | null = null): AssetSpec => ({ zone, category: "intercom", system: "Intercom", device, purpose, qty, cost });

  const P = async (p: Omit<ProjectInput, "pipeline" | "stage">) => insertProject(c, { ...p, pipeline: "project", stage: "win" });

  // Planning
  const hvrCctv = await P({ name: "HVR: CCTV Refresh", client: cl.hvr, site: cl.hvr.sites[0], projectStage: "planning", value: 52400, owner: "Roger", team: ["Marvin", "Shanice"], dueIn: 60,
    history: [["planning", 9]], summary: "Replace 12 analogue cameras with IP cameras and a new recorder.", lastActivity: 2 });
  await addAssets(c, hvrCctv, [cam("Lobby", camA, 4, 420), cam("Car Park", camB, 6, 610), nvrs("Server Room", 2)]);
  const cbmcIntercom = await P({ name: "CBMC: Outpatient Clinic Intercom", client: cl.cbmc, site: cl.cbmc.sites[1], projectStage: "planning", value: 11800, owner: "Rochelle", team: ["Akeem"], dueIn: 45,
    history: [["planning", 3]], summary: "Video door station at the clinic entrance with handsets at reception.", lastActivity: 1 });
  await addAssets(c, cbmcIntercom, [intercom("Entrance", "Video door station", 2, 690, station), intercom("Reception", "Indoor answering unit", 3, 240)]);

  // Procurement (stalled: nothing has happened for 13 days)
  const scpsEac = await P({ name: "SCPS: Campus Access Control", client: cl.scps, site: cl.scps.sites[0], projectStage: "procurement", value: 23900, owner: "Donovan", team: ["Shavene"], dueIn: 30,
    history: [["planning", 40], ["procurement", 20]], summary: "Card access on the main gate and Admin Block doors.", lastActivity: 13 });
  await addAssets(c, scpsEac, [eac("Main Gate", "Card reader", 4, 310, reader), eac("Admin Block", "Door controller, 2-door", 2, 980), eac("Admin Block", "Exit button", 4, 45)]);

  // Installation
  const cbmcVss = await P({ name: "CBMC: Hospital Video Surveillance Upgrade", client: cl.cbmc, site: cl.cbmc.sites[0], projectStage: "installation", value: 88500, owner: "Roger", team: ["Marvin", "Akeem", "Venessa"], dueIn: 21,
    history: [["planning", 75], ["procurement", 55], ["installation", 30]], summary: "New cameras across the lobby, corridors and car park, with two recorders.", lastActivity: 0 });
  await addAssets(c, cbmcVss, [
    cam("Lobby", camA, 6, 420), cam("Corridors", camA, 8, 420), cam("Car Park", camB, 4, 610), nvrs("Server Room", 2),
    { zone: "Server Room", category: "cable-wire", system: "VSS", purpose: "Cable run", qty: 1, cost: 0, cable: { cableType: "Cat6 UTP", runDescription: "Server Room to Corridors", costPerFt: 0.45, lengthFt: 850 } },
  ]);
  const pdhVss = await P({ name: "PDH: Perimeter and Dock Cameras", client: cl.pdh, site: cl.pdh.sites[0], projectStage: "installation", value: 64300, owner: "Michael", team: ["Shavene", "Venessa", "Donovan"], dueIn: 35,
    history: [["planning", 60], ["procurement", 38], ["installation", 12]], summary: "Loading dock and perimeter fence cameras, gatehouse intercom.", lastActivity: 1 });
  await addAssets(c, pdhVss, [cam("Loading Dock", camB, 6, 610), cam("Perimeter Fence", camD, 8, 740), intercom("Gatehouse", "Video door station", 2, 690, station), nvrs("Server Room", 2)]);

  // Commissioning
  const bmlEac = await P({ name: "BML: Warehouse Access and Intercom", client: cl.bml, site: cl.bml.sites[0], projectStage: "commissioning", value: 41700, owner: "Denise", team: ["Akeem", "Marvin"], dueIn: 7,
    history: [["planning", 110], ["procurement", 90], ["installation", 60], ["commissioning", 10]], summary: "Card access on warehouse and office doors, reception intercom, yard cameras.", lastActivity: 2 });
  await addAssets(c, bmlEac, [eac("Warehouse Doors", "Card reader", 6, 310, reader), eac("Office", "Door controller, 2-door", 3, 980), intercom("Reception", "Video door station", 2, 690, station), cam("Yard", camC, 4, 530)]);

  // Complete (closed 4 days ago)
  const ormVss = await P({ name: "ORM: Dock Surveillance", client: cl.orm, site: cl.orm.sites[0], projectStage: "complete", value: 36900, owner: "Rochelle", team: ["Marvin"], dueIn: -4,
    history: [["planning", 150], ["procurement", 120], ["installation", 80], ["commissioning", 25], ["complete", 4]], summary: "Dock and office cameras with a recorder in the marina office.", lastActivity: 4 });
  await addAssets(c, ormVss, [cam("Docks", camC, 8, 530), cam("Marina Office", camA, 2, 420), nvrs("Server Room", 2)]);

  // Support
  const hvrSupport = await P({ name: "HVR: Support Contract", client: cl.hvr, site: cl.hvr.sites[0], projectStage: "support", supportType: "contract-support", value: 6000, owner: "Joshua", team: ["Venessa", "Akeem"], dueIn: 180,
    history: [["support", 200]], summary: "Annual support: quarterly maintenance and 4-hour response.", lastActivity: 2 });
  const cbmcSupport = await P({ name: "CBMC: Support", client: cl.cbmc, site: cl.cbmc.sites[0], projectStage: "support", supportType: "contract-support", value: 4800, owner: "Roger", team: ["Akeem", "Venessa"], dueIn: 240,
    history: [["support", 120]], summary: "Service requests from CAMS for the hospital's cameras and doors.", lastActivity: 1 });

  // Install devices by stage. Planning and procurement stay pending (as created).
  const techs = ["Marvin", "Akeem", "Shavene", "Venessa", "Donovan"];
  const installing = async (projectId: string, prefix: string, startAgo: number) => {
    const devices = await devicesOf(c, projectId);
    let failed = false;
    for (const [i, d] of devices.entries()) {
      const assignee = techs[i % techs.length];
      const k = i % 5;
      if (k <= 1) await completeDevice(c, d, assignee, Math.max(1, startAgo - i), prefix);
      else if (k === 2) await c.query(`UPDATE install_devices SET status = 'in-progress', assignee = $2, updated_at = $3 WHERE id = $1`, [d.id, assignee, at(-1, 11)]);
      else if (k === 3 && !failed) {
        failed = true;
        await c.query(`UPDATE install_devices SET status = 'failed', assignee = $2, notes = $3, updated_at = $4 WHERE id = $1`,
          [d.id, assignee, "Won't power up: PoE port fault on the switch. Replacement ordered.", at(-2, 16)]);
      } else await c.query(`UPDATE install_devices SET assignee = $2, updated_at = $3 WHERE id = $1`, [d.id, assignee, at(-startAgo, 9)]);
    }
    return devices;
  };
  const cbmcDevices = await installing(cbmcVss, "CB", 25);
  await installing(pdhVss, "PD", 10);
  const allDone = async (projectId: string, prefix: string, ago: number) => {
    const devices = await devicesOf(c, projectId);
    for (const [i, d] of devices.entries()) await completeDevice(c, d, techs[i % techs.length], ago + (i % 6), prefix);
    return devices;
  };
  const bmlDevices = await allDone(bmlEac, "BM", 14);
  const ormDevices = await allDone(ormVss, "OR", 30);
  // Untouched devices on the stalled project last changed when it moved to procurement.
  await c.query(`UPDATE install_devices SET updated_at = $2 WHERE zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`, [scpsEac, at(-20, 10)]);
  for (const id of [hvrCctv, cbmcIntercom]) await c.query(`UPDATE install_devices SET updated_at = $2 WHERE zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`, [id, at(-1, 10)]);

  // Commissioning checklists: every BML device, mostly pass, one fail, a few pending.
  for (const [i, d] of bmlDevices.entries()) {
    const pending = i >= bmlDevices.length - 3;
    const status = pending ? "pending" : i === 2 ? "fail" : "pass";
    await c.query(
      `INSERT INTO commissioning_checklists (project_id, device_id, device_name, location, status, notes, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [bmlEac, d.id, d.name, d.zone, status, status === "fail" ? "Door releases but doesn't relock: strike misaligned. Re-test after adjustment." : null, at(-8, 9), pending ? at(-8, 9) : at(-3 - (i % 4), 15)]
    );
  }
  await audit(c, bmlEac, "Commissioning", "Commissioning checklist started", "Akeem", at(-8, 9));

  // Change orders: approved and rejected on CBMC, pending on PDH.
  const co = async (projectId: string, title: string, description: string, cost: number, status: string, by: string, ago: number) => {
    await c.query(`INSERT INTO change_orders (project_id, title, description, cost_impact, status, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [projectId, title, description, cost, status, by, at(-ago, 10), at(-Math.max(0, ago - 3), 15)]);
    if (status !== "submitted") await audit(c, projectId, `Change order ${status}`, `${title} (${status})`, by, at(-Math.max(0, ago - 3), 15));
  };
  await co(cbmcVss, "Two extra cameras in the Pharmacy corridor", "Client asked for coverage of the new pharmacy entrance.", 3450, "approved", "Roger", 18);
  await co(cbmcVss, "Upgrade recorder storage to 64 TB", "90-day retention instead of 30.", 5200, "rejected", "Roger", 12);
  await co(pdhVss, "Extra perimeter camera at the east gate", "Blind spot found during installation.", 1980, "submitted", "Michael", 2);

  // Subcontractors, their documents (sample files in public/demo) and assignments.
  // Each is a demo contractor company (F25) with a portal user, so the contractor portal can be tried.
  const sub = async (projectId: string, name: string, trade: string, email: string, portalUser: [string, string] | null, docs: [string, string][], uploader: string) => {
    const domain = email.split("@")[1];
    const company = (await c.query(`INSERT INTO contractor_companies (name, email_domains, is_demo, created_at) VALUES ($1, $2, TRUE, $3) RETURNING id`, [name, [domain], at(-30, 10)])).rows[0].id;
    if (portalUser) {
      await c.query(`INSERT INTO external_users (email, name, role, contractor_company_id, show_demo, invited_by, invited_at, created_at) VALUES ($1, $2, 'contractor', $3, TRUE, 'Roger', $4, $4)`,
        [portalUser[0], portalUser[1], company, at(-20, 11)]);
    }
    const id = (await c.query(`INSERT INTO subcontractors (project_id, name, trade, email, contractor_company_id, is_demo, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6) RETURNING id`,
      [projectId, name, trade, email, company, at(-20, 10)])).rows[0].id;
    for (const [filename, url] of docs) {
      await c.query(`INSERT INTO subcontractor_documents (subcontractor_id, filename, file_url, uploaded_by, created_at) VALUES ($1, $2, $3, $4, $5)`, [id, filename, url, uploader, at(-15, 11)]);
    }
    return id as string;
  };
  const fibre = await sub(cbmcVss, "Kingston Fibre Splicing Co.", "Fibre optics", "jobs@kingstonfibre.example", ["dispatch@kingstonfibre.example", "Andre Campbell"], [["Fibre test results.txt", "/demo/fibre-test-results.txt"]], "Roger");
  const trench = await sub(pdhVss, "Island Trench & Conduit Ltd", "Civil works", "office@islandtrench.example", null,
    [["Scope of works - trenching.txt", "/demo/scope-of-works-trenching.txt"], ["Insurance certificate.txt", "/demo/insurance-certificate.txt"]], "Michael");

  // The fibre contractor's devices: the Car Park cameras on the hospital job.
  await c.query(`UPDATE install_devices d SET subcontractor_id = $2 FROM install_zones z WHERE z.id = d.zone_id AND z.project_id = $1 AND z.name = 'Car Park'`, [cbmcVss, fibre]);
  // A demo client company with a portal user (F25): Coral Bay Medical Centre, its installation
  // schedule shared with it, and a change order waiting for its decision.
  await c.query(`UPDATE clients SET email_domains = $2 WHERE id = $1`, [cl.cbmc.id, ["coralbaymedical.example"]]);
  await c.query(`INSERT INTO external_users (email, name, role, client_id, show_demo, invited_by, invited_at, created_at) VALUES ('ricardo.lewis@coralbaymedical.example', 'Ricardo Lewis', 'client', $1, TRUE, 'Roger', $2, $2)`, [cl.cbmc.id, at(-25, 10)]);
  await c.query(`INSERT INTO documents (project_id, filename, file_url, file_type, file_size, uploaded_by, kind, shared_with_client, created_at) VALUES ($1, 'Installation schedule.txt', '/demo/installation-schedule.txt', 'text/plain', 330, 'Roger', 'file', TRUE, $2)`, [cbmcVss, at(-28, 10)]);
  await co(cbmcVss, "Add a camera at the Pharmacy store room", "Covers the store room door, which the Pharmacy corridor camera can't see.", 1150, "submitted", "Roger", 1);

  // Tasks: every status and priority, some overdue, several this week and next, across the team.
  const tasks: [string, number, number, TaskRow[]][] = [
    [hvrCctv, 9, 2, [
      ["Confirm camera positions with resort security", "Roger", "in-progress", "high", 2], ["Draft network plan for Car Park cameras", "Shanice", "todo", "medium", 6],
      ["Request floor plans from facilities", "Marvin", "complete", "low", -5, 6], ["Book site survey with Operations", "Roger", "todo", "high", -2],
      ["Prepare kick-off agenda", "Shanice", "review", "low", 9], ["Check power at Car Park poles", "Marvin", "todo", "medium", 12]]],
    [cbmcIntercom, 3, 1, [
      ["Survey clinic entrance for door station", "Akeem", "todo", "high", 1], ["Confirm handset locations with reception", "Rochelle", "todo", "medium", 4],
      ["Order sample door station", "Rochelle", "in-progress", "medium", 8], ["Kick-off call with clinic manager", "Rochelle", "complete", "low", -1, 1]]],
    [scpsEac, 20, 13, [
      ["Approve card reader quote from supplier", "Donovan", "review", "high", -4], ["Collect staff list for access cards", "Shavene", "todo", "medium", -1],
      ["Order door controllers", "Donovan", "todo", "high", 3], ["Confirm lock types for Admin Block", "Shavene", "in-progress", "medium", 10],
      ["Agree install window with the school", "Donovan", "todo", "low", 13]]],
    [cbmcVss, 30, 0, [
      ["Mount Lobby cameras", "Marvin", "complete", "high", -6, 5], ["Pull cable from Server Room to Corridors", "Akeem", "in-progress", "high", 1],
      ["Replace failed Corridor camera", "Venessa", "todo", "high", -1], ["Configure recorder schedules", "Akeem", "todo", "medium", 3],
      ["Fibre splicing between buildings", "Venessa", "in-progress", "medium", 5, undefined, "fibre"], ["Check Car Park pole foundations", "Marvin", "review", "medium", 2],
      ["Update as-built drawings", "Roger", "todo", "low", 11], ["Weekly progress report to client", "Roger", "complete", "low", -2, 2]]],
    [pdhVss, 12, 1, [
      ["Trench and conduit along perimeter fence", "Shavene", "in-progress", "high", 0, undefined, "trench"], ["Mount Loading Dock cameras", "Venessa", "in-progress", "high", 2],
      ["Install gatehouse door station", "Donovan", "todo", "medium", 4], ["Rack and power the recorders", "Shavene", "todo", "medium", 6],
      ["Submit conduit route drawing", "Michael", "complete", "medium", -8, 7, "trench"], ["Chase power supply delivery", "Michael", "todo", "high", -3],
      ["Perimeter camera aiming walk-through", "Venessa", "todo", "medium", 9], ["Client update meeting", "Michael", "todo", "low", 13]]],
    [bmlEac, 10, 2, [
      ["Re-test Office door controller", "Akeem", "in-progress", "high", 0], ["Enrol staff access cards", "Marvin", "todo", "medium", 3],
      ["Commissioning report to client", "Denise", "todo", "high", 5], ["Program intercom call groups", "Akeem", "complete", "medium", -3, 2],
      ["Yard camera night test", "Marvin", "review", "medium", 1], ["Training for warehouse supervisors", "Denise", "todo", "low", 10]]],
    [ormVss, 30, 4, [
      ["Handover pack to marina office", "Rochelle", "complete", "medium", -5, 4], ["Final invoice", "Rochelle", "complete", "high", -4, 4],
      ["Remove temporary cabling", "Marvin", "complete", "low", -10, 9], ["30-day check-in call", "Rochelle", "todo", "low", 26]]],
    [hvrSupport, 30, 2, [
      ["Camera 4 offline at pool bar", "Venessa", "complete", "high", -20, 19], ["Reset recorder admin password", "Akeem", "complete", "medium", -15, 15],
      ["Quarterly preventive maintenance", "Venessa", "complete", "medium", -9, 8], ["Replace lobby power supply", "Akeem", "complete", "high", -6, 5],
      ["Export footage for insurance claim", "Joshua", "complete", "medium", -2, 2], ["Firmware update for all cameras", "Venessa", "in-progress", "low", 4],
      ["Annual contract renewal quote", "Joshua", "todo", "medium", 20], ["Investigate night-time image noise", "Akeem", "todo", "low", -1]]],
  ];
  const subs: Record<string, string> = { fibre, trench };
  let taskCount = 0;
  for (const [projectId, createdAgo, updatedAgo, rows] of tasks) {
    for (const t of rows) {
      await insertTask(c, projectId, t, { createdAgo, updatedAgo, subId: t[6] ? subs[t[6]] : null });
      taskCount++;
    }
  }

  // CAMS service requests (F26) on CBMC's Support item, as CAMS would send them. Negative request
  // ids can't clash with real CAMS ids, and demo tasks never call CAMS.
  const camsTasks: [id: number, sr: string, subject: string, body: string, requester: string, assignee: string | null, priority: string, status: string, sync: string | null, createdAgo: number, doneAgo?: number][] = [
    [-101, "SR-D101", "Camera offline in Emergency waiting area", "Camera EMR-03 shows no video since this morning.", "Ricardo Lewis", "Akeem", "high", "in-progress", null, 2],
    [-102, "SR-D102", "Badge reader at Pharmacy rejects valid cards", "Two pharmacists couldn't badge in on the night shift.", "Ricardo Lewis", "Venessa", "high", "todo", null, 1],
    [-103, "SR-D103", "Export footage for incident report", "Car park, Tuesday 14:00 to 15:00.", "Security Desk", null, "medium", "todo", null, 0],
    [-104, "SR-D104", "Recorder disk warning on NVR-2", "Disk 3 health warning on the server room recorder.", "Ricardo Lewis", "Akeem", "medium", "complete", "done", 9, 7],
    [-105, "SR-D105", "Door held-open alarm at Records", "Alarm sounds every few minutes at the Records door.", "Records Office", "Venessa", "low", "complete", "closed_in_cams", 14, 12],
  ];
  for (const [id, sr, subject, body, requester, assignee, priority, status, sync, createdAgo, doneAgo] of camsTasks) {
    const done = status === "complete";
    await c.query(
      `INSERT INTO tasks (project_id, title, description, assignee, status, priority, created_at, updated_at, completed_at, outlook_sync,
         cams_request_id, cams_sr_code, cams_requester, cams_status, cams_sync_status, cams_sync_attempts, cams_sync_at, cams_close_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, $11, $12, $13, $14, $15, $9, $16)`,
      [cbmcSupport, `${sr}: ${subject}`, body, assignee, status, priority, at(-createdAgo, 9), done ? at(-doneAgo!, 15) : at(-createdAgo, 10), done ? at(-doneAgo!, 15) : null,
       id, sr, requester, done ? "Resolved" : status === "in-progress" ? "In Progress" : "Open", sync, sync === "done" ? 1 : 0, sync === "done" ? assignee : null]
    );
    taskCount++;
  }

  // Recent installation activity for Recent activity and Pulse.
  await audit(c, cbmcVss, "Installation update", "Lobby cameras marked complete", "Marvin", at(-5, 16));
  await audit(c, cbmcVss, "Installation update", "Corridors camera marked failed: PoE port fault", "Venessa", at(-2, 16));
  await audit(c, pdhVss, "Installation update", "Loading Dock cameras in progress", "Venessa", at(-1, 15));
  await audit(c, ormVss, "Closeout", "Handover pack sent to the client", "Rochelle", at(-4, 12));

  // Each project's last update, for "stalled" and the activity dates.
  const lastActivity: [string, number][] = [[hvrCctv, 2], [cbmcIntercom, 1], [scpsEac, 13], [cbmcVss, 0], [pdhVss, 1], [bmlEac, 2], [ormVss, 4], [hvrSupport, 2]];
  for (const [id, ago] of lastActivity) await c.query(`UPDATE projects SET updated_at = $2 WHERE id = $1`, [id, at(-ago, 12)]);

  await seedHistory(c, cl, { camB, camD, reader }, { hvrSupport, cbmcSupport });

  const inventory = await seedInventory(c, { camA, camC, camD }, { cbmcVss, pdhVss, scpsEac, ormVss }, { cbmc: cbmcDevices, orm: ormDevices });
  await seedProcurement(c, { hvrCctv, scpsEac, cbmcVss, pdhVss, bmlEac, ormVss }, { camC, reader });
  return { dealCount, taskCount, inventory };
}

// ── History for the dashboard trends (F36) ─────────────────────────────────
// A year of won and lost deals, a finished project whose devices went in over the last 12 weeks,
// and 12 weeks of support requests, so the dashboards' monthly and weekly charts have a shape.
const SALES_TEAM = ["Roger", "Donovan", "Denise", "Rochelle", "Michael"];
const CLOSED_DEALS = ["Lobby Camera Upgrade", "Gate Access Control", "Warehouse Cameras", "Office Intercom", "Server Room Access", "Car Park Cameras", "Reception Door Station",
  "Perimeter Cameras", "Staff Entrance Readers", "Loading Bay Cameras", "Pharmacy Cameras", "Main Office Access", "Dock Cameras", "Front Desk Intercom", "Records Room Access",
  "Fence Line Cameras", "Clinic Access Control", "Yard Cameras", "Back Office Readers", "Pool Area Cameras", "Gatehouse Intercom", "Admin Block Cameras", "Stairwell Readers",
  "Garage Cameras", "Kitchen Door Access", "Lift Lobby Cameras", "Workshop Readers", "Boardroom Intercom"];
const SUPPORT_TITLES = ["Camera offline", "Card reader not responding", "Export footage for incident", "Recorder disk warning", "Door held-open alarm", "Intercom no audio",
  "Night image too dark", "Reset user password", "Camera view blocked", "Door won't relock", "Add new staff cards", "Recorder time drift"];

async function seedHistory(c: PoolClient, cl: Awaited<ReturnType<typeof seedClients>>, dev: { camB: LibraryDevice | null; camD: LibraryDevice | null; reader: LibraryDevice | null },
  support: { hvrSupport: string; cbmcSupport: string }) {
  // Won and lost deals: [wins, losses] per month, oldest first.
  const perMonth: [number, number][] = [[1, 1], [2, 0], [1, 2], [2, 1], [3, 1], [1, 0], [2, 1], [2, 2], [3, 0], [1, 1], [2, 1], [3, 1]];
  const clients = [cl.hvr, cl.bml, cl.cbmc, cl.scps, cl.pdh, cl.orm];
  let n = 0;
  for (const [m, [wins, losses]] of perMonth.entries()) {
    const monthsAgo = perMonth.length - 1 - m;
    for (let k = 0; k < wins + losses; k++, n++) {
      const stage = k < wins ? "win" : "lose";
      const client = clients[n % clients.length];
      const lastAgo = Math.max(1, monthsAgo * 30 + 3 + ((k * 9 + n * 5) % 24));
      const name = `${client.code}: ${CLOSED_DEALS[n % CLOSED_DEALS.length]}`;
      const value = 6000 + ((n * 7919) % 55) * 1000;
      const history = salesHistory(stage, lastAgo, 9);
      const id = await insertProject(c, { name, client, site: client.sites[0], pipeline: "sales", stage, value, owner: SALES_TEAM[n % SALES_TEAM.length], team: [],
        leadSource: ["Referral", "Inbound", "Tender", "Recurring Client", "Outbound"][n % 5], dueIn: -lastAgo, history, lastActivity: lastAgo });
      const closed = new Date(at(-lastAgo, 12));
      const system = /camera/i.test(name) ? "CCTV" : /access|reader/i.test(name) ? "Access Control" : /intercom|door station/i.test(name) ? "Intercom" : "Structured Cabling";
      await c.query(`UPDATE projects SET updated_at = $2, system_type = $3, chance_of_sale = $4, forecast_close_month = $5, forecast_close_year = $6 WHERE id = $1`,
        [id, at(-lastAgo, 13), system, stage === "win" ? 1 : 0, closed.getMonth() + 1, closed.getFullYear()]);
    }
  }

  // A finished project whose 40 devices went in steadily over the last 12 weeks.
  const pdhCold = await insertProject(c, { name: "PDH: Cold Store Security", client: cl.pdh, site: cl.pdh.sites[1], pipeline: "project", stage: "win", projectStage: "complete", value: 58200,
    owner: "Michael", team: ["Shavene", "Marvin"], dueIn: -2, history: [["planning", 120], ["procurement", 100], ["installation", 84], ["commissioning", 12], ["complete", 2]],
    summary: "Cold store and loading bay cameras with card access on the store doors.", lastActivity: 2 });
  const cam = (zone: string, device: LibraryDevice | null, qty: number, cost: number): AssetSpec => ({ zone, category: "camera", system: "VSS", device, purpose: "IP camera", qty, cost });
  await addAssets(c, pdhCold, [cam("Cold Store", dev.camB, 16, 610), cam("Loading Bay", dev.camD, 12, 740),
    { zone: "Store Doors", category: "access-control", system: "EAC", device: dev.reader, purpose: "Card reader", qty: 12, cost: 310 }]);
  const techs = ["Marvin", "Akeem", "Shavene", "Venessa", "Donovan"];
  const devices = await devicesOf(c, pdhCold);
  // Uneven weeks: some busy, some quiet.
  const weekLoad = [2, 3, 5, 4, 1, 3, 6, 4, 2, 5, 3, 2];
  let d = 0;
  for (const [w, count] of weekLoad.entries()) {
    for (let k = 0; k < count && d < devices.length; k++, d++) await completeDevice(c, devices[d], techs[d % techs.length], 83 - w * 7 - (k % 5), "CS");
  }
  for (; d < devices.length; d++) await completeDevice(c, devices[d], techs[d % techs.length], 3, "CS");

  // Support requests over the last 12 weeks, most closed within a few days; the newest are open.
  for (let i = 0; i < 40; i++) {
    const createdAgo = 84 - Math.round(i * 2.05);
    const open = createdAgo <= 6 || i % 13 === 5;
    const took = 1 + ((i * 5) % 8);
    const assignee = ["Venessa", "Akeem", "Joshua", "Marvin"][i % 4];
    await insertTask(c, i % 2 ? support.hvrSupport : support.cbmcSupport,
      [SUPPORT_TITLES[i % SUPPORT_TITLES.length], assignee, open ? (i % 3 ? "todo" : "in-progress") : "complete", ["high", "medium", "low"][i % 3], -createdAgo + 5, open ? undefined : Math.max(0, createdAgo - took)],
      { createdAgo, updatedAgo: Math.max(0, createdAgo - 1) });
  }
}

// ── Procurement (F27) ───────
// One order at every stage, and one late (ETA passed, still Ordered). Received and On site orders go
// through receiveOrder, so their stock is in demo inventory reserved to the project. Demo orders
// never notify anyone (lib/procurement.ts skips demo projects).
async function seedProcurement(c: PoolClient, pr: Record<"hvrCctv" | "scpsEac" | "cbmcVss" | "pdhVss" | "bmlEac" | "ormVss", string>, dev: { camC: LibraryDevice | null; reader: LibraryDevice | null }) {
  type Ev = [stage: string, ago: number, location: string | null, note: string | null, who: string];
  const order = async (projectId: string, o: { supplier: string; po: string; carrier: string; tracking: string; orderedAgo: number; etaIn: number; shipping: number; other?: number; notes?: string; items: { description: string; qty: number; cost: number; device?: LibraryDevice | null }[]; events: Ev[] }) => {
    const stage = o.events[o.events.length - 1][0];
    const id = (await c.query(
      `INSERT INTO purchase_orders (project_id, supplier, po_number, carrier, tracking_number, ordered_date, expected_arrival, stage, notes, shipping_cost, other_costs, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Denise', $12, $13) RETURNING id`,
      [projectId, o.supplier, o.po, o.carrier, o.tracking, day(-o.orderedAgo), day(o.etaIn), stage, o.notes ?? null, o.shipping, o.other ?? null, at(-o.orderedAgo, 9), at(-o.events[o.events.length - 1][1], 15)]
    )).rows[0].id as string;
    for (const [n, it] of o.items.entries()) {
      await c.query(`INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, device_id, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`, [id, it.description, it.qty, it.cost, it.device?.id ?? null, n]);
    }
    for (const [s, ago, location, note, who] of o.events) {
      await c.query(`INSERT INTO purchase_order_events (order_id, stage, occurred_at, location, note, logged_by, logged_by_email) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, s, at(-ago, 11), location, note, who, emailForTeamMember(who)]);
    }
    if (stage === "received" || stage === "on_site") {
      const receivedAgo = o.events.find((e) => e[0] === "received")?.[1] ?? o.events[o.events.length - 1][1];
      await receiveOrder(c, id, actor("Akeem"));
      await c.query(`UPDATE inventory_transactions SET created_at = $2 WHERE purchase_order_id = $1`, [id, at(-receivedAgo, 14)]);
      await c.query(`UPDATE purchase_orders SET received_at = $2 WHERE id = $1`, [id, at(-receivedAgo, 14)]);
    }
  };
  const ordered = (ago: number): Ev => ["ordered", ago, "Miami, FL", null, "Denise"];

  // Ordered, on time
  await order(pr.hvrCctv, { supplier: "ADI Global", po: "DEMO-PO-1101", carrier: "FedEx", tracking: "771234560011", orderedAgo: 2, etaIn: 12, shipping: 140,
    items: [{ description: "4MP bullet camera", qty: 6, cost: 395 }, { description: "Cat6 UTP box, 1000 ft", qty: 2, cost: 165 }], events: [ordered(2)] });
  // Late: ETA passed 5 days ago, still Ordered
  await order(pr.scpsEac, { supplier: "Anixter", po: "DEMO-PO-1088", carrier: "UPS", tracking: "1Z999AA10123456784", orderedAgo: 24, etaIn: -5, shipping: 95, notes: "Supplier says the readers are back-ordered.",
    items: [{ description: "Proximity card reader", qty: 4, cost: 210, device: dev.reader }, { description: "Door controller, 2-door", qty: 2, cost: 760 }], events: [ordered(24)] });
  // Shipped
  await order(pr.pdhVss, { supplier: "ScanSource", po: "DEMO-PO-1094", carrier: "DHL", tracking: "1234567890", orderedAgo: 9, etaIn: 4, shipping: 210, other: 380,
    items: [{ description: "PTZ camera, 25x", qty: 2, cost: 1450 }, { description: "Pole mount bracket", qty: 4, cost: 65 }],
    events: [ordered(9), ["shipped", 5, "Miami, FL", "Left the supplier's warehouse", "Denise"]] });
  // Arrived in Jamaica
  await order(pr.cbmcVss, { supplier: "ADI Global", po: "DEMO-PO-1079", carrier: "FedEx", tracking: "771234560022", orderedAgo: 16, etaIn: 1, shipping: 185, other: 520,
    items: [{ description: "PoE switch, 24-port", qty: 2, cost: 690 }, { description: "RJ45 connectors, bag of 100", qty: 5, cost: 24 }],
    events: [ordered(16), ["shipped", 11, "Miami, FL", null, "Denise"], ["arrived_jamaica", 2, "Norman Manley Airport, Kingston", "Waiting on customs clearance", "Denise"]] });
  // Received (into demo inventory, reserved to the project)
  await order(pr.bmlEac, { supplier: "Anixter", po: "DEMO-PO-1062", carrier: "UPS", tracking: "1Z999AA10123456791", orderedAgo: 30, etaIn: -8, shipping: 160, other: 410,
    items: [{ description: "Dome camera", qty: 2, cost: 470, device: dev.camC }, { description: "Door contact, recessed", qty: 12, cost: 9 }],
    events: [ordered(30), ["shipped", 24, "Miami, FL", null, "Denise"], ["arrived_jamaica", 15, "Kingston Wharves", null, "Denise"], ["received", 10, "E-Tech office", "All boxes checked", "Akeem"]] });
  // On site
  await order(pr.ormVss, { supplier: "ScanSource", po: "DEMO-PO-1031", carrier: "Other", tracking: "KGN-55120", orderedAgo: 100, etaIn: -88, shipping: 120,
    items: [{ description: "Rack shelf, 1U", qty: 2, cost: 38 }],
    events: [ordered(100), ["shipped", 96, "Miami, FL", null, "Denise"], ["arrived_jamaica", 91, "Kingston Wharves", null, "Denise"], ["received", 89, "E-Tech office", null, "Marvin"], ["on_site", 85, "Marina office", null, "Marvin"]] });
}

// ── Inventory ───────────────────────────────────────────────────────────────
async function seedInventory(c: PoolClient, cams: Record<"camA" | "camC" | "camD", LibraryDevice | null>, projects: Record<"cbmcVss" | "pdhVss" | "scpsEac" | "ormVss", string>, installed: Record<"cbmc" | "orm", InstallDevice[]>) {
  const storage = await defaultLocationId(c);
  // EEST-057: "the van" is a technician's vehicle (Marvin's); everything else starts in the storage unit.
  const van = "marvin-vehicle";
  const place = async (id: string, loc: ItemLocation) => {
    await setItemLocation(c, id, loc);
    await c.query(`UPDATE inventory_transactions SET location_label = $2 WHERE item_id = $1`, [id, await labelOf(c, loc)]);
  };
  const category = async (name: string) => (await c.query(`SELECT id FROM inventory_categories WHERE lower(name) = lower($1) LIMIT 1`, [name])).rows[0]?.id ?? null;
  const camerasCat = await category("Cameras");
  const networkCat = await category("Network");
  const cableCat = await category("Cable & Wire");
  const mountsCat = await category("Mounts & Brackets");
  const powerCat = await category("Power (PSU/UPS)");
  const admin = actor("Denise");

  // Runs an action through the same code as the API, then dates its log entry.
  const act = async (itemId: string, input: ActionInput, who: { name: string; email: string | null }, ago: number, hour = 10) => {
    const logId = await applyAction(c, itemId, input, who);
    await c.query(`UPDATE inventory_transactions SET created_at = $2 WHERE id = $1`, [logId, at(-ago, hour)]);
  };

  let units = 0;
  const unit = async (o: { device: LibraryDevice | null; name: string; serial: string; mac: string; supplier: string; cost: number; boughtAgo: number; warrantyIn?: number; locationId?: string | null; categoryId: string | null }) => {
    const name = o.device ? `${o.device.manufacturer ?? ""} ${o.device.model}`.trim() : o.name;
    const id = (await c.query(
      `INSERT INTO inventory_items (kind, status, name, quantity_on_hand, device_id, category_id, supplier, serial_number, mac_address, purchase_date, warranty_expiry, purchase_cost, location_id, is_demo, created_at, updated_at)
       VALUES ('unit', 'in_storage', $1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, $11, $11) RETURNING id`,
      [name, o.device?.id ?? null, o.categoryId, o.supplier, o.serial, o.mac, day(-o.boughtAgo), day(o.warrantyIn ?? 3 * 365 - o.boughtAgo), o.cost, storage, at(-o.boughtAgo + 2, 9)]
    )).rows[0].id as string;
    await c.query(
      `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, location_id, status_after, quantity_after, notes, created_at)
       VALUES ($1, $2, $3, 'received', 1, $4, 'in_storage', 1, $5, $6)`,
      [id, admin.name, admin.email, storage, `PO from ${o.supplier}`, at(-o.boughtAgo + 2, 9)]
    );
    await place(id, o.locationId === van ? { type: "vehicle", technician: "Marvin" } : { type: "storage" });
    units++;
    return id;
  };

  const SUPPLIER = "Caribbean Security Supply Ltd";
  const mac = (n: number) => `02:DE:01:00:${hex(n >> 8)}:${hex(n & 255)}`;
  const batch = crypto.randomUUID();
  const marvin = actor("Marvin");
  const akeem = actor("Akeem");

  // Model A (used at CBMC and ORM): 2 installed at CBMC, 1 reserved for PDH, 2 checked out to Marvin
  // in a batch, 3 in storage (one in the van).
  const cbmcDone = installed.cbmc.filter((d) => d.type === "camera").slice(0, 2);
  const aIds: string[] = [];
  for (let i = 0; i < 8; i++) {
    const linked = cbmcDone[i];
    const ab = linked ? (await c.query(`SELECT serial_number, mac_address FROM install_devices WHERE id = $1`, [linked.id])).rows[0] : null;
    aIds.push(await unit({ device: cams.camA, name: "IP camera, dome", serial: ab?.serial_number ?? `DMO-A-${1001 + i}`, mac: ab?.mac_address ?? mac(100 + i), supplier: SUPPLIER, cost: 389, boughtAgo: 70, locationId: i === 7 ? van : storage, categoryId: camerasCat }));
  }
  for (const [i, d] of cbmcDone.entries()) await act(aIds[i], { action: "install", projectId: projects.cbmcVss, installDeviceId: d.id }, marvin, 6 - i, 15);
  await act(aIds[2], { action: "reserve", projectId: projects.pdhVss, notes: "For the east gate change order" }, admin, 3);

  // Model C (used at ORM): 2 installed at ORM, 1 defective, 1 to be returned, 2 in storage (one with
  // its warranty ending in 18 days).
  const ormDone = installed.orm.filter((d) => d.type === "camera").slice(0, 3);
  const cIds: string[] = [];
  for (let i = 0; i < 6; i++) {
    const linked = i < 2 ? ormDone[i] : null;
    const ab = linked ? (await c.query(`SELECT serial_number, mac_address FROM install_devices WHERE id = $1`, [linked.id])).rows[0] : null;
    cIds.push(await unit({ device: cams.camC, name: "IP camera, bullet", serial: ab?.serial_number ?? `DMO-C-${2001 + i}`, mac: ab?.mac_address ?? mac(200 + i), supplier: "Island Tech Distributors", cost: 465, boughtAgo: i === 4 ? 347 : 140, warrantyIn: i === 4 ? 18 : undefined, categoryId: camerasCat }));
  }
  for (let i = 0; i < 2; i++) await act(cIds[i], { action: "install", projectId: projects.ormVss, installDeviceId: ormDone[i]?.id ?? null }, marvin, 35 - i, 14);
  await act(cIds[2], { action: "reserve", projectId: projects.ormVss, purpose: "Spare for Docks" }, marvin, 40);
  await act(cIds[2], { action: "mark_defective", notes: "IR LEDs dead out of the box" }, marvin, 38);
  await act(cIds[3], { action: "install", projectId: projects.ormVss }, marvin, 34);
  await act(cIds[3], { action: "remove_from_site", notes: "Replaced under warranty: image fogging" }, marvin, 12);

  // Model D: 1 checked out to Marvin in the batch, 1 checked out to Akeem, 3 in storage (one in the
  // van with its warranty ending in 9 days).
  const dIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    dIds.push(await unit({ device: cams.camD, name: "IP camera, PTZ", serial: `DMO-D-${3001 + i}`, mac: mac(300 + i), supplier: SUPPLIER, cost: 1240, boughtAgo: i === 3 ? 356 : 45, warrantyIn: i === 3 ? 9 : undefined, locationId: i === 3 ? van : storage, categoryId: camerasCat }));
  }
  // Marvin's batch: two of model A and one of model D, for the CBMC job.
  for (const id of [aIds[3], aIds[4], dIds[0]]) await act(id, { action: "reserve", projectId: projects.cbmcVss, purpose: "Corridors install", batchId: batch }, admin, 4, 8);
  await act(dIds[1], { action: "reserve", projectId: projects.pdhVss, purpose: "Perimeter Fence" }, admin, 2, 8);

  // A tracked switch model with no Device Library entry: 1 reserved for SCPS, 3 in storage.
  const sIds: string[] = [];
  for (let i = 0; i < 4; i++) sIds.push(await unit({ device: null, name: "PoE switch, 16-port", serial: `DMO-S-${4001 + i}`, mac: mac(400 + i), supplier: "Island Tech Distributors", cost: 610, boughtAgo: 90, categoryId: networkCat }));
  await act(sIds[0], { action: "reserve", projectId: projects.scpsEac }, admin, 20);

  // Bulk stock: two at or below their low-stock level.
  const bulkItems: [string, string | null, number, number, string][] = [
    ["Cat6 UTP cable, 305 m box", cableCat, 14, 4, "Box"],
    ["RJ45 connectors, 100 pack", cableCat, 10, 5, "Pack"],
    ["Camera wall mount, small", mountsCat, 24, 6, "Each"],
    ["Camera pole mount, large", mountsCat, 10, 3, "Each"],
    ["12V 5A power supply", powerCat, 12, 4, "Each"],
    ["24V 10A power supply", powerCat, 8, 2, "Each"],
  ];
  const bulk: Record<string, string> = {};
  for (const [name, cat, qty, low, spec] of bulkItems) {
    const id = (await c.query(
      `INSERT INTO inventory_items (kind, name, quantity_on_hand, category_id, size_spec, supplier, low_stock_level, purchase_cost, location_id, is_demo, created_at, updated_at)
       VALUES ('bulk', $1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $9) RETURNING id`,
      [name, qty, cat, spec, SUPPLIER, low, name.startsWith("Cat6") ? 189 : 25, storage, at(-90, 9)]
    )).rows[0].id as string;
    await c.query(
      `INSERT INTO inventory_transactions (item_id, user_name, user_email, action, quantity, location_id, quantity_after, notes, created_at) VALUES ($1, $2, $3, 'received', $4, $5, $4, 'Opening stock', $6)`,
      [id, admin.name, admin.email, qty, storage, at(-90, 9)]
    );
    await place(id, { type: "storage" });
    bulk[name] = id;
  }
  await act(bulk["Cat6 UTP cable, 305 m box"], { action: "reserve", quantity: 4, projectId: projects.cbmcVss }, admin, 28);
  await act(bulk["Cat6 UTP cable, 305 m box"], { action: "check_in", quantity: 1, projectId: projects.cbmcVss, notes: "Part box returned" }, admin, 6);
  await act(bulk["RJ45 connectors, 100 pack"], { action: "reserve", quantity: 8, projectId: projects.pdhVss }, admin, 5); // leaves 2 (low: 5)
  await act(bulk["Camera wall mount, small"], { action: "install", quantity: 10, projectId: projects.ormVss }, marvin, 33);
  await act(bulk["Camera wall mount, small"], { action: "reserve", quantity: 6, projectId: projects.cbmcVss }, admin, 20);
  await act(bulk["Camera pole mount, large"], { action: "reserve", quantity: 4, projectId: projects.pdhVss }, admin, 9);
  await act(bulk["Camera pole mount, large"], { action: "reserve", quantity: 3, projectId: projects.cbmcVss }, admin, 7); // leaves 3 (low: 3)
  await act(bulk["12V 5A power supply"], { action: "install", quantity: 6, projectId: projects.ormVss }, marvin, 32);
  await act(bulk["12V 5A power supply"], { action: "reserve", quantity: 3, projectId: projects.cbmcVss }, admin, 4); // leaves 3 (low: 4)
  await act(bulk["24V 10A power supply"], { action: "adjust", quantity: 7, notes: "Stock count: one damaged in storage" }, admin, 15);

  return { units, bulk: bulkItems.length };
}

// ── Entry point ─────────────────────────────────────────────────────────────
function printCounts(title: string, counts: [string, number][]) {
  console.log(`\n${title}`);
  for (const [label, n] of counts) console.log(`  ${label.padEnd(26)} ${String(n).padStart(5)}`);
}

async function main() {
  const remove = process.argv.slice(2).includes("--remove");
  await initDB();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const removed = await removeDemo(client);
    const hadDemo = removed.some(([, n]) => n > 0);
    if (remove) {
      await client.query("COMMIT");
      printCounts(hadDemo ? "Removed demo data:" : "No demo data found. Removed:", removed);
      return;
    }
    await seed(client);
    const created = await countDemo(client);
    await client.query("COMMIT");
    if (hadDemo) printCounts("Replaced the previous demo data:", removed);
    printCounts(`Demo data created (dates relative to ${TODAY}):`, created);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error("Demo seed failed:", err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
