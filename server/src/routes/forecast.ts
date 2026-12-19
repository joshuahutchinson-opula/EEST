import { Router, Request, Response } from "express";
import pool from "../db";
import { requireAdmin, sessionUserName } from "../lib/roles";
import { demoClause } from "../lib/demo";
import { buildForecastXlsx, FORECAST_DEAL_SQL, LEAD_HEADER_HINTS, loadForecast, mapForecastRow } from "../lib/forecast";
import { linkProjectClient, linkProjectSite } from "../lib/clients";
import { logProjectAudit } from "../lib/audit";
import { isTeamName } from "../lib/team";
import { TEAM_MEMBERS } from "../lib/teamMembers";
import { MONTHS } from "../lib/forecastMath";
import { contentDisposition } from "../lib/contentDisposition";
import { buildFileName } from "../lib/fileNames";

// The Forecast sub-tab of the Pipeline (F30): the "Lead Data" sheet, one row per sales deal, edited
// in place. Admin only — technicians, contractors and clients never reach these routes.
const router = Router();
router.use(requireAdmin);

const currentYear = () => Number(new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" }).slice(0, 4));
const yearParam = (v: unknown) => {
  const y = Number(v);
  return Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : currentYear();
};

// GET /api/forecast?year=2026
router.get("/", async (req: Request, res: Response) => {
  try {
    const year = yearParam(req.query.year);
    const rows = await loadForecast(year, demoClause(req, "p.is_demo"));
    const years = (await pool.query(
      `SELECT DISTINCT forecast_close_year AS y FROM projects p WHERE ${FORECAST_DEAL_SQL} AND forecast_close_year IS NOT NULL ORDER BY 1`
    )).rows.map((r) => Number(r.y));
    res.json({ year, years: [...new Set([...years, currentYear(), year])].sort(), rows, hints: LEAD_HEADER_HINTS });
  } catch (err) {
    console.error("GET /forecast error:", err);
    res.status(500).json({ error: "Failed to load the forecast" });
  }
});

// GET /api/forecast/export?year=2026 — the workbook rebuilt: Lead Data, Forecasted Sales and the
// Monthly Weighted Forecast chart, with real formulas.
router.get("/export", async (req: Request, res: Response) => {
  try {
    const year = yearParam(req.query.year);
    const rows = await loadForecast(year, demoClause(req, "p.is_demo"));
    const buffer = await buildForecastXlsx(rows, year);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", contentDisposition(buildFileName({ what: `Sales forecast ${year}`, ext: "xlsx" })));
    res.send(buffer);
  } catch (err) {
    console.error("GET /forecast/export error:", err);
    res.status(500).json({ error: "Failed to build the forecast workbook" });
  }
});

async function loadRow(id: string) {
  const r = (await pool.query(`SELECT p.* FROM projects p WHERE p.id::text = $1 AND ${FORECAST_DEAL_SQL}`, [id])).rows[0];
  return r ? mapForecastRow(r) : null;
}

const text = (v: unknown, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));

// POST /api/forecast { leadName, year } — "+ Add lead": a new sales deal at Lead.
router.post("/", async (req: Request, res: Response) => {
  try {
    const leadName = text(req.body?.leadName);
    if (!leadName) return res.status(400).json({ error: "Enter a lead name" });
    const me = sessionUserName(req);
    const style = TEAM_MEMBERS.find((m) => m.name === me);
    const created = await pool.query(
      `INSERT INTO projects (name, client, stage, risk, assignee_name, assignee_initials, assignee_color, pipeline_type, stage_history, contacts, collaborators)
       VALUES ($1, $1, 'lead', 'low', $2, $3, $4, 'sales', $5, '[]', '[]') RETURNING id`,
      [leadName, me, style?.initials ?? "", style?.color ?? "#3b82f6", JSON.stringify([{ stage: "lead", date: new Date().toISOString() }])]
    );
    const id = created.rows[0].id;
    await linkProjectClient(id);
    await linkProjectSite(id);
    await logProjectAudit(req, id, "Deal created", `${me} added ${leadName} to the sales forecast`);
    res.status(201).json(await loadRow(id));
  } catch (err) {
    console.error("POST /forecast error:", err);
    res.status(500).json({ error: "Failed to add the lead" });
  }
});

// PATCH /api/forecast/:id { field, value } — one cell edited in place. Fields map onto the deal:
// Lead Name = client, Contact Name/Phone/Contact = the deal's primary (first) contact, Lead Source,
// Lead Owner = assignee (a team member), System Type, Potential Opportunity = value (USD), Chance of
// Sale (0–1), Forecast Close (month 1–12; the year is the one being viewed).
router.patch("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { field } = req.body ?? {};
    const raw = req.body?.value;
    const row = (await pool.query(`SELECT p.* FROM projects p WHERE p.id::text = $1 AND ${FORECAST_DEAL_SQL}`, [id])).rows[0];
    if (!row) return res.status(404).json({ error: "Deal not found" });
    const set = async (sql: string, params: unknown[]) => pool.query(`UPDATE projects SET ${sql}, updated_at = NOW() WHERE id = $1`, [id, ...params]);
    let label = "";
    let shown = "";
    switch (field) {
      case "leadName": {
        const v = text(raw);
        if (!v) return res.status(400).json({ error: "Lead name can't be empty" });
        await set(`client = $2`, [v]);
        await linkProjectClient(id);
        await linkProjectSite(id);
        label = "Lead name"; shown = v;
        break;
      }
      case "contactName": case "contactPhone": case "contactEmail": {
        const key = field === "contactName" ? "name" : field === "contactPhone" ? "phone" : "email";
        const contacts = Array.isArray(row.contacts) ? [...row.contacts] : [];
        const primary = { name: "", title: "", email: "", phone: "", ...(contacts[0] || {}) };
        primary[key] = text(raw);
        if (contacts.length) contacts[0] = primary; else contacts.push(primary);
        await set(`contacts = $2`, [JSON.stringify(contacts)]);
        label = "Primary contact"; shown = text(raw) || "cleared";
        break;
      }
      case "leadSource": {
        await set(`lead_source = $2`, [text(raw) || null]);
        label = "Lead source"; shown = text(raw) || "cleared";
        break;
      }
      case "leadOwner": {
        const v = text(raw);
        if (!isTeamName(v)) return res.status(400).json({ error: "The lead owner must be a team member" });
        const style = TEAM_MEMBERS.find((m) => m.name === v);
        await set(`assignee_name = $2, assignee_initials = $3, assignee_color = $4`, [v, style?.initials ?? "", style?.color ?? "#3b82f6"]);
        label = "Owner"; shown = v;
        break;
      }
      case "systemType": {
        await set(`system_type = $2`, [text(raw) || null]);
        label = "System type"; shown = text(raw) || "cleared";
        break;
      }
      case "value": {
        const v = raw === null || raw === "" ? null : Number(raw);
        if (v !== null && (!Number.isFinite(v) || v < 0)) return res.status(400).json({ error: "Potential opportunity must be a number" });
        await set(`value = $2`, [v]);
        label = "Value"; shown = v === null ? "cleared" : `$${v.toLocaleString("en-US")}`;
        break;
      }
      case "chance": {
        if (row.stage === "win") return res.status(400).json({ error: "Won deal: its chance of sale is 100% while it's at Win" });
        const v = raw === null || raw === "" ? null : Number(raw);
        if (v !== null && !(v >= 0 && v <= 1)) return res.status(400).json({ error: "Chance of sale must be between 0% and 100%" });
        await set(`chance_of_sale = $2`, [v]);
        label = "Chance of sale"; shown = v === null ? "cleared" : `${Math.round(v * 100)}%`;
        break;
      }
      case "closeMonth": {
        const v = raw === null || raw === "" ? null : Number(raw);
        if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 12)) return res.status(400).json({ error: "Forecast close must be a month" });
        const year = v === null ? null : yearParam(req.body?.year ?? row.forecast_close_year);
        await set(`forecast_close_month = $2, forecast_close_year = $3`, [v, year]);
        label = "Forecast close"; shown = v === null ? "cleared" : `${MONTHS[v - 1]} ${year}`;
        break;
      }
      default:
        return res.status(400).json({ error: "Unknown forecast field" });
    }
    await logProjectAudit(req, id, "Forecast updated", `${label}: ${shown}`);
    res.json(await loadRow(id));
  } catch (err) {
    console.error("PATCH /forecast/:id error:", err);
    res.status(500).json({ error: "Failed to save" });
  }
});

export default router;
