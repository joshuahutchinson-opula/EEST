import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Link2, Loader2, RefreshCw } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { fmtDateFull } from "../../lib/utils";
import type { CamsClientLinks, CamsSyncStatus } from "../../types";

// One client list with CAMS (INT-1, admins only). Each CAMS client with the EEST client it's
// linked to, or a suggested match to confirm or correct; nothing links until an admin confirms.
// Above it, the CAMS link's sync status (INT-0): last sync, what's waiting, what failed and why.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;
const KIND_LABEL: Record<string, string> = { client: "Client", site: "Site" };
// INT-9: clients are shown "CODE · Full name"; CAMS shows them by the code.
const lab = (code: string | null | undefined, name: string) => (code ? `${code} · ${name}` : name);
// A client linked to CAMS needs a code first: asked for here, then saved on the client.
// INT-16: a client whose name is still its code (made from a CAMS client) gets its full name here.
async function askForFullName(id: string, code: string): Promise<boolean> {
  const v = window.prompt(`${code}'s name is still its code. Enter the client's full name (CAMS shows it to staff under the code):`, "");
  if (v === null) return false;
  const name = v.trim();
  if (!name || name.toUpperCase() === code.toUpperCase()) { toast.error("Enter the full name, not the code"); return false; }
  try { await API.clients.update(id, { name }); return true; }
  catch (e) { toast.error(errText(e, "Couldn't save the full name")); return false; }
}
async function askForCode(id: string, name: string): Promise<boolean> {
  const v = window.prompt(`${name} needs a code first: CAMS shows clients by their code. Enter its code (up to 10 letters or digits):`, "");
  if (v === null) return false;
  const code = v.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(code)) { toast.error("The code must be up to 10 letters or digits"); return false; }
  try { await API.clients.update(id, { code }); return true; }
  catch (e) { toast.error(errText(e, "Couldn't save the code")); return false; }
}

export function CamsSyncPanel() {
  const [s, setS] = useState<CamsSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => API.cams.syncStatus().then(setS).catch(() => setS(null)), []);
  useEffect(() => { load(); }, [load]);
  const retry = async () => {
    setBusy(true);
    try { const r = await API.cams.syncRetry(); toast.success(`Retrying ${r.retried} item${r.retried === 1 ? "" : "s"}`); setTimeout(load, 3000); }
    catch (e) { toast.error(errText(e, "Couldn't retry")); } finally { setBusy(false); }
  };
  if (!s) return null;
  return (
    <div className="rounded-2xl p-4 space-y-2" style={G.card}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-white text-[14px] font-bold flex items-center gap-2"><Link2 className="w-4 h-4 text-[#8b949e]" />CAMS link</p>
        <button onClick={load} className="h-7 px-2 rounded-lg text-[#8b949e] hover:text-white cursor-pointer" title="Refresh"><RefreshCw className="w-3.5 h-3.5" /></button>
      </div>
      {!s.configured ? <p className="text-[#8b949e] text-body">Not set up: the server needs CAMS_API_URL and CAMS_INTEGRATION_KEY.</p> : (
        <p className="text-body text-[#c9d1d9]">Last sync: <b className="text-white">{s.lastSync ? fmtDateFull(s.lastSync) + " " + new Date(s.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "never"}</b> · {s.pending} waiting · {s.failed} failed{s.failedCloses ? ` · ${s.failedCloses} request close${s.failedCloses === 1 ? "" : "s"} failing` : ""}</p>
      )}
      {s.problems.length > 0 && (
        <>
          <ul className="space-y-1">{s.problems.map((p) => (
            <li key={p.id} className="text-meta text-[#c9d1d9] flex gap-2"><AlertTriangle className={p.status === "failed" ? "w-3.5 h-3.5 text-rose-400 flex-shrink-0 mt-0.5" : "w-3.5 h-3.5 text-amber-300 flex-shrink-0 mt-0.5"} />
              <span><b className="text-white">{KIND_LABEL[p.kind] || p.kind} {p.label}</b> · {p.status === "failed" ? "gave up" : "retrying"} after {p.attempts} tr{p.attempts === 1 ? "y" : "ies"}: <span className="text-[#8b949e]">{p.error}</span></span></li>
          ))}</ul>
          <button onClick={retry} disabled={busy} className="h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5" style={{ background: "#3b82f6" }}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Retry now</button>
        </>
      )}
    </div>
  );
}

export function CamsClientLinksPanel() {
  const [data, setData] = useState<CamsClientLinks | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | string | null>(null);
  const load = useCallback(() => API.cams.clientLinks().then((d) => { setData(d); setFailed(null); }).catch((e) => setFailed(errText(e, "Couldn't load CAMS clients"))), []);
  useEffect(() => { load(); }, [load]);

  const link = async (camsId: number, clientId: string | null) => {
    const target = clientId && clientId !== "new" ? data?.unlinkedClients.find((x) => x.id === clientId) ?? data?.camsClients.find((x) => x.linked?.id === clientId)?.linked : null;
    if (target && !target.code && !(await askForCode(target.id, target.name))) return;
    setBusy(camsId);
    try {
      const r = await API.cams.setClientLink(camsId, clientId);
      toast.success(r.linked ? `Linked to ${r.linked.name}${r.sitesLinked ? ` · ${r.sitesLinked} site${r.sitesLinked === 1 ? "" : "s"} matched to CAMS sites` : ""}${r.filed ? ` · ${r.filed} request${r.filed === 1 ? "" : "s"} filed` : ""}` : "Unlinked");
      load();
    } catch (e) { toast.error(errText(e, "Couldn't save the link")); } finally { setBusy(null); }
  };
  const [resyncing, setResyncing] = useState(false);
  const resyncNames = async () => {
    setResyncing(true);
    try { const r = await API.cams.resyncNames(); toast.success(`Sending ${r.queued} client name${r.queued === 1 ? "" : "s"} to CAMS`); }
    catch (e) { toast.error(errText(e, "Couldn't resync the names")); } finally { setResyncing(false); }
  };
  const createInCams = async (clientId: string) => {
    const target = data?.unlinkedClients.find((x) => x.id === clientId);
    if (target && !target.code && !(await askForCode(target.id, target.name))) return;
    setBusy(clientId);
    try { await API.cams.createClientInCams(clientId); toast.success("Created in CAMS and linked"); load(); }
    catch (e) { toast.error(errText(e, "Couldn't create it in CAMS")); } finally { setBusy(null); }
  };

  if (failed) return <div className="rounded-2xl p-4" style={G.card}><p className="text-[#8b949e] text-body">{failed}</p></div>;
  if (!data) return <p className="text-[#8b949e] text-body">Loading CAMS clients…</p>;
  const toMatch = data.camsClients.filter((c) => !c.linked);
  const linked = data.camsClients.filter((c) => c.linked);
  const select = "h-8 rounded-lg px-2 text-meta cursor-pointer max-w-[220px]";

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-white font-bold text-[15px]">Client links</h2>
          <button onClick={resyncNames} disabled={resyncing} className="h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5" style={G.btn} title="Send every linked client's code and full name to CAMS again">{resyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Resync names to CAMS</button>
        </div>
        <p className="text-[#8b949e] text-body mt-0.5">A client exists once and appears in both apps. Operations Center owns the client and its sites. CAMS shows each client by its code (the full name is shown there to staff only): changing the code here renames it in CAMS, and new clients and sites are created there. Confirm or correct each match below: nothing links until you do.</p>
      </div>
      {(data.needsCode ?? []).length > 0 && (
        <div className="rounded-2xl p-4 space-y-1" style={G.card}>
          <p className="text-amber-300 text-[14px] font-bold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />Needs a code</p>
          <p className="text-[#8b949e] text-meta mb-1">These clients are linked to CAMS but have no code, so CAMS still shows them by their old name. Add each one's code to rename it in CAMS.</p>
          {data.needsCode!.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 text-body py-1" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              <span className="min-w-0 truncate"><b className="text-white">{c.name}</b>{c.camsName && <span className="text-[#8b949e]"> · CAMS: {c.camsName}</span>}</span>
              <button onClick={async () => { if (await askForCode(c.id, c.name)) { toast.success("Code saved: CAMS is renamed shortly"); load(); } }} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer flex-shrink-0" style={G.btn}>Add a code</button>
            </div>
          ))}
        </div>
      )}
      {(data.needsFullName ?? []).length > 0 && (
        <div className="rounded-2xl p-4 space-y-1" style={G.card}>
          <p className="text-amber-300 text-[14px] font-bold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />Needs a full name</p>
          <p className="text-[#8b949e] text-meta mb-1">These clients' names are still their codes (they were made from CAMS clients), so CAMS has no full name to show staff. Enter each one's full name.</p>
          {data.needsFullName!.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 text-body py-1" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              <span className="min-w-0 truncate"><b className="text-white">{c.code}</b></span>
              <button onClick={async () => { if (await askForFullName(c.id, c.code)) { toast.success("Full name saved: CAMS is updated shortly"); load(); } }} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer flex-shrink-0" style={G.btn}>Enter full name</button>
            </div>
          ))}
        </div>
      )}
      {toMatch.length > 0 && (
        <div className="rounded-2xl p-4 space-y-2" style={G.card}>
          <p className="text-white text-[14px] font-bold">Not linked: {toMatch.length} CAMS client{toMatch.length === 1 ? "" : "s"} with no Operations Center client</p>
          <p className="text-[#8b949e] text-meta">Link each one to its client, or create it in Operations Center.</p>
          {toMatch.map((c) => {
            const value = pick[c.camsId] ?? c.suggestion?.id ?? "";
            return (
              <div key={c.camsId} className="flex items-center justify-between gap-3 flex-wrap py-1.5" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <div className="min-w-0"><p className="text-white text-body font-bold truncate">{c.camsFullName ? lab(c.camsName, c.camsFullName) : c.camsName}</p>
                  <p className="text-[#8b949e] text-meta">{c.suggestion ? `Suggested: ${lab(c.suggestion.code, c.suggestion.name)} (${c.suggestion.reason})` : "No suggestion"}</p></div>
                <div className="flex items-center gap-2">
                  <select value={value} onChange={(e) => setPick({ ...pick, [c.camsId]: e.target.value })} className={select} style={{ ...G.input, background: "#0d1117", color: "#e6edf3" }}>
                    <option value="">Pick a client…</option>
                    <option value="new">Create "{c.camsName}" in Operations Center</option>
                    {data.unlinkedClients.map((x) => <option key={x.id} value={x.id}>{lab(x.code, x.name)}</option>)}
                  </select>
                  <button onClick={() => value && link(c.camsId, value)} disabled={!value || busy === c.camsId} className="h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-40" style={{ background: "#10b981" }}>{busy === c.camsId ? "Linking…" : "Confirm"}</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {linked.length > 0 && (
        <div className="rounded-2xl p-4 space-y-1" style={G.card}>
          <p className="text-white text-[14px] font-bold mb-1">{linked.length} linked</p>
          {linked.map((c) => (
            <div key={c.camsId} className="flex items-center justify-between gap-3 text-body py-1" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              <span className="min-w-0 truncate text-[#c9d1d9]"><CheckCircle2 className="inline w-3.5 h-3.5 text-emerald-400 mr-1.5 -mt-0.5" /><b className="text-white">{lab(c.linked!.code, c.linked!.name)}</b> ↔ CAMS {c.camsName}{c.mismatch && <span className="text-amber-300 text-meta ml-2">CAMS doesn't link back: confirm again</span>}</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                {c.mismatch && <button onClick={() => link(c.camsId, c.linked!.id)} disabled={busy === c.camsId} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer" style={{ background: "#10b981" }}>Confirm</button>}
                <button onClick={() => { if (confirm(`Unlink ${c.linked!.name} from CAMS client ${c.camsName}?`)) link(c.camsId, null); }} disabled={busy === c.camsId} className="h-7 px-2.5 rounded-lg text-[#8b949e] hover:text-white text-meta font-bold cursor-pointer" style={G.btn}>Unlink</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {data.unlinkedClients.length > 0 && (
        <div className="rounded-2xl p-4 space-y-1" style={G.card}>
          <p className="text-white text-[14px] font-bold">{data.unlinkedClients.length} client{data.unlinkedClients.length === 1 ? "" : "s"} not in CAMS</p>
          <p className="text-[#8b949e] text-meta mb-1">Match them to a CAMS client above, or create them in CAMS.</p>
          {data.unlinkedClients.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 text-body py-1" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              <span className="text-white truncate">{lab(c.code, c.name)}</span>
              <button onClick={() => createInCams(c.id)} disabled={busy === c.id} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-40 flex-shrink-0" style={G.btn}>{busy === c.id ? "Creating…" : "Create in CAMS"}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
