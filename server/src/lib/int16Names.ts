import pool from "../db";
import { isCamsConfigured } from "./cams";
import { logCamsLink, queueCams } from "./camsSync";

// INT-16: every CAMS client shows its code and full name for staff. The client send always carries
// the full name (with or without a code), so sending every linked, non-demo client again fills in
// any CAMS client that's missing it. Run once after deploy (key below), and again from
// Clients › CAMS › "Resync names to CAMS".

const KEY = "int16_names_resynced";

export async function queueNameResync(actor: string): Promise<number> {
  const linked = (await pool.query(`SELECT id FROM clients WHERE cams_client_id IS NOT NULL AND NOT is_demo`)).rows;
  for (const c of linked) queueCams("client", c.id, actor);
  return linked.length;
}

export async function runInt16NameResync(): Promise<void> {
  if (!isCamsConfigured()) return;
  if ((await pool.query(`SELECT 1 FROM app_settings WHERE key = $1`, [KEY])).rows.length) return;
  const n = await queueNameResync("Operations Center (INT-16)");
  const text = `Code and full name sent again to CAMS for ${n} linked client${n === 1 ? "" : "s"}; any that fail are listed under Clients › CAMS.`;
  await logCamsLink("INT-16 client names", text);
  await pool.query(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, 'INT-16', NOW()) ON CONFLICT (key) DO NOTHING`, [KEY, JSON.stringify({ at: new Date().toISOString(), queued: n })]);
  console.log(`[int16] ${text}`);
}
