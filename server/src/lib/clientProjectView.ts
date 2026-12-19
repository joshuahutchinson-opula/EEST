import pool from "../db";
import { INSTALL_START_SQL, jamaicaToday } from "./clientAnswers";
import { siteLabel } from "./installSites";
import type { PoStage } from "./procurementMath";

// INT-23: what the CAMS Projects tab and project page show for each project, beyond the basics:
// its sites, its devices by delivery step (delivered = Received or On site, or installed), when the
// rest arrive (the open orders' expected arrival), and Next on site. Never prices, suppliers, PO or
// tracking numbers, or contractor names.

export interface DeviceDelivery {
  total: number;
  delivered: number;
  // Devices at each order step; installed devices count as On site.
  byStage: Record<PoStage, number>;
  // Undelivered devices with a future expected arrival, soonest first.
  arriving: { date: string; count: number; names: string[] }[];
  // Undelivered devices ordered but with no future arrival date yet.
  onOrder: number;
}
export interface NextOnSite { date: string; what: string }
// The same figures for each site, so CAMS can add up only the sites a site-limited user sees.
export interface SiteDelivery extends Omit<DeviceDelivery, "arriving"> { name: string; camsZoneId: number | null; arriving: { date: string; count: number }[] }
export interface ProjectView {
  sites: string[]; devices: DeviceDelivery; bySite: SiteDelivery[]; nextOnSite: NextOnSite | null;
  // Each device's order step (installed: on_site) and, while on its way, its expected arrival.
  deviceInfo: Map<string, { step: PoStage | null; arrives: string | null }>;
}

const STAGE_ORDER: PoStage[] = ["ordered", "shipped", "arrived_jamaica", "received", "on_site"];
const emptyDelivery = () => ({ total: 0, delivered: 0, byStage: { ordered: 0, shipped: 0, arrived_jamaica: 0, received: 0, on_site: 0 } as Record<PoStage, number>, arriving: [] as any[], onOrder: 0 });
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);

// What arrives, from the device names: "Yard camera #6–#9" when they share a name.
export function arrivalWhat(names: string[]): string {
  const groups = new Map<string, number[]>();
  const loose: string[] = [];
  for (const n of names) {
    const m = /^(.*?)\s*#(\d+)$/.exec(n);
    if (m) groups.set(m[1], [...(groups.get(m[1]) || []), Number(m[2])]);
    else loose.push(n);
  }
  const parts = [...groups.entries()].map(([base, nums]) => {
    nums.sort((a, b) => a - b);
    const run = nums.length > 1 && nums[nums.length - 1] - nums[0] === nums.length - 1;
    return nums.length === 1 ? `${base} #${nums[0]}` : run ? `${base} #${nums[0]}–#${nums[nums.length - 1]}` : `${nums.length} × ${base}`;
  }).concat(loose);
  return parts.length > 3 ? `${parts.slice(0, 3).join(", ")} and ${parts.length - 3} more` : parts.join(", ");
}

export async function projectViews(projectIds: string[]): Promise<Map<string, ProjectView>> {
  const out = new Map<string, ProjectView>();
  if (!projectIds.length) return out;
  const today = jamaicaToday();
  const [devices, sites, starts, tasks, contractors] = await Promise.all([
    // Each device's furthest order step and the soonest expected arrival of its open orders.
    pool.query(
      `SELECT z.project_id, d.id, d.name, ${siteLabel("z")} AS site, s.cams_zone_id, d.status = 'complete' OR (d.cams_sent_at IS NOT NULL AND d.cams_asset_id IS NOT NULL) AS installed,
         (SELECT po.stage FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.order_id
            WHERE d.project_asset_id IS NOT NULL AND i.project_asset_id = d.project_asset_id
            ORDER BY array_position(ARRAY['ordered','shipped','arrived_jamaica','received','on_site'], po.stage) DESC LIMIT 1) AS stage,
         (SELECT bool_or(i.received_at IS NOT NULL) FROM purchase_order_items i WHERE d.project_asset_id IS NOT NULL AND i.project_asset_id = d.project_asset_id) AS received,
         (SELECT MIN(po.expected_arrival) FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.order_id
            WHERE d.project_asset_id IS NOT NULL AND i.project_asset_id = d.project_asset_id AND po.stage NOT IN ('received', 'on_site')) AS arrives
       FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN client_sites s ON s.id = z.site_id WHERE z.project_id = ANY($1::uuid[])`, [projectIds]),
    pool.query(
      `SELECT z.project_id, ${siteLabel("z")} AS site, MIN(COALESCE(z.sort_order, 0)) AS ord FROM install_zones z
       WHERE z.project_id = ANY($1::uuid[]) AND EXISTS (SELECT 1 FROM install_devices d WHERE d.zone_id = z.id)
       GROUP BY z.project_id, ${siteLabel("z")} ORDER BY 1, 3, 2`, [projectIds]),
    pool.query(
      `SELECT p.id, COALESCE(s.name, p.location, '') AS site, ${INSTALL_START_SQL} AS start FROM projects p LEFT JOIN client_sites s ON s.id = p.site_id
       WHERE p.id = ANY($1::uuid[])`, [projectIds]),
    // Unfinished installation tasks, and maintenance or site visits the client confirmed.
    pool.query(
      `SELECT t.project_id, t.title, t.due_date::date AS due, t.maintenance_key IS NOT NULL AS visit FROM tasks t
       WHERE t.project_id = ANY($1::uuid[]) AND t.status <> 'complete' AND t.due_date IS NOT NULL AND t.cams_request_id IS NULL
         AND ((t.maintenance_key IS NULL AND t.title ~* 'install') OR (t.maintenance_key IS NOT NULL AND t.client_visit_answer->>'status' = 'confirmed'))`, [projectIds]),
    pool.query(`SELECT project_id, trade, on_site_start FROM subcontractors WHERE project_id = ANY($1::uuid[]) AND on_site_start IS NOT NULL`, [projectIds]),
  ]);
  for (const id of projectIds) out.set(id, { sites: [], nextOnSite: null, deviceInfo: new Map(), devices: emptyDelivery(), bySite: [] });
  for (const r of sites.rows) out.get(r.project_id)?.sites.push(r.site);
  // Arrivals by date, with the device names, per project and per project site.
  const arriving = new Map<string, Map<string, string[]>>();
  const siteBuckets = new Map<string, SiteDelivery & { dates: Map<string, number> }>();
  for (const d of devices.rows) {
    const v = out.get(d.project_id);
    if (!v) continue;
    const sk = `${d.project_id}|${d.site}|${d.cams_zone_id ?? ""}`;
    let sb = siteBuckets.get(sk);
    if (!sb) { sb = { ...emptyDelivery(), name: d.site, camsZoneId: d.cams_zone_id ?? null, dates: new Map() }; siteBuckets.set(sk, sb); v.bySite.push(sb); }
    const step = (d.installed ? "on_site" : d.stage) as PoStage | null;
    const delivered = !!d.installed || step === "received" || step === "on_site" || !!d.received;
    const counted: PoStage | null = step && STAGE_ORDER.includes(step) ? (delivered && step !== "on_site" ? "received" : step) : delivered ? "received" : null;
    const arrives = !delivered && day(d.arrives) && day(d.arrives)! >= today ? day(d.arrives) : null;
    v.deviceInfo.set(d.id, { step: counted, arrives });
    for (const b of [v.devices, sb]) {
      b.total++;
      if (counted) b.byStage[counted]++;
      if (delivered) b.delivered++;
      else if (!arrives && step) b.onOrder++;
    }
    if (arrives) {
      const byDate = arriving.get(d.project_id) || new Map<string, string[]>();
      byDate.set(arrives, [...(byDate.get(arrives) || []), d.name]);
      arriving.set(d.project_id, byDate);
      sb.dates.set(arrives, (sb.dates.get(arrives) || 0) + 1);
    }
  }
  for (const [pid, byDate] of arriving) {
    out.get(pid)!.devices.arriving = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, names]) => ({ date, count: names.length, names }));
  }
  for (const v of out.values()) {
    v.bySite = v.bySite.map((b: any) => { const { dates, ...rest } = b; return { ...rest, arriving: [...(dates as Map<string, number>).entries()].sort(([x], [y]) => x.localeCompare(y)).map(([date, count]) => ({ date, count })) }; });
  }
  // Next on site: the soonest future date among the installation start, unfinished installation
  // tasks, contractors' on-site starts and confirmed visits. Never a past date.
  const cand = new Map<string, NextOnSite[]>();
  const add = (pid: string, date: string | null, what: string) => { if (date && date >= today) cand.set(pid, [...(cand.get(pid) || []), { date, what }]); };
  for (const s of starts.rows) add(s.id, day(s.start), s.site ? `Installation starts at ${s.site}` : "Installation starts");
  for (const t of tasks.rows) add(t.project_id, day(t.due), t.visit ? "Maintenance visit" : String(t.title || "Installation"));
  for (const c of contractors.rows) add(c.project_id, day(c.on_site_start), c.trade ? `${String(c.trade).charAt(0).toUpperCase()}${String(c.trade).slice(1)} on site` : "Contractor on site");
  for (const [pid, list] of cand) out.get(pid)!.nextOnSite = list.sort((a, b) => a.date.localeCompare(b.date))[0];
  return out;
}
