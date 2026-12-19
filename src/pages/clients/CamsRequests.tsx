import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { DownloadCloud, LifeBuoy, Loader2 } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { fmtDateFull } from "../../lib/utils";
import type { CamsUnmatchedRequest, ClientSummary } from "../../types";
import { CamsClientLinksPanel, CamsSiteMatchingPanel, CamsSyncPanel } from "./CamsLinks";

// Everything CAMS in one place (F26, INT-1, EEST-010; admins only): unmatched requests first (CAMS
// requests whose CAMS client isn't linked to a client yet), then client and site matching and the
// link's sync status, and the one-off import of every open CAMS request. Linked requests land as
// tasks on the client's Support item.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;

export function CamsRequestsPanel() {
  const [rows, setRows] = useState<CamsUnmatchedRequest[] | null>(null);
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [importing, setImporting] = useState(false);
  const load = useCallback(() => API.cams.unmatched().then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); API.clients.list().then((c) => setClients(c.filter((x) => !x.isDemo))).catch(() => setClients([])); }, [load]);

  const importOpen = async () => {
    setImporting(true);
    try {
      const r = await API.cams.importOpen();
      toast.success(`${r.total} open request${r.total === 1 ? "" : "s"}: ${r.created} new, ${r.updated} updated, ${r.unmatched} waiting for a client`);
      load();
    } catch (e) { toast.error(errText(e, "Couldn't import from CAMS")); } finally { setImporting(false); }
  };
  const assign = async (camsClientId: number) => {
    const clientId = pick[camsClientId];
    if (!clientId) return;
    try { const r = await API.cams.assignClient(camsClientId, clientId); toast.success(`${r.filed} request${r.filed === 1 ? "" : "s"} filed`); load(); }
    catch (e) { toast.error(errText(e, "Failed to assign")); }
  };

  // One row per CAMS client, with its waiting requests under it.
  const groups = new Map<number, CamsUnmatchedRequest[]>();
  for (const r of rows ?? []) if (r.camsClientId) groups.set(r.camsClientId, [...(groups.get(r.camsClientId) ?? []), r]);
  const noClient = (rows ?? []).filter((r) => !r.camsClientId);

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 space-y-4 max-w-4xl">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div><h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">CAMS</h1>
          <p className="text-muted text-body mt-0.5">Service requests from CAMS become tasks on the client's Support item. Completing the task closes the request in CAMS. Requests from a CAMS client that isn't linked to a client wait here.</p></div>
        <button onClick={importOpen} disabled={importing} className="h-8 px-3 rounded-lg text-on-solid text-meta font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5" style={{ background: "var(--color-solid-blue)" }}>
          {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />} Import open CAMS requests
        </button>
      </div>
      <h2 className="text-ink font-bold text-[15px]">Unmatched CAMS requests{rows && rows.length > 0 ? ` (${rows.length})` : ""}</h2>
      {rows === null ? <p className="text-muted text-body">Loading…</p> : rows.length === 0 ? <p className="text-muted text-body">None. Every CAMS request has a client.</p> : (
        <>
          {[...groups.entries()].map(([camsClientId, list]) => (
            <div key={camsClientId} className="rounded-2xl p-4 space-y-3" style={G.card}>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <p className="text-ink text-[14px] font-bold flex items-center gap-2"><LifeBuoy className="w-4 h-4 text-muted" />{list[0].camsClientName || `CAMS client ${camsClientId}`}</p>
                <div className="flex items-center gap-2">
                  <select value={pick[camsClientId] ?? ""} onChange={(e) => setPick({ ...pick, [camsClientId]: e.target.value })} className="h-8 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
                    <option value="">Link to client…</option>
                    {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <button onClick={() => assign(camsClientId)} disabled={!pick[camsClientId]} className="h-8 px-3 rounded-lg text-on-solid text-meta font-bold cursor-pointer disabled:opacity-40" style={{ background: "var(--color-solid-emerald)" }}>Assign</button>
                </div>
              </div>
              <ul className="space-y-1">{list.map((r) => (
                <li key={r.requestId} className="text-body text-fg flex justify-between gap-3"><span>{r.srCode ? <b>{r.srCode}</b> : null} {r.subject}</span><span className="text-muted text-meta whitespace-nowrap">{r.status} · {fmtDateFull(r.receivedAt)}</span></li>
              ))}</ul>
            </div>
          ))}
          {noClient.length > 0 && <p className="text-muted text-meta">{noClient.length} request{noClient.length === 1 ? " has" : "s have"} no CAMS client and can't be filed: {noClient.map((r) => r.srCode || r.requestId).join(", ")}.</p>}
        </>
      )}
      <CamsClientLinksPanel />
      <CamsSyncPanel />
      <CamsSiteMatchingPanel />
    </div>
  );
}
