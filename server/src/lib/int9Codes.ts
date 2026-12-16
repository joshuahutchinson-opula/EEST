import pool from "../db";
import { cams, isCamsConfigured } from "./cams";
import { codeFromCamsName, logCamsLink, queueCams } from "./camsSync";

// INT-9 one-time fix: CAMS shows each linked client by its code. Every linked client with a code
// is sent again (CAMS renames it to the code and stores the full name for staff). A linked client
// with no code gets the name CAMS had for it before EEST renamed it (CAMS's activity log, or the
// CAMS name recorded when it was linked here) when that can be a code and isn't taken; otherwise
// it's listed on Clients › CAMS as "Needs a code" and nothing changes. Runs once, when CAMS can be
// reached; the result is written to the audit log and kept in app_settings.

const KEY = "int9_client_codes_fixed";

type CamsClient = { id: number; name: string; full_name?: string | null; former_names?: string[] };

export async function runInt9CodeFix(): Promise<void> {
  if (!isCamsConfigured()) return;
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  let camsClients: CamsClient[];
  try { camsClients = await cams<CamsClient[]>("GET", "/clients"); }
  catch (err) { console.error("[int9] CAMS couldn't be reached; the client code fix runs at the next start:", (err as Error).message); return; }
  const linked = (await pool.query(`SELECT id, name, code, cams_client_id FROM clients WHERE cams_client_id IS NOT NULL AND NOT is_demo ORDER BY lower(name)`)).rows;
  const taken = new Set((await pool.query(`SELECT lower(trim(code)) AS c FROM clients WHERE trim(COALESCE(code, '')) <> ''`)).rows.map((r) => r.c));
  const linkLogs: string[] = (await pool.query(`SELECT details FROM audit_logs WHERE project_id IS NULL AND event = 'CAMS link' ORDER BY created_at`)).rows.map((r) => String(r.details ?? ""));
  const renamed: string[] = [], recovered: string[] = [], needsCode: string[] = [], unchanged: string[] = [];
  for (const c of linked) {
    const cc = camsClients.find((x) => x.id === c.cams_client_id);
    if (!cc) continue;
    let code: string | null = String(c.code ?? "").trim() || null;
    if (!code) {
      const fromLinks = linkLogs.filter((d) => d.startsWith(`${c.name} `)).map((d) => / linked to CAMS client (.+?)(?:; \d+ sites? linked to zones)?\.$/.exec(d)?.[1]).filter((x): x is string => !!x);
      const candidates = [...(cc.former_names ?? []), ...fromLinks, cc.name];
      for (const name of candidates) {
        const k = codeFromCamsName(name);
        if (k && !taken.has(k.toLowerCase())) { code = k; break; }
      }
      if (!code) { needsCode.push(`${c.name} (CAMS: ${cc.name})`); continue; }
      await pool.query(`UPDATE clients SET code = $2, updated_at = NOW() WHERE id = $1`, [c.id, code]);
      taken.add(code.toLowerCase());
      recovered.push(`${c.name}: code ${code}`);
    }
    if (cc.name !== code) renamed.push(`${cc.name} → ${code}`); else unchanged.push(code);
    queueCams("client", c.id, "Operations Center (INT-9 fix)");
  }
  const summary = { at: new Date().toISOString(), renamed, recovered, needsCode, unchanged: unchanged.length };
  const lines = [
    renamed.length ? `CAMS names set to codes: ${renamed.join("; ")}.` : "No CAMS names needed changing.",
    recovered.length ? `Codes recovered from CAMS's earlier names: ${recovered.join("; ")}.` : "",
    needsCode.length ? `Needs a code (nothing changed): ${needsCode.join("; ")}.` : "",
  ].filter(Boolean).join(" ");
  await logCamsLink("INT-9 client codes", lines);
  await pool.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'INT-9', NOW()) ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify(summary)]);
  console.log(`[int9] ${lines}`);
}
