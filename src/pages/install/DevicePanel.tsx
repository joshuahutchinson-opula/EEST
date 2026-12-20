import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, ClipboardList, Clock, ExternalLink, Loader2, Package, Trash2, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { API, fileHref } from "../../api";
import { G } from "../../lib/constants";
import type { CamsDeviceNow, CommissioningItem, InstallDevice, InstallStatus, Subcontractor } from "../../types";
import { CommissioningControls, type CommissioningCtl } from "./Commissioning";

// EEST-047: the three one-tap statuses, in work order. "Failed" is no longer offered (EEST-045) but a
// device already marked Failed still shows it until someone taps one of the three.
export const STATUS_BUTTONS: { id: InstallStatus; label: string; icon: typeof Clock; on: string }[] = [
  { id: "pending", label: "Not started", icon: AlertCircle, on: "bg-ink/[0.14] text-ink" },
  { id: "in-progress", label: "In progress", icon: Clock, on: "bg-blue-500/25 text-blue-300" },
  { id: "complete", label: "Complete", icon: CheckCircle2, on: "bg-emerald-500/25 text-emerald-300" },
];
export const STATUS_LABEL: Record<InstallStatus, string> = { pending: "Not started", "in-progress": "In progress", complete: "Complete", failed: "Failed" };
export const TYPE_LABEL: Record<InstallDevice["type"], string> = { camera: "Camera", access: "Access", nvr: "Recorder", door: "Door", panel: "Panel", power: "Power", server: "Server", intercom: "Intercom", software: "Software" };

// The three status buttons: icons only on a phone (each still 40px), with labels from md up.
export function StatusButtons({ value, onChange, labels = "md" }: { value: InstallStatus; onChange: (s: InstallStatus) => void; labels?: "md" | "always" }) {
  return (
    <div className="flex items-center rounded-xl p-0.5 gap-0.5 flex-shrink-0" style={G.subtle} role="group" aria-label="Status">
      {STATUS_BUTTONS.map((b) => {
        const on = value === b.id;
        return (
          <button key={b.id} type="button" onClick={(e) => { e.stopPropagation(); if (!on) onChange(b.id); }} aria-pressed={on} title={b.label}
            className={clsx("h-10 min-w-10 px-2 rounded-lg text-meta font-extrabold cursor-pointer flex items-center justify-center gap-1.5 transition-colors", on ? b.on : "text-muted hover:text-ink")}>
            <b.icon className="w-4 h-4 flex-shrink-0" />
            <span className={labels === "always" ? "" : "hidden md:inline"}>{b.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface DevicePanelProps {
  device: InstallDevice;
  siteName: string;
  projectName: string;
  tech: boolean;
  // EEST-053: technicians only; an admin already assigned stays shown as the current value.
  technicians: string[];
  subs: Subcontractor[];
  commItem?: CommissioningItem;
  ctl: CommissioningCtl;
  projectId: string;
  zoneId: string;
  uploading: boolean;
  // INT-27: what CAMS has now was read (differences already saved); the parent updates the device.
  onCamsSync: (now: CamsDeviceNow) => void;
  onStatus: (s: InstallStatus) => void;
  onAssign: (name: string) => void;
  onContractor: (subcontractorId: string) => void;
  onAsBuilt: () => void;
  onPhoto: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRemove: () => void;
  onClose: () => void;
}

// A device's details beside the list: status, assignee (and contractor, admins), as-built details,
// inventory unit, photos, In CAMS and notes, and removing it. Esc or the backdrop closes it.
export function DevicePanel(p: DevicePanelProps) {
  const { device } = p;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") p.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);
  const ab = device.asBuilt;
  // INT-27: a device sent to CAMS shows what CAMS has now (read when the panel opens).
  const [cams, setCams] = useState<{ state: "loading" | "ok" | "error"; now?: CamsDeviceNow }>({ state: "loading" });
  const onCamsSync = p.onCamsSync;
  useEffect(() => {
    if (!device.camsSentAt) return;
    let live = true;
    setCams({ state: "loading" });
    API.install.camsDevice(p.zoneId, device.id)
      .then((now) => { if (!live) return; setCams({ state: "ok", now }); if (now.updated?.length) onCamsSync(now); })
      .catch(() => { if (live) setCams({ state: "error" }); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, device.camsSentAt]);
  const fromCams = (field: string) => cams.now?.updated?.includes(field) ? <span className="ml-1.5 text-meta font-bold text-sky-300">Updated in CAMS</span> : null;
  const row = (label: string, value: React.ReactNode) => <div className="flex justify-between gap-3 text-body"><span className="text-muted">{label}</span><span className="text-fg text-right break-all">{value}</span></div>;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={p.onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <aside className="relative w-full sm:w-[440px] h-full overflow-y-auto flex flex-col" style={G.panel} onClick={(e) => e.stopPropagation()} aria-label="Device details">
        <div className="flex items-start gap-2 px-4 pt-4 pb-3" style={{ borderBottom: "1px solid rgba(var(--ink),0.08)" }}>
          <div className="flex-1 min-w-0">
            <p className="text-ink text-[16px] font-extrabold break-words">{device.name}</p>
            <p className="text-muted text-meta">{p.projectName} · {p.siteName}{device.location ? ` · ${device.location}` : ""}</p>
          </div>
          <button onClick={p.onClose} className="w-10 h-10 rounded-xl flex items-center justify-center text-muted hover:text-ink cursor-pointer flex-shrink-0" style={G.btn} aria-label="Close"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-5 flex-1">
          <section className="space-y-2">
            <p className="text-muted text-label font-extrabold uppercase tracking-widest">Status</p>
            <StatusButtons value={device.status} onChange={p.onStatus} labels="always" />
            {device.status === "failed" && <p className="text-rose-400 text-meta flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> Marked Failed earlier. Tap a status to change it.</p>}
          </section>
          <section className="space-y-2">
            <p className="text-muted text-label font-extrabold uppercase tracking-widest">Assigned to</p>
            <select value={device.assignee || ""} onChange={(e) => p.onAssign(e.target.value)} className="w-full h-10 rounded-xl px-2 text-body font-bold cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: device.assignee ? "var(--color-fg)" : "var(--color-muted)" }}>
              <option value="">Unassigned</option>
              {device.assignee && !p.technicians.includes(device.assignee) && <option value={device.assignee}>{device.assignee}</option>}
              {p.technicians.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            {!p.tech && p.subs.length > 0 && (
              <select value={device.subcontractorId || ""} onChange={(e) => p.onContractor(e.target.value)} className="w-full h-10 rounded-xl px-2 text-body font-bold cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: device.subcontractorId ? "var(--color-fg)" : "var(--color-muted)" }} title="Contractor (sees this device on the portal)">
                <option value="">No contractor</option>
                {p.subs.map((s) => <option key={s.id} value={s.id}>{s.contractorCompanyName || s.name}</option>)}
              </select>
            )}
          </section>
          {device.camsSentAt && (
            <section className="space-y-2">
              <p className="text-muted text-label font-extrabold uppercase tracking-widest">In CAMS</p>
              <div className="rounded-xl p-3 space-y-1.5" style={G.subtle}>
                {cams.state === "loading" ? <p className="text-muted text-body flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Loading from CAMS…</p>
                  : cams.state === "error" ? <p className="text-amber-400 text-body">Couldn't load from CAMS</p>
                  : cams.now?.removed ? <p className="text-amber-400 text-body font-bold">Removed in CAMS</p>
                  : !cams.now?.inCams ? <p className="text-muted text-body">Not in CAMS yet</p>
                  : <>
                    {row("Status", <>{cams.now.status || "—"}{fromCams("Status")}</>)}
                    {row("Site", <>{cams.now.site || "—"}{fromCams("Site")}</>)}
                    {!!cams.now.updated?.length && <p className="text-sky-300 text-meta font-bold">Updated in CAMS: {cams.now.updated.join(", ")} (saved here)</p>}
                  </>}
                {cams.state === "ok" && cams.now?.camsUrl && <a href={cams.now.camsUrl} target="_blank" rel="noopener noreferrer" className="text-c-link text-body font-bold hover:underline inline-flex items-center gap-1">Open in CAMS <ExternalLink className="w-3 h-3" /></a>}
              </div>
            </section>
          )}
          <section className="space-y-2">
            <p className="text-muted text-label font-extrabold uppercase tracking-widest">Details</p>
            <div className="rounded-xl p-3 space-y-1.5" style={G.subtle}>
              {row("Type", TYPE_LABEL[device.type] ?? device.type)}
              {device.model && row("Model", device.model)}
              {device.door && row(device.door.part === "controller" ? "Doors" : "Door", device.door.doors.length ? device.door.doors.join(", ") : <span className="text-amber-400">No door yet</span>)}
              {row("Serial", <>{ab?.serialNumber || "—"}{fromCams("Serial")}</>)}
              {row("MAC", <>{ab?.macAddress || "—"}{fromCams("MAC")}</>)}
              {row("IP", <>{ab?.ipAddress || "—"}{fromCams("IP")}</>)}
              {ab?.firmware && row("Firmware", ab.firmware)}
              {ab?.warrantyExpiry && row("Warranty until", ab.warrantyExpiry)}
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={p.onAsBuilt} className="h-10 px-3 rounded-xl text-body font-bold text-violet-300 cursor-pointer flex items-center gap-1.5" style={G.btn} title="Record serial, MAC, IP, firmware and warranty"><ClipboardList className="w-4 h-4" /> As-built details</button>
              {device.inventoryUnitId && <span className="h-10 px-3 rounded-xl text-body font-bold text-emerald-400 flex items-center gap-1.5" title="An inventory unit is installed as this device"><Package className="w-4 h-4" /> From inventory</span>}
              {device.noStockReserved && <span className="h-10 px-3 rounded-xl text-body font-bold text-amber-400 flex items-center gap-1.5" title="No inventory reserved to this project matched this device, so none was marked installed"><Package className="w-4 h-4" /> No stock reserved</span>}
            </div>
          </section>
          <section className="space-y-2">
            <p className="text-muted text-label font-extrabold uppercase tracking-widest">As-installed photos</p>
            {(device.installedPhotos || []).length > 0 && <div className="flex gap-2 flex-wrap">{device.installedPhotos!.map((ph, i) => <a key={i} href={fileHref(ph)} target="_blank" rel="noreferrer"><img src={fileHref(ph)} alt="" className="w-20 h-20 rounded-lg object-cover" style={{ border: "1px solid rgba(var(--ink),0.10)" }} /></a>)}</div>}
            <label className="h-10 px-3 rounded-xl text-body font-bold text-blue-400 cursor-pointer inline-flex items-center gap-1.5" style={G.btn}>
              {p.uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} {p.uploading ? "Uploading…" : "Add as-installed photo"}
              <input type="file" accept="image/*" className="hidden" onChange={p.onPhoto} disabled={p.uploading} />
            </label>
          </section>
          {p.commItem && (
            <section className="space-y-2">
              <p className="text-muted text-label font-extrabold uppercase tracking-widest">Photos and CAMS</p>
              <CommissioningControls ctl={p.ctl} projectId={p.projectId} item={p.commItem} />
            </section>
          )}
          {device.notes && (
            <section className="space-y-2">
              <p className="text-muted text-label font-extrabold uppercase tracking-widest">Notes</p>
              <p className="text-fg-2 text-body whitespace-pre-wrap">{device.notes}</p>
            </section>
          )}
        </div>
        <div className="p-4" style={{ borderTop: "1px solid rgba(var(--ink),0.08)" }}>
          <button onClick={p.onRemove} className="h-10 px-3 rounded-xl text-body font-bold text-rose-400 cursor-pointer flex items-center gap-1.5" style={G.btn}><Trash2 className="w-4 h-4" /> Remove device</button>
        </div>
      </aside>
    </div>
  );
}
