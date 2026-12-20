import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { CloudUpload, Loader2, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import type { CamsImportType, CamsPlan, CamsSendResult } from "../../types";

const TYPE_LABEL: Record<CamsImportType, string> = { cameras: "Cameras", doors: "Door parts", servers: "Servers", storage: "Recorders & storage", switches: "Switches", intrusion: "Intrusion", stations: "Workstations", monitors: "Monitors", software: "Software", other_equipment: "Other equipment" };
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;

// Sends a project's completed install devices into CAMS (through EEST's server). Pick the CAMS
// client, preview, then send. INT-12: no site mapping step; each device goes to its site.
export function CamsSendModal({ projectId, projectName, onClose, onSent, onFixSites }: { projectId: string; projectName: string; onClose: () => void; onSent: () => void; onFixSites?: () => void }) {
  const [clients, setClients] = useState<{ id: number; name: string; fullName?: string | null }[] | null>(null);
  const [clientId, setClientId] = useState<number | null>(null);
  const [plan, setPlan] = useState<CamsPlan | null>(null);
  const [resendAll, setResendAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<CamsSendResult | null>(null);

  // First load: CAMS clients and the plan with the client remembered for this project.
  useEffect(() => {
    Promise.all([API.cams.clients(), API.cams.plan(projectId)])
      .then(([c, p]) => { setClients(c); setPlan(p); setClientId(p.camsClientId && c.some((x) => x.id === p.camsClientId) ? p.camsClientId : null); })
      .catch((err) => { toast.error(errorText(err, "Couldn't reach CAMS")); onClose(); })
      .finally(() => setLoading(false));
    // Runs once per project; onClose is only called on failure and needn't trigger a reload.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // On picking another client: the plan for it.
  useEffect(() => {
    if (!clientId) return;
    let alive = true;
    API.cams.plan(projectId, clientId)
      .then((p) => { if (alive) setPlan(p); })
      .catch((err) => toast.error(errorText(err, "Failed to load the CAMS send plan")));
    return () => { alive = false; };
  }, [clientId, projectId]);

  const preview = useMemo(() => {
    const counts: Partial<Record<CamsImportType, number>> = {};
    const skipped: { name: string; reason: string }[] = [];
    let notComplete = 0, alreadySent = 0;
    for (const z of plan?.zones || []) for (const d of z.devices) {
      if (d.status !== "complete") { notComplete++; continue; }
      if (!d.camsType) { skipped.push({ name: d.name, reason: d.skipReason || "Not tracked in CAMS" }); continue; }
      if (d.sentAt && !resendAll) { alreadySent++; continue; }
      counts[d.camsType] = (counts[d.camsType] || 0) + 1;
    }
    const total = Object.values(counts).reduce((s, n) => s + (n || 0), 0);
    return { counts, skipped, notComplete, alreadySent, total };
  }, [plan, resendAll]);

  const send = async () => {
    if (!clientId) return;
    setSending(true);
    try {
      const r = await API.cams.send(projectId, { clientId, resendAll });
      setResult(r);
      if (r.errors.length) toast.error(`CAMS reported ${r.errors.length} error${r.errors.length === 1 ? "" : "s"}`);
      else toast.success(`Sent ${r.total} device${r.total === 1 ? "" : "s"} to CAMS`);
      onSent();
    } catch (err) { toast.error(errorText(err, "Failed to send to CAMS")); }
    finally { setSending(false); }
  };

  const sendable = (plan?.zones || []).map((z) => ({ ...z, devices: z.devices.filter((d) => d.status === "complete" && d.camsType && d.camsType !== "software" && (resendAll || !d.sentAt)) })).filter((z) => z.devices.length > 0);

  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[560px] max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-4" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-ink text-[16px] font-extrabold">Send to CAMS</h3><p className="text-muted text-meta">{projectName}</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
        </div>

        {loading ? <div className="flex items-center gap-2 text-muted text-body"><Loader2 className="w-4 h-4 animate-spin" /> Connecting to CAMS…</div> : result ? (
          <div className="space-y-2">
            <p className="text-ink text-[14px] font-extrabold">Sent {result.total} device{result.total === 1 ? "" : "s"} to CAMS{result.created !== undefined ? ` (${result.created} new, ${result.updated ?? 0} updated)` : ""}</p>
            {(Object.keys(TYPE_LABEL) as CamsImportType[]).filter((t) => result.imported[t] !== undefined).map((t) => <p key={t} className="text-muted text-body">{TYPE_LABEL[t]}: {result.imported[t]}</p>)}
            {result.createdZones.length > 0 && <p className="text-muted text-meta">New sites in CAMS: {result.createdZones.join(", ")}</p>}
            {result.errors.map((e) => <p key={e.type} className="text-rose-400 text-body">{TYPE_LABEL[e.type]}: {e.error}</p>)}
            <button onClick={onClose} className="w-full h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}>Done</button>
          </div>
        ) : (
          <>
            <label className="block text-muted text-meta font-bold">CAMS client
              <select value={clientId ?? ""} onChange={(e) => setClientId(e.target.value ? Number(e.target.value) : null)} className="mt-1 w-full h-9 rounded-lg px-2 text-body cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
                <option value="">Select a client…</option>
                {(clients || []).map((c) => <option key={c.id} value={c.id}>{c.fullName ? `${c.name} · ${c.fullName}` : c.name}</option>)}
              </select>
            </label>

            {clientId && (
              <>
                {sendable.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-muted text-meta font-bold">Each device goes to its site in CAMS</p>
                    {sendable.map((z) => (
                      <p key={z.id} className="text-ink text-body font-bold truncate">{z.name} <span className="text-muted font-normal">· {z.devices.length} device{z.devices.length === 1 ? "" : "s"}</span></p>
                    ))}
                  </div>
                )}

                <div className="rounded-xl p-3 space-y-1.5" style={G.subtle}>
                  <p className="text-ink text-body font-extrabold">Preview</p>
                  {preview.total === 0 ? <p className="text-muted text-meta">Nothing to send.</p> : (Object.keys(TYPE_LABEL) as CamsImportType[]).filter((t) => preview.counts[t]).map((t) => <p key={t} className="text-fg-2 text-meta">{TYPE_LABEL[t]}: {preview.counts[t]}</p>)}
                  {preview.alreadySent > 0 && <p className="text-muted text-meta">{preview.alreadySent} already sent — skipped</p>}
                  {preview.notComplete > 0 && <p className="text-muted text-meta">{preview.notComplete} not complete yet — skipped</p>}
                  {preview.skipped.length > 0 && (
                    <div className="pt-1">
                      <p className="text-muted text-meta font-bold">Skipped ({preview.skipped.length})</p>
                      {preview.skipped.map((s, i) => <p key={i} className="text-muted text-meta">{s.name} — {s.reason}</p>)}
                      {/* INT-24: devices with no site are skipped; the admin picks their sites in one list. */}
                      {onFixSites && preview.skipped.some((s) => s.reason.startsWith("No site")) && <button type="button" onClick={onFixSites} className="mt-1 text-blue-400 text-meta font-bold underline cursor-pointer">Pick sites for devices with no site</button>}
                    </div>
                  )}
                </div>

                <label className="flex items-start gap-2 text-meta text-fg-2 cursor-pointer">
                  <input type="checkbox" checked={resendAll} onChange={(e) => setResendAll(e.target.checked)} className="mt-0.5" />
                  <span>Resend all{resendAll && <span className="flex items-center gap-1 text-muted mt-1">Devices already in CAMS are updated in place, never added twice.</span>}</span>
                </label>
              </>
            )}

            <div className="flex gap-2 pt-1">
              <button onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
              <button onClick={send} disabled={!clientId || preview.total === 0 || sending} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5" style={{ background: "var(--color-solid-blue)" }}>
                {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudUpload className="w-4 h-4" />} Send {preview.total || ""}
              </button>
            </div>
          </>
        )}
      </motion.div>
    </div>
  );
}
