import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { MapPin, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import type { NoSiteDevices } from "../../types";

// INT-24: devices with no site (left when a site was retired, or never given one), listed with
// their project and old site, each with a picker of its client's sites. Admins only.
export function NoSiteDevicesModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<NoSiteDevices | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { API.install.noSiteDevices().then(setData).catch(() => toast.error("Failed to load the devices")); }, []);
  const chosen = Object.entries(pick).filter(([, s]) => s).map(([deviceId, siteId]) => ({ deviceId, siteId }));
  const save = async () => {
    if (!chosen.length || busy) return;
    setBusy(true);
    try {
      const r = await API.install.placeNoSiteDevices(chosen);
      toast.success(`${r.placed} device${r.placed === 1 ? "" : "s"} placed`);
      onSaved();
    } catch (err) { toast.error(err instanceof ApiError ? err.message : "Failed to save the sites"); }
    finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div role="dialog" aria-modal="true" aria-labelledby="nosite-title" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[720px] max-h-[85vh] flex flex-col rounded-2xl p-6" style={G.liquidGlass}>
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: "rgba(245,158,11,0.15)" }}><MapPin className="w-5 h-5 text-amber-400" /></div>
          <h3 id="nosite-title" className="text-ink text-[16px] font-extrabold flex-1">Devices with no site</h3>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-lg flex items-center justify-center text-muted cursor-pointer" style={G.btn}><X className="w-4 h-4" /></button>
        </div>
        <p className="text-muted text-body mb-4">Pick a site for each device. These can't go to CAMS until they have one.</p>
        <div className="flex-1 overflow-y-auto -mx-1 px-1">
          {!data ? <p className="text-muted text-body">Loading…</p> : data.devices.length === 0 ? <p className="text-muted text-body">Every device has a site.</p> : (
            <table className="w-full text-body">
              <thead><tr className="text-left text-muted text-meta"><th className="py-2 pr-3 font-bold">Project</th><th className="py-2 pr-3 font-bold">Device</th><th className="py-2 pr-3 font-bold">Old site</th><th className="py-2 font-bold">Site</th></tr></thead>
              <tbody>
                {data.devices.map((d) => {
                  const sites = (d.clientId && data.sites[d.clientId]) || [];
                  return (
                    <tr key={d.id} className="border-t" style={{ borderColor: "rgba(var(--ink),0.08)" }}>
                      <td className="py-2 pr-3 text-fg">{d.projectName}</td>
                      <td className="py-2 pr-3 text-ink font-bold">{d.name}</td>
                      <td className="py-2 pr-3 text-muted">{d.formerSite || "—"}</td>
                      <td className="py-2">
                        {sites.length ? (
                          <select aria-label={`Site for ${d.name}`} value={pick[d.id] || ""} onChange={(e) => setPick((p) => ({ ...p, [d.id]: e.target.value }))} className="h-9 w-full rounded-lg px-2 text-body cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
                            <option value="">Choose a site…</option>
                            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </select>
                        ) : <span className="text-muted text-meta">{d.clientId ? "The client has no sites" : "The project has no client"}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex gap-2 mt-4">
          <button onClick={onClose} className="flex-1 h-9 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button disabled={!chosen.length || busy} onClick={save} className="flex-1 h-9 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "var(--color-solid-blue)" }}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </motion.div>
    </div>
  );
}
