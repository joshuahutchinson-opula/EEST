import { API } from "../api";
import { buildFileName, type FileNameParts, type NameClient } from "../../server/src/lib/fileNames";
import type { ClientSummary } from "../types";

// INT-22: names for the files the browser builds itself, by the same rule as the server's
// ("<Client code> - <What> - <Project> - <YYYY-MM-DD>.<ext>", "E-Tech - …" when no client).
export { buildFileName };

let clients: Promise<ClientSummary[]> | null = null;
const clientList = () => (clients ??= API.clients.list().catch(() => { clients = null; return [] as ClientSummary[]; }));

// A project's file name: its client's code (Demo for demo data) and the project's name.
export async function projectFileName(projectId: string, parts: Omit<FileNameParts, "client" | "subject">): Promise<string> {
  try {
    const [p, list] = await Promise.all([API.projects.get(projectId), clientList()]);
    const c = list.find((x) => x.id === p.clientId);
    const client: NameClient = { code: c?.code, name: c?.name || p.client, demo: !!(p.isDemo || c?.isDemo) };
    return buildFileName({ ...parts, client, subject: p.name });
  } catch {
    return buildFileName({ ...parts, client: null });
  }
}
