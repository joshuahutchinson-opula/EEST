// Imports the "Lead Data" sheet of the sales forecast workbook (F30) into the sales pipeline.
//
//   npm run import:forecast -- ./E-Tech_Sales_Forecast-2026.xlsx
//
// Each lead row is matched to an existing sales deal by client (Lead Name) and System Type, ignoring
// case and spacing. Deals imported before have the system type stored and match on it directly;
// deals that don't have one yet match when the system type appears in the deal's name, or when the
// deal is simply named after the client. Rows with the same client and system type match deals in
// order. Matches are updated; the rest are created as new sales deals (100% chance → Win, otherwise
// Proposal). Forecast close year is 2026. Running it again changes nothing more.
import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import pool, { initDB } from "../db";
import { linkProjectClient, linkProjectSite } from "../lib/clients";
import { TEAM_MEMBERS } from "../lib/teamMembers";
import { forecastSummary, MONTHS } from "../lib/forecastMath";

const CLOSE_YEAR = 2026;
// Lead owners in the sheet are full names; deals are owned by team names. "Rodrick Williams" is the
// owner the sheet gives Roger's existing deals (Lasco, Heritage Petroleum), so he maps to Roger.
const OWNER_ALIASES: Record<string, string> = { "rodrick williams": "Roger" };

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    const o = v as any;
    if ("result" in o) return cellText(o.result);
    if ("text" in o) return cellText(o.text);
    if ("richText" in o) return o.richText.map((t: any) => t.text).join("");
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
}
function cellNumber(v: ExcelJS.CellValue): number | null {
  const t = cellText(v).replace(/[$,\s]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

// exceljs 4 can't parse this workbook's table definitions, and only cell values are needed, so the
// tables are dropped from a copy before it's opened.
async function openWorkbook(file: string): Promise<ExcelJS.Workbook> {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/tables\//.test(name)) zip.remove(name);
    else if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(name)) {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, xml.replace(/<Relationship [^>]*relationships\/table"[^>]*\/>/g, ""));
    } else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, xml.replace(/<tableParts[^>]*\/>|<tableParts[^>]*>.*?<\/tableParts>/gs, ""));
    } else if (name === "[Content_Types].xml") {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, xml.replace(/<Override [^>]*PartName="\/xl\/tables\/[^"]*"[^>]*\/>/g, ""));
    }
  }
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await zip.generateAsync({ type: "nodebuffer" })) as any);
  return book;
}

interface Lead {
  row: number; lead: string; contactName: string; contactPhone: string; contactEmail: string; leadSource: string; leadOwner: string;
  systemType: string; value: number | null; chance: number | null; closeMonth: number | null;
}

async function readLeads(file: string): Promise<{ leads: Lead[]; sheetTotals: Record<string, number | null> }> {
  const book = await openWorkbook(file);
  const ws = book.getWorksheet("Lead Data");
  if (!ws) throw new Error(`No "Lead Data" sheet in ${file}`);
  let headerRow = 0;
  const col: Record<string, number> = {};
  ws.eachRow((row, n) => {
    if (headerRow) return;
    row.eachCell((c, i) => { if (norm(cellText(c.value)) === "lead name") headerRow = n; if (headerRow === n) col[norm(cellText(c.value))] = i; });
  });
  if (!headerRow) throw new Error("Couldn't find the Lead Data header row");
  const need = ["lead name", "contact name", "contact phone", "contact", "lead source", "lead owner", "system type", "potential opportunity", "chance of sale", "forecast close", "weighted forecast"];
  for (const h of need) if (!col[h]) throw new Error(`Lead Data has no "${h}" column`);
  const leads: Lead[] = [];
  const sheetTotals: Record<string, number | null> = {};
  for (let n = headerRow + 1; n <= ws.rowCount; n++) {
    const r = ws.getRow(n);
    const get = (h: string) => r.getCell(col[h]).value;
    const lead = clean(cellText(get("lead name")));
    if (norm(lead) === "total") {
      sheetTotals.totalProjected = cellNumber(get("potential opportunity"));
      sheetTotals.weighted = cellNumber(get("weighted forecast"));
      // The summary block sits under the totals row, values in the Weighted Forecast column.
      const block: Record<string, string> = { "conservative": "conservative", "conservative proffit": "conservativeProfit", "total project won": "totalWon", "est profit of project won": "wonProfit" };
      for (let k = n + 1; k <= n + 6 && k <= ws.rowCount; k++) {
        const label = norm(cellText(ws.getRow(k).getCell(col["chance of sale"]).value));
        if (block[label]) sheetTotals[block[label]] = cellNumber(ws.getRow(k).getCell(col["weighted forecast"]).value);
      }
      break;
    }
    if (!lead) continue;
    const month = MONTHS.findIndex((m) => norm(m) === norm(cellText(get("forecast close"))));
    leads.push({
      row: n, lead,
      contactName: clean(cellText(get("contact name"))), contactPhone: clean(cellText(get("contact phone"))), contactEmail: clean(cellText(get("contact"))),
      leadSource: clean(cellText(get("lead source"))), leadOwner: clean(cellText(get("lead owner"))), systemType: clean(cellText(get("system type"))),
      value: cellNumber(get("potential opportunity")), chance: cellNumber(get("chance of sale")), closeMonth: month >= 0 ? month + 1 : null,
    });
  }
  return { leads, sheetTotals };
}

function ownerFor(name: string): { name: string; initials: string; color: string } | null {
  if (!name) return null;
  const alias = OWNER_ALIASES[norm(name)];
  const first = norm(name).split(" ")[0];
  const member = TEAM_MEMBERS.find((m) => m.name === alias) ?? TEAM_MEMBERS.find((m) => norm(m.name) === first);
  if (member) return { name: member.name, initials: member.initials, color: member.color };
  // Not on the team: kept under the sheet's name so the forecast still shows who owns it.
  return { name, initials: name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(), color: "#8b949e" };
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: npm run import:forecast -- <path to the forecast .xlsx>");
  const fullPath = path.resolve(process.cwd(), file);
  if (!fs.existsSync(fullPath)) throw new Error(`File not found: ${fullPath}`);
  await initDB();
  const { leads, sheetTotals } = await readLeads(fullPath);

  const deals = (await pool.query(
    `SELECT * FROM projects WHERE COALESCE(pipeline_type, 'sales') = 'sales' AND deleted_at IS NULL AND NOT is_demo ORDER BY created_at, id`
  )).rows;
  const used = new Set<string>();
  const pick = (pred: (d: any) => boolean) => { const d = deals.find((x) => !used.has(x.id) && pred(x)); if (d) used.add(d.id); return d; };

  let matched = 0, created = 0, updated = 0;
  const importedIds: string[] = [];
  for (const l of leads) {
    const client = norm(l.lead), type = norm(l.systemType);
    const deal =
      pick((d) => norm(d.client) === client && norm(d.system_type) === type && d.system_type != null) ??
      pick((d) => norm(d.client) === client && d.system_type == null && (type !== "" && norm(d.name).includes(type))) ??
      pick((d) => norm(d.client) === client && d.system_type == null && norm(d.name) === client);
    const owner = ownerFor(l.leadOwner);
    const contact = l.contactName || l.contactPhone || l.contactEmail ? { name: l.contactName, title: "", email: l.contactEmail, phone: l.contactPhone } : null;
    if (deal) {
      matched++;
      importedIds.push(deal.id);
      const contacts = Array.isArray(deal.contacts) ? [...deal.contacts] : [];
      if (contact) contacts[0] = { ...(contacts[0] || {}), ...contact };
      const next = {
        system_type: l.systemType || null, value: l.value, chance_of_sale: l.chance, forecast_close_month: l.closeMonth, forecast_close_year: l.closeMonth ? CLOSE_YEAR : null,
        lead_source: l.leadSource || null, assignee_name: owner?.name ?? deal.assignee_name, assignee_initials: owner?.initials ?? deal.assignee_initials, assignee_color: owner?.color ?? deal.assignee_color,
        contacts: JSON.stringify(contacts),
      };
      const same = (a: any, b: any) => (a == null && b == null) || (a != null && b != null && String(a) === String(b)) || (typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) && a != null && b != null : false);
      const changed = Object.entries(next).filter(([k, v]) => k === "contacts" ? JSON.stringify(deal.contacts ?? []) !== v : !same(deal[k], v));
      if (changed.length) {
        updated++;
        const keys = changed.map(([k]) => k);
        await pool.query(
          `UPDATE projects SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`,
          [deal.id, ...changed.map(([, v]) => v)]
        );
        await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Forecast imported', $2, 'Forecast import')`, [deal.id, `Updated from the sales forecast workbook (row ${l.row}): ${keys.join(", ")}`]);
      }
    } else {
      created++;
      const stage = l.chance !== null && Math.abs(l.chance - 1) < 1e-9 ? "win" : "proposal";
      const result = await pool.query(
        `INSERT INTO projects (name, client, value, stage, risk, assignee_name, assignee_initials, assignee_color, pipeline_type, stage_history, contacts, collaborators, lead_source, system_type, chance_of_sale, forecast_close_month, forecast_close_year)
         VALUES ($1, $2, $3, $4, 'low', $5, $6, $7, 'sales', $8, $9, '[]', $10, $11, $12, $13, $14) RETURNING id`,
        [l.systemType ? `${l.lead} – ${l.systemType}` : l.lead, l.lead, l.value, stage, owner?.name ?? "", owner?.initials ?? "", owner?.color ?? "#3b82f6",
          JSON.stringify([{ stage, date: new Date().toISOString() }]), JSON.stringify(contact ? [contact] : []), l.leadSource || null, l.systemType || null, l.chance, l.closeMonth, l.closeMonth ? CLOSE_YEAR : null]
      );
      const id = result.rows[0].id;
      importedIds.push(id);
      deals.push({ id, client: l.lead, system_type: l.systemType || null, name: l.lead });
      used.add(id);
      await linkProjectClient(id);
      await linkProjectSite(id);
      await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES ($1, 'Deal created', $2, 'Forecast import')`, [id, `Created from the sales forecast workbook (row ${l.row})`]);
    }
  }

  // The imported deals' totals against the sheet's own.
  const rows = (await pool.query(`SELECT value, chance_of_sale FROM projects WHERE id = ANY($1::uuid[])`, [importedIds])).rows
    .map((r) => ({ value: r.value == null ? null : Number(r.value), chance: r.chance_of_sale == null ? null : Number(r.chance_of_sale) }));
  const s = forecastSummary(rows);
  const fmt = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));
  console.log(`\nForecast import from ${path.basename(fullPath)}: ${leads.length} leads`);
  console.log(`  Matched existing deals   ${matched}  (${updated} changed, ${matched - updated} already up to date)`);
  console.log(`  Created new deals        ${created}`);
  console.log(`\n  ${"".padEnd(26)}${"Sheet".padStart(14)}${"Imported".padStart(14)}`);
  for (const [label, key] of [["Total Projected Forecast", "totalProjected"], ["Weighted Forecast", "weighted"], ["Conservative", "conservative"], ["Conservative Proffit", "conservativeProfit"], ["Total Project Won", "totalWon"], ["Est Profit of Project Won", "wonProfit"]] as const) {
    console.log(`  ${label.padEnd(26)}${fmt(sheetTotals[key]).padStart(14)}${fmt((s as any)[key]).padStart(14)}`);
  }
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
