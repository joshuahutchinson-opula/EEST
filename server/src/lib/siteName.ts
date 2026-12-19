import pool from "../db";

// INT-21: a site name is trimmed and starts with a capital letter; the rest stays as typed
// ("main warehouse" → "Main warehouse", "40 knutsford" stays as it is).
export function siteNameCase(name: string): string {
  const t = String(name ?? "").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

// One-time (INT-21): existing site names follow the rule: client sites (with their project
// locations and install zones) and install groups that aren't client sites. Links are by id, so
// nothing else moves. The count is kept in app_settings and on the audit log.
const KEY = "int21_site_names";
const NEEDS = `(name <> trim(name) OR left(trim(name), 1) <> upper(left(trim(name), 1)))`;
export async function capitaliseSiteNamesOnce(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const sites = (await db.query(`SELECT id, name FROM client_sites WHERE ${NEEDS}`)).rows;
    for (const s of sites) {
      const name = siteNameCase(s.name);
      await db.query(`UPDATE client_sites SET name = $2, updated_at = NOW() WHERE id = $1`, [s.id, name]);
      await db.query(`UPDATE projects SET location = $2 WHERE site_id = $1 AND location = $3`, [s.id, name, s.name]);
      await db.query(`UPDATE install_zones SET name = $2 WHERE site_id = $1`, [s.id, name]);
    }
    const groups = (await db.query(`UPDATE install_zones SET name = upper(left(trim(name), 1)) || substr(trim(name), 2) WHERE site_id IS NULL AND ${NEEDS} RETURNING id`)).rows.length;
    const report = { at: new Date().toISOString(), sites: sites.length, groups, changed: sites.map((s) => `${s.name} → ${siteNameCase(s.name)}`) };
    const line = `Site names now start with a capital letter: ${sites.length} client site${sites.length === 1 ? "" : "s"} and ${groups} other installation group${groups === 1 ? "" : "s"} changed.`;
    await db.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'INT-21', NOW()) ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(report)]);
    await db.query(`INSERT INTO audit_logs (project_id, event, details, user_name) VALUES (NULL, 'INT-21 site names', $1, 'Operations Center')`, [line + (report.changed.length ? ` ${report.changed.join("; ")}.` : "")]);
    await db.query("COMMIT");
    console.log(`[int21] ${line}`);
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}
