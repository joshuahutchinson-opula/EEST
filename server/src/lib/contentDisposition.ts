import pool from "../db";
import type { NameClient } from "./fileNames";

// Content-Disposition for a download. HTTP headers must be plain ASCII, so the quoted name has
// anything else (an en dash in "Client – Support", accents) replaced, and the real name goes in
// filename* (UTF-8) for browsers that read it. inline: shown in the browser (a PDF preview).
export function contentDisposition(filename: string, inline = false): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "-").replace(/["\\]/g, "");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

// INT-22: the client part of a project's file names (its client's code, "(Demo)" for demo data)
// and the project's own name.
export async function projectNaming(projectId: string): Promise<{ client: NameClient; project: string }> {
  const r = (await pool.query(
    `SELECT p.name, p.is_demo, c.code, COALESCE(c.name, p.client) AS client_name, COALESCE(c.is_demo, FALSE) AS client_demo
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id::text = $1`, [projectId]
  )).rows[0];
  return { client: { code: r?.code, name: r?.client_name, demo: !!(r?.is_demo || r?.client_demo) }, project: r?.name || "Project" };
}
