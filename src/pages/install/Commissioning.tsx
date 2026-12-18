import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Camera, Loader2, Plus } from "lucide-react";
import { API, fileHref, ApiError } from "../../api";
import { G } from "../../lib/constants";
import type { AsBuilt, CamsDetails, CommissioningItem, DoorInput } from "../../types";
import { cacheData, isNetworkError, readCachedData, submit } from "../../lib/offlineQueue";

// Commissioning on the Installation page (EEST-039; it was the project's Work › Commissioning tab).
// EEST-045: no Pass/Fail, notes, bulk Pass/Fail, follow-up prompt or report any more. What's kept:
// each device's photos and In CAMS status, as-built details through the commissioning route (the
// camera login and door details), and devices added by hand. Nothing here sends to CAMS: only Send to
// CAMS does, for Complete devices. The commissioning data and routes are left in place, unused.

const keyOf = (item: CommissioningItem) => item.deviceId || item.id;
const errorText = (err: unknown, fallback: string) => ((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || fallback;

export function useCommissioning() {
  const [items, setItems] = useState<Record<string, CommissioningItem[]>>({});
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

  const uploadPhoto = async (projectId: string, item: CommissioningItem, file: File) => {
    try {
      const result = await submit({ kind: "photo", label: "commissioning photo", projectId, file, fileName: file.name, path: `/commissioning/${projectId}/${keyOf(item)}` });
      const shown = result.fileUrl || URL.createObjectURL(file);
      put(projectId, (l) => l.map((x) => (x.id === item.id ? { ...x, photos: [...(x.photos || []), shown] } : x)));
      if (!result.queued) toast.success("Photo uploaded");
    } catch { toast.error("Upload failed"); }
  };

  // As-built details through the commissioning route: serial, MAC, IP, firmware, warranty, the
  // camera login and door-part details. A device already in CAMS gets them with the next Send to CAMS.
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

  return { items, load, uploadPhoto, saveAsBuilt, add };
}
export type CommissioningCtl = ReturnType<typeof useCommissioning>;

// One device's commissioning photos and In CAMS status (EEST-045: no Pass / Fail or notes).
export function CommissioningControls({ ctl, projectId, item }: { ctl: CommissioningCtl; projectId: string; item: CommissioningItem }) {
  const [uploading, setUploading] = useState(false);
  return (
    <div className="w-full space-y-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <label className="h-7 px-2 rounded-lg text-meta font-extrabold text-blue-400 cursor-pointer flex items-center gap-1" style={{ background: "rgba(59,130,246,0.12)" }} title="Commissioning photo">
          {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />} Photo
          <input type="file" accept="image/*" capture="environment" className="hidden" disabled={uploading} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUploading(true); await ctl.uploadPhoto(projectId, item, f); setUploading(false); e.target.value = ""; }} />
        </label>
        {item.camsSentAt && <span className="text-label font-extrabold px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300" title="Sent with Send to CAMS; press it again to send changed details">In CAMS</span>}
      </div>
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
