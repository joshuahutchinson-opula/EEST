import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Camera, CheckCircle2, ClipboardCheck, Clock, Loader2, Plus, X } from "lucide-react";
import { clsx } from "clsx";
import { API, downloadBlob, fileHref, ApiError } from "../../api";
import { G } from "../../lib/constants";
import type { AsBuilt, CamsDetails, CommissioningItem, DoorInput } from "../../types";
import { cacheData, isNetworkError, readCachedData, submit } from "../../lib/offlineQueue";

// Commissioning on the Installation page (EEST-039; it was the project's Work › Commissioning tab).
// Each device gets Pass/Fail with a note, its photos and the In CAMS status; a project gets bulk
// Pass/Fail, devices added by hand and the commissioning report. Same server routes as before:
// passing a device still queues it to CAMS.

const keyOf = (item: CommissioningItem) => item.deviceId || item.id;
const errorText = (err: unknown, fallback: string) => ((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || fallback;

export function useCommissioning() {
  const [items, setItems] = useState<Record<string, CommissioningItem[]>>({});
  const [selected, setSelected] = useState<Record<string, Set<string>>>({});
  const put = (projectId: string, fn: (list: CommissioningItem[]) => CommissioningItem[]) => setItems((all) => ({ ...all, [projectId]: fn(all[projectId] ?? []) }));

  // Devices from the install tracker join the checklist on their own (the old Sync devices button).
  const load = useCallback(async (projectId: string) => {
    try {
      await API.commissioning.sync(projectId);
      const data = await API.commissioning.list(projectId);
      setItems((all) => ({ ...all, [projectId]: data }));
      cacheData(`commissioning:${projectId}`, data);
    } catch (err) {
      const cached = isNetworkError(err) ? readCachedData<CommissioningItem[]>(`commissioning:${projectId}`) : null;
      if (cached) setItems((all) => ({ ...all, [projectId]: cached }));
    }
  }, []);

  const setStatus = (projectId: string, item: CommissioningItem, status: "pass" | "fail") => {
    put(projectId, (l) => l.map((x) => (x.id === item.id ? { ...x, status } : x)));
    submit({ kind: "request", label: "commissioning status", path: `/commissioning/${projectId}/${keyOf(item)}`, method: "PATCH", body: { status } }).catch(() => toast.error("Failed to save commissioning status"));
    if (status === "fail") {
      const title = `${item.deviceName || "Device"} failed commissioning`;
      toast(`${item.deviceName || "Device"} failed`, {
        duration: 10000,
        action: { label: "Create follow-up task", onClick: () => { submit({ kind: "request", label: "follow-up task", path: `/tasks/${projectId}`, method: "POST", body: { title, priority: "high", status: "todo" } }).then(() => toast.success("Follow-up task added")).catch(() => toast.error("Failed to create the follow-up task")); } },
      });
    }
  };

  const bulk = async (projectId: string, status: "pass" | "fail") => {
    const ids = [...(selected[projectId] ?? [])];
    if (!ids.length) return;
    try {
      await API.commissioning.bulk(projectId, ids, status);
      put(projectId, (l) => l.map((x) => (ids.includes(keyOf(x)) ? { ...x, status } : x)));
      setSelected((s) => ({ ...s, [projectId]: new Set() }));
      toast.success(`Marked ${ids.length} devices as ${status}`);
    } catch { toast.error("Bulk update failed"); }
  };

  const toggle = (projectId: string, key: string) => setSelected((s) => {
    const next = new Set(s[projectId] ?? []);
    if (next.has(key)) next.delete(key); else next.add(key);
    return { ...s, [projectId]: next };
  });
  const clear = (projectId: string) => setSelected((s) => ({ ...s, [projectId]: new Set() }));

  const saveNote = async (projectId: string, item: CommissioningItem, notes: string) => {
    try { await submit({ kind: "request", label: "commissioning notes", path: `/commissioning/${projectId}/${keyOf(item)}`, method: "PATCH", body: { notes } }); }
    catch { toast.error("Failed to save notes"); return false; }
    put(projectId, (l) => l.map((x) => (x.id === item.id ? { ...x, notes } : x)));
    toast.success("Note saved");
    return true;
  };

  const uploadPhoto = async (projectId: string, item: CommissioningItem, file: File) => {
    try {
      const result = await submit({ kind: "photo", label: "commissioning photo", projectId, file, fileName: file.name, path: `/commissioning/${projectId}/${keyOf(item)}` });
      const shown = result.fileUrl || URL.createObjectURL(file);
      put(projectId, (l) => l.map((x) => (x.id === item.id ? { ...x, photos: [...(x.photos || []), shown] } : x)));
      if (!result.queued) toast.success("Photo uploaded");
    } catch { toast.error("Upload failed"); }
  };

  // As-built details through the commissioning route: serial, MAC, IP, firmware, warranty, the
  // camera login and door-part details; devices already in CAMS are updated there.
  const saveAsBuilt = async (projectId: string, item: CommissioningItem, asBuilt: AsBuilt, camsDetails?: Partial<CamsDetails>, door?: DoorInput) => {
    try {
      await submit({ kind: "request", label: "as-built details", path: `/commissioning/${projectId}/${keyOf(item)}`, method: "PATCH", body: { asBuilt, ...(camsDetails ? { camsDetails } : {}), ...(door ? { door } : {}) } });
      put(projectId, (l) => l.map((x) => (x.id === item.id ? { ...x, asBuilt, ...(camsDetails && x.camsDetails ? { camsDetails: { ...x.camsDetails, ...camsDetails } as CamsDetails } : {}), ...(door && x.door ? { door: { part: door.part ?? x.door.part, doors: door.doors ?? x.door.doors } } : {}) } : x)));
      if (door) load(projectId);
      return true;
    } catch (err) { toast.error(errorText(err, "Failed to save as-built details")); return false; }
  };

  const add = async (projectId: string, deviceName: string, location: string) => {
    try {
      const created = await API.commissioning.add(projectId, { deviceName, location: location || null, deviceId: crypto.randomUUID?.() });
      put(projectId, (l) => [...l, created]);
      toast.success("Added");
      return true;
    } catch (err) { toast.error(errorText(err, "Failed to add")); return false; }
  };

  const report = async (projectId: string) => {
    try {
      const { blob, filename } = await API.commissioning.generateReport(projectId);
      downloadBlob(blob, filename);
      toast.success("Report generated");
    } catch { toast.error("Failed to generate report"); }
  };

  return { items, selected, load, setStatus, bulk, toggle, clear, saveNote, uploadPhoto, saveAsBuilt, add, report };
}
export type CommissioningCtl = ReturnType<typeof useCommissioning>;

// Report and bulk Pass/Fail for a project, in its header.
export function ReportButton({ ctl, projectId }: { ctl: CommissioningCtl; projectId: string }) {
  return <button onClick={() => ctl.report(projectId)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-extrabold text-white cursor-pointer flex-shrink-0" style={{ background: "#10b981" }} title="Download this project's commissioning report"><ClipboardCheck className="w-3 h-3" /> Commissioning report</button>;
}
export function BulkBar({ ctl, projectId }: { ctl: CommissioningCtl; projectId: string }) {
  const n = ctl.selected[projectId]?.size ?? 0;
  if (!n) return null;
  return (
    <div className="flex items-center gap-2 px-4 py-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
      <span className="text-white text-meta font-bold">{n} selected</span>
      <button onClick={() => ctl.bulk(projectId, "pass")} className="h-7 px-3 rounded-lg text-meta font-extrabold text-emerald-400 cursor-pointer" style={{ background: "rgba(16,185,129,0.12)" }}>Bulk Pass</button>
      <button onClick={() => ctl.bulk(projectId, "fail")} className="h-7 px-3 rounded-lg text-meta font-extrabold text-rose-400 cursor-pointer" style={{ background: "rgba(244,63,94,0.12)" }}>Bulk Fail</button>
      <button onClick={() => ctl.clear(projectId)} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer text-[#e6edf3]" style={G.btn}>Clear</button>
    </div>
  );
}

// One device's commissioning: select, status, Pass / Fail, Note, photo, In CAMS; the note and
// photos underneath.
export function CommissioningControls({ ctl, projectId, item }: { ctl: CommissioningCtl; projectId: string; item: CommissioningItem }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const key = keyOf(item);
  const picked = ctl.selected[projectId]?.has(key) ?? false;
  return (
    <div className="w-full space-y-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <button title="Select for bulk Pass / Fail" onClick={() => ctl.toggle(projectId, key)} className={clsx("w-4 h-4 rounded border-2 flex items-center justify-center cursor-pointer", picked ? "bg-blue-500 border-blue-500" : "border-[#484f58]")}>{picked && <CheckCircle2 className="w-2.5 h-2.5 text-white" />}</button>
        <span title={`Commissioning: ${item.status === "pass" ? "passed" : item.status === "fail" ? "failed" : "not checked yet"}`} className={clsx("w-6 h-6 rounded-full flex items-center justify-center", item.status === "pass" ? "bg-emerald-500/20" : item.status === "fail" ? "bg-rose-500/20" : "bg-white/5")}>{item.status === "pass" ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : item.status === "fail" ? <X className="w-3.5 h-3.5 text-rose-400" /> : <Clock className="w-3.5 h-3.5 text-[#8b949e]" />}</span>
        <button onClick={() => ctl.setStatus(projectId, item, "pass")} className="h-7 px-2 rounded-lg text-meta font-extrabold text-emerald-400 cursor-pointer" style={{ background: "rgba(16,185,129,0.12)" }}>Pass</button>
        <button onClick={() => ctl.setStatus(projectId, item, "fail")} className="h-7 px-2 rounded-lg text-meta font-extrabold text-rose-400 cursor-pointer" style={{ background: "rgba(244,63,94,0.12)" }}>Fail</button>
        <button onClick={() => { setEditing(!editing); setText(item.notes || ""); }} className="h-7 px-2 rounded-lg text-meta font-extrabold text-amber-400 cursor-pointer" style={{ background: "rgba(245,158,11,0.12)" }}>Note</button>
        <label className="h-7 px-2 rounded-lg text-meta font-extrabold text-blue-400 cursor-pointer flex items-center gap-1" style={{ background: "rgba(59,130,246,0.12)" }} title="Commissioning photo">
          {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />} Photo
          <input type="file" accept="image/*" capture="environment" className="hidden" disabled={uploading} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUploading(true); await ctl.uploadPhoto(projectId, item, f); setUploading(false); e.target.value = ""; }} />
        </label>
        {item.camsSentAt && <span className="text-label font-extrabold px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300" title="Passing commissioning sends the device to CAMS; changes to its details update it there">In CAMS</span>}
      </div>
      {item.notes && !editing && <p className="text-[#8b949e] text-meta">{item.notes}</p>}
      {editing && (
        <div className="space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Notes…" className="w-full rounded-lg px-2 py-1.5 text-body text-white resize-none" style={G.input} />
          <div className="flex gap-2">
            <button onClick={async () => { if (await ctl.saveNote(projectId, item, text)) setEditing(false); }} className="h-7 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer" style={{ background: "#10b981" }}>Save</button>
            <button onClick={() => setEditing(false)} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer text-[#e6edf3]" style={G.btn}>Cancel</button>
          </div>
        </div>
      )}
      {item.photos && item.photos.length > 0 && <div className="flex gap-2 flex-wrap">{item.photos.map((p, i) => <img key={i} src={fileHref(p)} alt="" title="Commissioning photo" className="w-12 h-12 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.10)" }} />)}</div>}
    </div>
  );
}

// Devices added to the commissioning checklist by hand (not from the install tracker), and adding one.
export function HandAddedDevices({ ctl, projectId, items, onAsBuilt }: { ctl: CommissioningCtl; projectId: string; items: CommissioningItem[]; onAsBuilt: (item: CommissioningItem) => void }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  return (
    <div>
      <div className="flex items-center gap-2 px-4 py-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
        <span className="flex-1 text-[#c9d1d9] text-label font-extrabold uppercase tracking-widest">Added by hand <span className="text-[#8b949e] normal-case tracking-normal font-semibold">· {items.length} device{items.length === 1 ? "" : "s"}</span></span>
        <button onClick={() => setAdding(!adding)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-bold text-[#e6edf3] cursor-pointer" style={G.btn}><Plus className="w-3 h-3" /> Add device</button>
      </div>
      {adding && (
        <div className="px-4 py-3 flex flex-wrap gap-2" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Device name" className="flex-1 min-w-[160px] h-8 rounded-lg px-2 text-body text-white" style={G.input} />
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Location" className="flex-1 min-w-[140px] h-8 rounded-lg px-2 text-body text-white" style={G.input} />
          <button onClick={async () => { if (!name.trim()) return; if (await ctl.add(projectId, name.trim(), location.trim())) { setName(""); setLocation(""); setAdding(false); } }} className="h-8 px-3 rounded-lg text-white text-body font-extrabold cursor-pointer" style={{ background: "#10b981" }}>Save</button>
        </div>
      )}
      {items.map((item) => (
        <div key={item.id} className="px-4 py-3 space-y-2" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0"><p className="text-white text-body font-bold truncate">{item.deviceName}</p>{item.location && <p className="text-[#8b949e] text-meta">{item.location}</p>}</div>
            {item.asBuilt && <button onClick={() => onAsBuilt(item)} className="text-meta text-violet-400 cursor-pointer">{item.asBuilt.serialNumber ? `S/N ${item.asBuilt.serialNumber}` : "As-built details"}</button>}
          </div>
          <CommissioningControls ctl={ctl} projectId={projectId} item={item} />
        </div>
      ))}
    </div>
  );
}
