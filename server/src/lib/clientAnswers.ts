import pool from "../db";
import { NOT_SUPPORT } from "./clientProjects";
import { emailForTeamMember } from "./team";
import { notifyAdmins, notifyTeamMembers } from "./notify";
import { emailAlert } from "./alerts";
import { projectLink, taskLink } from "./links";

// The client's answers from CAMS "Needs your attention" (CAMS FEAT-006): a booked maintenance
// visit confirmed or moved, and site access for an installation starting soon. Each is stored on
// the task or project, audited as "<name> (via CAMS)" and passed on to the people who need it.

export interface CamsUser { name: string; email: string }
export class AnswerError extends Error { constructor(public status: number, msg: string) { super(msg); } }

const isoDay = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
// Today in Jamaica, YYYY-MM-DD.
export const jamaicaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dateText = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");

export const INSTALL_NOTICE_DAYS = 7;

// When a project's installation starts: its Installation starts date, else its earliest open task
// with "install" in the title that has a due date.
export const INSTALL_START_SQL = `COALESCE(p.install_start, (SELECT MIN(t.due_date)::date FROM tasks t WHERE t.project_id = p.id AND t.status <> 'complete'
  AND t.title ~* 'install' AND t.maintenance_key IS NULL AND t.cams_request_id IS NULL))`;

// The client's projects whose installation starts within the next 7 days (today included).
export async function upcomingInstalls(clientId: string) {
  const today = jamaicaToday();
  const rows = (await pool.query(
    `SELECT p.id, p.name, COALESCE(s.name, p.location, '') AS site, s.cams_zone_id, p.client_access_answer, ${INSTALL_START_SQL} AS start
     FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
     WHERE p.client_id = $1 AND p.deleted_at IS NULL AND p.pipeline_type = 'project' AND NOT COALESCE(p.is_demo, FALSE) AND ${NOT_SUPPORT}
       AND COALESCE(p.project_stage, 'planning') NOT IN ('complete', 'support') AND NOT COALESCE(p.is_sla_item, FALSE)`, [clientId])).rows;
  const last = addDays(today, INSTALL_NOTICE_DAYS);
  return rows
    .map((r) => ({ ...r, start: isoDay(r.start) }))
    .filter((r) => r.start && r.start >= today && r.start <= last)
    .map((r) => ({
      projectId: r.id, projectName: r.name, site: r.site, camsZoneId: r.cams_zone_id ?? null, startDate: r.start as string,
      answer: r.client_access_answer && r.client_access_answer.forDate === r.start ? { status: r.client_access_answer.status, at: r.client_access_answer.at } : null,
    }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

// { answer: "confirm" | "suggest", date (suggest), note } on a booked maintenance visit.
export async function recordVisitAnswer(clientId: string, taskId: string, body: any, user: CamsUser) {
  const t = (await pool.query(
    `SELECT t.id, t.title, t.due_date, t.assignee, t.project_id FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE t.id::text = $1 AND p.client_id = $2 AND p.deleted_at IS NULL AND t.maintenance_key IS NOT NULL AND t.status <> 'complete'`, [taskId, clientId])).rows[0];
  if (!t) throw new AnswerError(404, "Maintenance visit not found");
  const answer = body?.answer;
  if (answer !== "confirm" && answer !== "suggest") throw new AnswerError(400, "answer must be confirm or suggest");
  const date = answer === "suggest" ? clip(body?.date, 10) : "";
  if (answer === "suggest" && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))) throw new AnswerError(400, "Pick the date you'd like instead");
  const note = clip(body?.note, 1000);
  const site = String(t.title || "").replace(/^Maintenance visit:\s*/i, "");
  const forDate = isoDay(t.due_date);
  const stored = { status: answer === "confirm" ? "confirmed" : "suggested", date: date || null, note: note || null, forDate, by: user.name, email: user.email, at: new Date().toISOString() };
  await pool.query(`UPDATE tasks SET client_visit_answer = $2, updated_at = NOW() WHERE id = $1`, [t.id, JSON.stringify(stored)]);
  const what = answer === "confirm"
    ? `confirmed the maintenance visit at ${site}${forDate ? ` on ${dateText(forDate)}` : ""}`
    : `asked to move the maintenance visit at ${site} to ${dateText(date)}`;
  const details = `${user.name} ${what}${note ? `. Note: ${note}` : ""}.`;
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Maintenance visit', $2, $3, $4)`,
    [t.project_id, details, `${user.name} (via CAMS)`, user.email]);
  const n = { type: "client-visit-answer", title: answer === "confirm" ? "Client confirmed a maintenance visit" : "Client asked to move a maintenance visit", details, projectId: t.project_id, link: taskLink(t.project_id, t.id) };
  await notifyTeamMembers([t.assignee], n);
  await notifyAdmins(n);
  return stored;
}

// { answer: "confirm" | "problem", note } on site access for an installation starting soon. Emails
// the project lead.
export async function recordSiteAccess(clientId: string, projectId: string, body: any, user: CamsUser) {
  const p = (await pool.query(
    `SELECT p.id, p.name, p.assignee_name, COALESCE(s.name, p.location, '') AS site, ${INSTALL_START_SQL} AS start
     FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
     WHERE p.id::text = $1 AND p.client_id = $2 AND p.deleted_at IS NULL AND p.pipeline_type = 'project' AND NOT COALESCE(p.is_demo, FALSE) AND ${NOT_SUPPORT}`, [projectId, clientId])).rows[0];
  if (!p) throw new AnswerError(404, "Project not found");
  const start = isoDay(p.start);
  if (!start) throw new AnswerError(409, "This project has no installation date");
  const answer = body?.answer;
  if (answer !== "confirm" && answer !== "problem") throw new AnswerError(400, "answer must be confirm or problem");
  const note = clip(body?.note, 1000);
  if (answer === "problem" && !note) throw new AnswerError(400, "Tell us what the problem is");
  const stored = { status: answer === "confirm" ? "confirmed" : "problem", note: note || null, forDate: start, by: user.name, email: user.email, at: new Date().toISOString() };
  await pool.query(`UPDATE projects SET client_access_answer = $2 WHERE id = $1`, [p.id, JSON.stringify(stored)]);
  const details = answer === "confirm"
    ? `${user.name} confirmed site access for the installation at ${p.site || p.name} starting ${dateText(start)}.`
    : `${user.name} reported a site access problem for the installation at ${p.site || p.name} starting ${dateText(start)}: ${note}`;
  await pool.query(`INSERT INTO audit_logs (project_id, event, details, user_name, user_email) VALUES ($1, 'Site access', $2, $3, $4)`,
    [p.id, details, `${user.name} (via CAMS)`, user.email]);
  const title = answer === "confirm" ? "Client confirmed site access" : "Client reported a site access problem";
  await notifyTeamMembers([p.assignee_name], { type: "client-site-access", title, details, projectId: p.id, link: projectLink(p.id) });
  const lead = emailForTeamMember(p.assignee_name);
  if (lead) {
    await emailAlert([lead], `${title}: ${p.name}`, title, [
      ["Project", p.name], ["Site", p.site || "—"], ["Installation starts", dateText(start)], ["From", `${user.name} <${user.email}>`],
      ...(note ? [["Note", note] as [string, string]] : []),
    ], "Sent from the client's CAMS portal.", { label: "Open the project", path: projectLink(p.id) }, p.id);
  }
  return stored;
}
