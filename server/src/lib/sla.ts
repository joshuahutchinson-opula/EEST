import pool from "../db";
import { notifyAdmins } from "./notify";
import { logCamsLink } from "./camsSync";

// A client's maintenance SLA (EEST-015): yes/no, start date, optional end date and visits per year
// (1, 2, 3, 4, 6 or 12; default 4, every 3 months). Asked when a client is added, and on Edit and
// the client page's SLA switch. An SLA past its end date counts as no SLA from the day after. The
// SLA goes to the linked CAMS client with the client sync (INT-1), where it is read-only and sets
// the client's maintenance interval. Admins are reminded 30 days before an SLA ends, and an ended
// SLA makes an "offer an SLA" lead (as INT-3 does for clients without one). Demo clients get none
// of this sent.

export const SLA_VISITS = [1, 2, 3, 4, 6, 12] as const;
export class SlaError extends Error {}

export interface SlaInput { has: boolean; start: string | null; end: string | null; visitsPerYear: number }

const TZ = "America/Jamaica";
export const jamaicaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
// pg returns DATE columns as local-midnight Dates; this gives back YYYY-MM-DD.
export const ymd = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));

// { has, start?, end?, visitsPerYear? } from a request. Start is needed when has is true.
export function parseSla(v: unknown): SlaInput | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object") throw new SlaError("Say whether the client has a maintenance SLA");
  const o = v as Record<string, unknown>;
  if (typeof o.has !== "boolean") throw new SlaError("Say whether the client has a maintenance SLA");
  if (!o.has) return { has: false, start: null, end: null, visitsPerYear: 4 };
  if (!isDay(o.start)) throw new SlaError("Enter the SLA's start date");
  const end = o.end === undefined || o.end === null || o.end === "" ? null : o.end;
  if (end !== null && !isDay(end)) throw new SlaError("The SLA's end date isn't a date");
  if (end !== null && (end as string) < (o.start as string)) throw new SlaError("The SLA can't end before it starts");
  const visits = o.visitsPerYear === undefined ? 4 : Number(o.visitsPerYear);
  if (!SLA_VISITS.includes(visits as (typeof SLA_VISITS)[number])) throw new SlaError("Visits per year must be 1, 2, 3, 4, 6 or 12");
  return { has: true, start: o.start as string, end: end as string | null, visitsPerYear: visits };
}

// Is the SLA running today? (On, and not past its end date.)
export const slaRunning = (row: { maintenance_sla?: boolean; sla_end?: unknown }) => {
  const end = ymd(row.sla_end);
  return row.maintenance_sla === true && (!end || end >= jamaicaToday());
};
// The same in SQL, for a clients row aliased `a`.
export const SLA_RUNNING_SQL = (a: string) => `(${a}.maintenance_sla AND (${a}.sla_end IS NULL OR ${a}.sla_end >= (NOW() AT TIME ZONE '${TZ}')::date))`;

// What the client record says, for the app (admins).
export const mapSla = (row: any) => ({
  on: row.maintenance_sla === true,
  start: ymd(row.sla_start),
  end: ymd(row.sla_end),
  visitsPerYear: Number(row.sla_visits_per_year) || 4,
  answered: row.sla_answered === true,
  running: slaRunning(row),
});

// What CAMS gets with the client (same field names on both sides).
export const camsSlaFields = (row: any) => ({
  maintenance_sla: row.maintenance_sla === true,
  sla_start: ymd(row.sla_start),
  sla_end: ymd(row.sla_end),
  sla_interval_months: Math.round(12 / (Number(row.sla_visits_per_year) || 4)),
});

const dateText = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const quarterOf = (iso: string) => `${iso.slice(0, 4)}-Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}`;

// Daily: the 30-day reminder (once per end date) and the lead for an ended SLA (once per end date).
export async function checkSlaEnds(): Promise<{ reminded: number; leads: number }> {
  const out = { reminded: 0, leads: 0 };
  try {
    const today = jamaicaToday();
    const ending = (await pool.query(
      `SELECT id, name, sla_end FROM clients WHERE maintenance_sla AND NOT archived AND NOT is_demo AND sla_end IS NOT NULL
         AND sla_end >= $1::date AND sla_end <= $1::date + 30 AND sla_end_reminded_for IS DISTINCT FROM sla_end`, [today])).rows;
    for (const c of ending) {
      const end = ymd(c.sla_end)!;
      await notifyAdmins({ type: "sla-ending", title: `${c.name}'s maintenance SLA ends ${dateText(end)}`, details: "Renew it, or update its end date on the client.", link: `/clients/${c.id}` });
      await pool.query(`UPDATE clients SET sla_end_reminded_for = sla_end WHERE id = $1`, [c.id]);
      out.reminded++;
    }
    const ended = (await pool.query(
      `SELECT id, name, sla_end FROM clients WHERE maintenance_sla AND NOT archived AND NOT is_demo AND sla_end IS NOT NULL
         AND sla_end < $1::date AND sla_end_lead_for IS DISTINCT FROM sla_end`, [today])).rows;
    for (const c of ended) {
      const end = ymd(c.sla_end)!;
      const quarter = quarterOf(today);
      // One SLA lead per client per quarter, shared with INT-3's Service Due leads.
      if (!(await pool.query(`SELECT 1 FROM cams_sla_leads WHERE client_id = $1 AND quarter = $2`, [c.id, quarter])).rows.length) {
        const name = `${c.name}: maintenance SLA ended, offer a new one`;
        const project = (await pool.query(
          `INSERT INTO projects (name, client, client_id, stage, risk, pipeline_type, lead_source, summary, notes, stage_history)
           VALUES ($1, $2, $3, 'lead', 'low', 'sales', 'CAMS maintenance', $4, '', $5) RETURNING id`,
          [name, c.name, c.id, `${c.name}'s maintenance SLA ended on ${dateText(end)}.`, JSON.stringify([{ stage: "lead", date: new Date().toISOString() }])]
        )).rows[0];
        await pool.query(`INSERT INTO cams_sla_leads (client_id, quarter, project_id, devices) VALUES ($1, $2, $3, 0) ON CONFLICT DO NOTHING`, [c.id, quarter, project.id]);
        await logCamsLink("SLA lead", `Lead "${name}" created: the maintenance SLA ended on ${dateText(end)}.`);
        out.leads++;
      }
      await pool.query(`UPDATE clients SET sla_end_lead_for = sla_end WHERE id = $1`, [c.id]);
    }
  } catch (err) {
    console.error("[sla] Check failed:", err);
  }
  return out;
}

export function startSlaChecks(): void {
  setTimeout(() => { void checkSlaEnds(); }, 120_000);
  setInterval(() => { void checkSlaEnds(); }, 24 * 60 * 60 * 1000);
}
