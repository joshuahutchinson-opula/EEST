import { contentDisposition } from "../lib/contentDisposition";
import { Router, Request, Response } from "express";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName } from "../lib/roles";
import { isSharePointConfigured, projectFolderUrl } from "../lib/storage";
import { TEAM_MEMBERS } from "../lib/teamMembers";
import { buildCloseoutReport } from "../lib/closeoutReport";
import { linkProjectClient, linkProjectSite } from "../lib/clients";
import { patchSets } from "../lib/patch";
import { logProjectAudit } from "../lib/audit";
import { notifyAdmins, notifyTeamMembers } from "../lib/notify";
import { isTeamName } from "../lib/team";
import { applyAction, defaultLocationId } from "../lib/inventory";
import { demoClause } from "../lib/demo";
import { checkHandoverPacks } from "../lib/handoverPack";
import { camsPublicUrl } from "../lib/camsPublicUrl";
import { slaCardDetails } from "../lib/slaItems";

const router = Router();

function mapRow(row: any) {
  return {
    id: row.id,
    name: row.name,
    client: row.client,
    clientId: row.client_id || undefined,
    siteId: row.site_id || undefined,
    // No value is null, never 0 (F32).
    value: row.value == null ? null : Number(row.value),
    stage: row.stage,
    risk: row.risk,
    assignee: {
      name: row.assignee_name || "",
      initials: row.assignee_initials || "",
      color: row.assignee_color || "#3b82f6",
    },
    dueDate: row.due_date ? new Date(row.due_date).toISOString().slice(0, 10) : "",
    cameras: row.cameras,
    devices: row.devices,
    location: row.location || "",
    contacts: row.contacts || [],
    summary: row.summary || undefined,
    notes: row.notes || undefined,
    collaborators: row.collaborators || [],
    leadSource: row.lead_source || undefined,
    // Sales forecast fields (F30), admin only.
    systemType: row.system_type || undefined,
    chanceOfSale: row.chance_of_sale == null ? null : Number(row.chance_of_sale),
    forecastCloseMonth: row.forecast_close_month ?? null,
    forecastCloseYear: row.forecast_close_year ?? null,
    stageHistory: row.stage_history || [],
    pipelineType: row.pipeline_type || "sales",
    projectStage: row.project_stage || null,
    supportType: row.support_type || undefined,
    isDemo: row.is_demo === true || undefined,
    // When installation starts (FEAT-006: the client is asked to confirm site access 7 days before),
    // and the client's answer from CAMS.
    installStart: row.install_start ? new Date(row.install_start).toISOString().slice(0, 10) : null,
    clientAccess: row.client_access_answer || null,
    // USD total of approved change orders (contract value = newest quote total + this).
    approvedChangeOrderTotal: row.approved_co_total != null ? Number(row.approved_co_total) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const APPROVED_CO_TOTAL = `(SELECT COALESCE(SUM(co.cost_impact), 0) FROM change_orders co WHERE co.project_id = p.id AND co.status = 'approved') AS approved_co_total`;

// A picked client record (clientId) sets the project's client name to that record's name; the
// project is then linked to it by name (linkProjectClient). Unknown ids are ignored.
async function clientNameFor(clientId: unknown): Promise<string | null> {
  if (typeof clientId !== "string" || !clientId) return null;
  return (await pool.query(`SELECT name FROM clients WHERE id::text = $1`, [clientId])).rows[0]?.name ?? null;
}

// Tech must not see the Sales pipeline (leads/deals) at all, or any project's dollar value
// or points-of-contact — regardless of what the frontend chooses to render.
function redactForTech(project: ReturnType<typeof mapRow>) {
  return { ...project, value: null, contacts: [], approvedChangeOrderTotal: undefined, leadSource: undefined, systemType: undefined, chanceOfSale: null, forecastCloseMonth: null, forecastCloseYear: null };
}

// Prevents a Tech-role write from smuggling contacts or a dollar value into the database
// even though the UI never exposes those fields to them.
function stripTechWriteFields<T extends { contacts?: any; value?: any }>(body: T, tech: boolean): T {
  if (!tech) return body;
  const { contacts, value, leadSource, systemType, chanceOfSale, forecastCloseMonth, forecastCloseYear, ...rest } = body as any;
  return rest as T;
}

// Forecast fields (F30): chance of sale 0–1, close month 1–12, close year. Returns an error message
// for a bad value, or null.
export function forecastFieldError(body: Record<string, any>): string | null {
  const num = (v: any) => (v === null || v === "" ? null : Number(v));
  if (body.chanceOfSale !== undefined) { const c = num(body.chanceOfSale); if (c !== null && !(c >= 0 && c <= 1)) return "Chance of sale must be between 0% and 100%"; }
  if (body.forecastCloseMonth !== undefined) { const m = num(body.forecastCloseMonth); if (m !== null && !(Number.isInteger(m) && m >= 1 && m <= 12)) return "Forecast close must be a month (1–12)"; }
  if (body.forecastCloseYear !== undefined) { const y = num(body.forecastCloseYear); if (y !== null && !(Number.isInteger(y) && y >= 2000 && y <= 2100)) return "Forecast close year is not valid"; }
  if (body.value !== undefined && body.value !== null && body.value !== "" && !Number.isFinite(Number(body.value))) return "Value must be a number";
  return null;
}

// GET /api/projects
router.get("/", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const result = await pool.query(
      `SELECT p.*, ${APPROVED_CO_TOTAL} FROM projects p WHERE p.deleted_at IS NULL${demoClause(req, "p.is_demo")} ORDER BY p.created_at DESC`
    );
    let projects = result.rows.map(mapRow);
    if (tech) projects = projects.filter((p) => p.pipelineType === "project").map(redactForTech);
    // Client SLA cards: the client's code, SLA dates and visits, next visit and open visits (no money).
    const sla = await slaCardDetails(projects.filter((p) => p.projectStage === "sla").map((p) => p.id));
    res.json(projects.map((p) => (sla.has(p.id) ? { ...p, sla: sla.get(p.id) } : p)));
  } catch (err) {
    console.error("GET /projects error:", err);
    res.status(500).json({ error: "Failed to fetch projects" });
  }
});

// GET /api/projects/:id
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await pool.query(`SELECT p.*, ${APPROVED_CO_TOTAL} FROM projects p WHERE p.id = $1 AND p.deleted_at IS NULL`, [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Project not found" });
    }
    let project = mapRow(result.rows[0]);
    if (isTech(req)) {
      if (project.pipelineType !== "project") return res.status(403).json({ error: "Forbidden for this role" });
      project = redactForTech(project);
      return res.json(project);
    }
    // INT-27 (admins): whether the project's client and site are in CAMS, for Open in CAMS links.
    const links = (await pool.query(
      `SELECT c.cams_client_id IS NOT NULL AS client, s.cams_zone_id IS NOT NULL AS site FROM projects p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN client_sites s ON s.id = p.site_id WHERE p.id = $1`, [id])).rows[0];
    res.json({ ...project, cams: { url: camsPublicUrl(), client: !!links?.client, site: !!(links?.client && links?.site) } });
  } catch (err) {
    console.error("GET /projects/:id error:", err);
    res.status(500).json({ error: "Failed to fetch project" });
  }
});

// POST /api/projects
router.post("/", async (req: Request, res: Response) => {
  try {
    const tech = isTech(req);
    const { name, value, stage, risk, assignee, dueDate, cameras, devices, location, contacts, summary, notes, collaborators, leadSource, stageHistory, projectStage, supportType } = stripTechWriteFields(req.body, tech);
    // Client SLA items are made from the client's SLA only.
    if (projectStage === "sla") return res.status(400).json({ error: "Client SLA items are made when a client's SLA starts" });
    const client = (await clientNameFor(req.body.clientId)) ?? req.body.client;
    // Tech can't see the Sales pipeline, so anything they create belongs to Projects.
    const pipelineType = tech ? "project" : req.body.pipelineType;
    // No owner given: the creator, under their team name.
    const owner = assignee?.name ? assignee : (() => {
      const me = sessionUserName(req);
      const style = TEAM_MEMBERS.find((m) => m.name === me);
      return { name: me, initials: style?.initials ?? "", color: style?.color ?? "#3b82f6" };
    })();
    const result = await pool.query(
      `INSERT INTO projects (name, client, value, stage, risk, assignee_name, assignee_initials, assignee_color, due_date, cameras, devices, location, contacts, summary, notes, collaborators, lead_source, stage_history, pipeline_type, project_stage, support_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [
        name, client, value === undefined || value === null || value === "" ? null : Number(value), stage || "assessment-scheduled", risk || "low",
        owner.name, owner.initials || "", owner.color || "#3b82f6",
        dueDate || null, cameras || 0, devices || 0, location || "",
        JSON.stringify(contacts || []),
        summary || null, notes || null, JSON.stringify(collaborators || []),
        leadSource || null, JSON.stringify(stageHistory || []),
        pipelineType || "sales", projectStage || null, supportType || null,
      ]
    );
    await linkProjectClient(result.rows[0].id);
    await linkProjectSite(result.rows[0].id, req.body.siteId);
    // Forecast fields (F30), admin only.
    if (!tech && !forecastFieldError(req.body)) {
      const v = (x: any) => (x === undefined || x === "" ? null : x);
      await pool.query(
        `UPDATE projects SET system_type = $2, chance_of_sale = $3, forecast_close_month = $4, forecast_close_year = $5 WHERE id = $1`,
        [result.rows[0].id, v(req.body.systemType), v(req.body.chanceOfSale), v(req.body.forecastCloseMonth), v(req.body.forecastCloseYear)]
      );
    }
    // EEST-023: a sales deal created at Win is at 100% (any chance given is kept for if it leaves Win).
    await pool.query(
      `UPDATE projects SET chance_before_win = chance_of_sale, chance_saved_at_win = TRUE, chance_of_sale = 1
       WHERE id = $1 AND stage = 'win' AND COALESCE(pipeline_type, 'sales') = 'sales' AND NOT chance_saved_at_win`,
      [result.rows[0].id]
    );
    const teamNames = (result.rows[0].collaborators || []).map((c: any) => c?.name);
    void notifyTeamMembers(teamNames, { type: "team-added", title: "Added to a project team", details: `${sessionUserName(req)} added you to ${result.rows[0].name}.`, projectId: result.rows[0].id }, { exceptEmail: (req as any).user?.email });
    let project = mapRow((await pool.query("SELECT * FROM projects WHERE id = $1", [result.rows[0].id])).rows[0]);
    if (isTech(req)) project = redactForTech(project);
    res.status(201).json(project);
  } catch (err) {
    console.error("POST /projects error:", err);
    res.status(500).json({ error: "Failed to create project" });
  }
});

// PATCH /api/projects/:id
router.patch("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tech = isTech(req);
    if (tech) {
      // Check before writing — a Tech user must not be able to modify a Sales project at all.
      const current = await pool.query("SELECT pipeline_type FROM projects WHERE id = $1 AND deleted_at IS NULL", [id]);
      if (current.rows.length === 0) return res.status(404).json({ error: "Project not found" });
      if (current.rows[0].pipeline_type !== "project") return res.status(403).json({ error: "Forbidden for this role" });
    }
    const body: Record<string, any> = { ...stripTechWriteFields(req.body, tech) };
    const fieldError = forecastFieldError(body);
    if (fieldError) return res.status(400).json({ error: fieldError });
    // Tech can't move a project into the Sales pipeline, or change its owner (they can edit the team).
    if (tech) { delete body.pipelineType; delete body.assignee; }
    const pickedName = await clientNameFor(body.clientId);
    if (pickedName) body.client = pickedName;
    const { client, assignee } = body;
    const before = (await pool.query("SELECT assignee_name, collaborators, contacts, stage, project_stage, chance_of_sale, chance_before_win, chance_saved_at_win FROM projects WHERE id = $1 AND deleted_at IS NULL", [id])).rows[0];
    // The Client SLA column can't be moved into or out of: its items follow the client's SLA.
    if (before && body.projectStage !== undefined && body.projectStage !== before.project_stage && (body.projectStage === "sla" || before.project_stage === "sla"))
      return res.status(400).json({ error: "Client SLA items move with the client's SLA, not by hand" });
    // Owners and collaborators are team members, recorded by team name. Someone already on the team
    // under an older name may stay.
    const onProject = (name: unknown) => (Array.isArray(before?.collaborators) ? before.collaborators : []).some((c: any) => c?.name === name);
    if (assignee != null && (typeof assignee !== "object" || !isTeamName(assignee.name))) return res.status(400).json({ error: "The owner must be a team member" });
    if (body.collaborators != null) {
      if (!Array.isArray(body.collaborators) || body.collaborators.some((c: any) => !c || !(isTeamName(c.name) || onProject(c.name)))) return res.status(400).json({ error: "Team members must be on the team list" });
      body.collaborators = body.collaborators.map((c: any) => {
        const style = TEAM_MEMBERS.find((m) => m.name === c.name);
        return { name: c.name, initials: style?.initials ?? c.initials ?? "", color: style?.color ?? c.color ?? "#3b82f6", role: typeof c.role === "string" && c.role.trim() ? c.role.trim().slice(0, 80) : "Team Member" };
      });
    }
    if (body.contacts != null && !Array.isArray(body.contacts)) return res.status(400).json({ error: "contacts must be a list" });
    const json = (v: unknown) => JSON.stringify(v);
    // Present fields are set ("" or null clears the clearable ones); absent fields are left alone.
    const { sets, values } = patchSets({
      ...body,
      ...(assignee && typeof assignee === "object" ? { assigneeName: assignee.name, assigneeInitials: assignee.initials, assigneeColor: assignee.color } : {}),
    }, [
      { key: "name", column: "name" }, { key: "client", column: "client" }, { key: "value", column: "value", clearable: true },
      { key: "stage", column: "stage" }, { key: "risk", column: "risk" },
      { key: "assigneeName", column: "assignee_name" }, { key: "assigneeInitials", column: "assignee_initials" }, { key: "assigneeColor", column: "assignee_color" },
      { key: "dueDate", column: "due_date", clearable: true },
      { key: "installStart", column: "install_start", clearable: true },
      { key: "cameras", column: "cameras" }, { key: "devices", column: "devices" },
      { key: "location", column: "location", clearable: true },
      { key: "contacts", column: "contacts", toParam: json },
      { key: "summary", column: "summary", clearable: true }, { key: "notes", column: "notes", clearable: true },
      { key: "collaborators", column: "collaborators", toParam: json },
      { key: "leadSource", column: "lead_source" }, { key: "stageHistory", column: "stage_history", toParam: json },
      { key: "pipelineType", column: "pipeline_type" }, { key: "projectStage", column: "project_stage" },
      { key: "supportType", column: "support_type", clearable: true },
      { key: "systemType", column: "system_type", clearable: true },
      { key: "chanceOfSale", column: "chance_of_sale", clearable: true },
      { key: "forecastCloseMonth", column: "forecast_close_month", clearable: true },
      { key: "forecastCloseYear", column: "forecast_close_year", clearable: true },
    ], 2);
    const result = await pool.query(
      `UPDATE projects SET ${[...sets, "updated_at = NOW()"].join(", ")} WHERE id=$1 AND deleted_at IS NULL RETURNING *`,
      [id, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Project not found" });
    let row = result.rows[0];
    // EEST-023: moving a sales deal to Win (board, deal window or anywhere else) sets its chance of
    // sale to 100% and keeps the chance it had; moving it back out of Win puts that chance back.
    if (before && (row.pipeline_type || "sales") === "sales") {
      const winSet = (sql: string, params: unknown[] = []) => pool.query(`UPDATE projects SET ${sql} WHERE id = $1 RETURNING *`, [id, ...params]);
      if (row.stage === "win" && before.stage !== "win") {
        row = (await winSet(`chance_before_win = $2, chance_saved_at_win = TRUE, chance_of_sale = 1`, [before.chance_of_sale])).rows[0];
      } else if (row.stage === "win" && (row.chance_of_sale == null || Number(row.chance_of_sale) !== 1)) {
        row = (await winSet(`chance_of_sale = 1`)).rows[0];
      } else if (row.stage !== "win" && before.stage === "win") {
        const restore = before.chance_saved_at_win && body.chanceOfSale === undefined;
        row = (await winSet(`${restore ? "chance_of_sale = chance_before_win, " : ""}chance_before_win = NULL, chance_saved_at_win = FALSE`)).rows[0];
      }
    }
    // Owner, team and contact changes go on the project's audit trail.
    const team = (list: any) => (Array.isArray(list) ? list : []).map((c: any) => `${c.name} (${c.role || "Team Member"})`).join(", ") || "nobody";
    const people = (list: any) => (Array.isArray(list) ? list : []).map((c: any) => c.name).filter(Boolean).join(", ") || "none";
    if (assignee && before && assignee.name !== before.assignee_name) await logProjectAudit(req, id, "Owner changed", `Owner changed from ${before.assignee_name || "nobody"} to ${assignee.name}`);
    if (body.collaborators != null && before && JSON.stringify(team(before.collaborators)) !== JSON.stringify(team(row.collaborators))) await logProjectAudit(req, id, "Team updated", `Team changed from ${team(before.collaborators)} to ${team(row.collaborators)}`);
    if (body.contacts != null && before && JSON.stringify(before.contacts ?? []) !== JSON.stringify(row.contacts ?? [])) await logProjectAudit(req, id, "Contacts updated", `Contacts are now: ${people(row.contacts)}`);
    // Tell people newly added to the team, and the admins when a deal is won.
    if (body.collaborators != null && before) {
      const had = new Set((Array.isArray(before.collaborators) ? before.collaborators : []).map((c: any) => c?.name));
      const added = (row.collaborators || []).filter((c: any) => !had.has(c.name)).map((c: any) => c.name);
      void notifyTeamMembers(added, { type: "team-added", title: "Added to a project team", details: `${sessionUserName(req)} added you to ${row.name}.`, projectId: id }, { exceptEmail: (req as any).user?.email });
    }
    if (before && row.stage === "win" && before.stage !== "win" && row.pipeline_type !== "project") {
      void notifyAdmins({ type: "sales-win", title: "Deal won", details: `${row.name} for ${row.client || "a client"} was moved to Win. Ready to move to the Projects pipeline.`, projectId: id });
    }
    if (client !== undefined) await linkProjectClient(id);
    if (client !== undefined || body.location !== undefined || body.siteId !== undefined) {
      await linkProjectSite(id, body.siteId);
      row = (await pool.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];
    }
    // INT-14: a project just moved to Complete gets its handover pack soon (the regular check).
    if (body.projectStage === "complete") setTimeout(() => { void checkHandoverPacks(); }, 3000);
    let project = mapRow(row);
    if (tech) project = redactForTech(project);
    res.json(project);
  } catch (err) {
    console.error("PATCH /projects/:id error:", err);
    res.status(500).json({ error: "Failed to update project" });
  }
});

// DELETE /api/projects/:id
router.delete("/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const by = { name: sessionUserName(req), email: (req as any).user?.email || null };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const deleted = await client.query("SELECT id FROM projects WHERE id::text=$1 AND deleted_at IS NULL FOR UPDATE", [id]);
      // Inventory units tied to the project are released, each logged as a transaction: reserved
      // ones go back to storage, installed ones are marked to be returned.
      let released = 0;
      let toReturn = 0;
      if (deleted.rows.length) {
        const units = await client.query(`SELECT id, status FROM inventory_items WHERE kind = 'unit' AND project_id = $1 AND status IN ('reserved', 'installed')`, [deleted.rows[0].id]);
        for (const u of units.rows) {
          if (u.status === "reserved") {
            await applyAction(client, u.id, { action: "check_in", location: { type: "storage" }, projectId: deleted.rows[0].id, purpose: "Project deleted", notes: "Reservation released because the project was deleted" }, by);
            released += 1;
          } else {
            await applyAction(client, u.id, { action: "remove_from_site", toBeReturned: true, purpose: "Project deleted", notes: "Marked to be returned because the project was deleted" }, by);
            toReturn += 1;
          }
        }
        await client.query("UPDATE projects SET deleted_at=NOW() WHERE id=$1", [deleted.rows[0].id]);
      }
      await client.query("COMMIT");
      res.json({ success: true, unitsReleased: released, unitsToBeReturned: toReturn });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("DELETE /projects/:id error:", err);
    res.status(500).json({ error: "Failed to delete project" });
  }
});

// GET /api/projects/sharepoint/status — whether files go to SharePoint (shows "Open in SharePoint").
router.get("/sharepoint/status", (_req: Request, res: Response) => res.json({ configured: isSharePointConfigured() }));

// GET /api/projects/:id/sharepoint — the project's SharePoint folder (F28), created on first use.
// { url: null } when SharePoint isn't configured. Staff only (external accounts never reach /api/projects).
router.get("/:id/sharepoint", requireProjectAccess((req) => req.params.id), async (req: Request, res: Response) => {
  if (!isSharePointConfigured()) return res.json({ url: null });
  try {
    res.json({ url: await projectFolderUrl(req.params.id) });
  } catch (err) {
    console.error("GET /projects/:id/sharepoint error:", err instanceof Error ? err.message : err);
    res.status(502).json({ error: "Couldn't reach SharePoint" });
  }
});

// GET /api/projects/:id/closeout-report — internal close-out report (Word). Admin only: it shows
// cost and margin.
router.get("/:id/closeout-report", requireAdmin, async (req: Request, res: Response) => {
  try {
    const report = await buildCloseoutReport(req.params.id);
    if (!report) return res.status(404).json({ error: "Project not found" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", contentDisposition(report.filename));
    res.send(report.buffer);
  } catch (err) {
    console.error("GET /projects/:id/closeout-report error:", err);
    res.status(500).json({ error: "Failed to generate close-out report" });
  }
});

export default router;
