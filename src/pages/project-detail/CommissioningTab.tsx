import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Camera, CheckCircle2, ClipboardCheck, Clock, Loader2, Plus, X } from "lucide-react";
import { clsx } from "clsx";
import { API, downloadBlob, fileHref, ApiError } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { G } from "../../lib/constants";
import type { CommissioningItem, AsBuilt, CamsDetails, DoorInput } from "../../types";
import { cacheData, isNetworkError, readCachedData, submit } from "../../lib/offlineQueue";
import { AsBuiltModal } from "../../components/AsBuiltModal";

export function CommissioningTab({ projectId }: { projectId: string }) {
  const [checklist, setChecklist] = useState<CommissioningItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState("");
  const [newLocation, setNewLocation] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState<string | null>(null);
  const [selectedDevices, setSelectedDevices] = useState<Set<string>>(new Set());
  const [editingNotes, setEditingNotes] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        await API.commissioning.sync(projectId);
        const data = await API.commissioning.list(projectId);
        setChecklist(data);
        cacheData(`commissioning:${projectId}`, data);
      } catch (err) {
        // Offline: fall back to the last checklist loaded on this device.
        const cached = isNetworkError(err) ? readCachedData<CommissioningItem[]>(`commissioning:${projectId}`) : null;
        if (cached) { setChecklist(cached); toast.message("Offline — showing the last loaded checklist", { id: "offline-commissioning" }); }
        else setChecklist([]);
      } finally { setLoading(false); }
    };
    load();
  }, [projectId]);

  const handleAdd = async () => {
    if (!newDeviceName.trim()) return;
    try {
      const created = await API.commissioning.add(projectId, { deviceName: newDeviceName.trim(), location: newLocation.trim() || null, deviceId: crypto.randomUUID?.() });
      setChecklist(prev => [...prev, created]);
      setNewDeviceName(""); setNewLocation(""); setShowAdd(false);
      toast.success("Added");
    } catch { toast.error("Failed to add"); }
  };

  const handleUpdate = async (deviceId: string, status: "pass" | "fail") => {
    setChecklist(prev => prev.map(x => x.deviceId === deviceId ? { ...x, status } : x));
    submit({ kind: "request", label: "commissioning status", path: `/commissioning/${projectId}/${deviceId}`, method: "PATCH", body: { status } }).catch(() => toast.error("Failed to save commissioning status"));
    if (status === "fail") {
      submit({ kind: "request", label: "follow-up task", path: `/tasks/${projectId}`, method: "POST", body: { title: `${checklist.find(x => x.deviceId === deviceId)?.deviceName || "Device"} failed commissioning`, priority: "high", status: "todo" } }).catch(() => toast.error("Failed to create the follow-up task"));
    }
  };

  const handleBulkAction = async (status: "pass" | "fail") => {
    const ids = Array.from(selectedDevices);
    if (ids.length === 0) return;
    try {
      await API.commissioning.bulk(projectId, ids, status);
      setChecklist(prev => prev.map(x => ids.includes(x.deviceId || x.id) ? { ...x, status } : x));
      setSelectedDevices(new Set());
      toast.success(`Marked ${ids.length} devices as ${status}`);
    } catch { toast.error("Bulk update failed"); }
  };

  const handlePhotoUpload = async (deviceId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(deviceId);
    try {
      const result = await submit({ kind: "photo", label: "commissioning photo", projectId, file, fileName: file.name, path: `/commissioning/${projectId}/${deviceId}` });
      // A queued photo shows from this device until it syncs.
      const shown = result.fileUrl || URL.createObjectURL(file);
      setChecklist(prev => prev.map(x => x.deviceId === deviceId ? { ...x, photos: [...(x.photos || []), shown] } : x));
      if (!result.queued) toast.success("Photo uploaded");
    } catch { toast.error("Upload failed"); }
    setUploadingPhoto(null);
    e.target.value = "";
  };

  const [asBuiltFor, setAsBuiltFor] = useState<CommissioningItem | null>(null);
  const saveAsBuilt = async (item: CommissioningItem, asBuilt: AsBuilt, camsDetails?: Partial<CamsDetails>, door?: DoorInput) => {
    setAsBuiltFor(null);
    try {
      await submit({ kind: "request", label: "as-built details", path: `/commissioning/${projectId}/${item.deviceId}`, method: "PATCH", body: { asBuilt, ...(camsDetails ? { camsDetails } : {}), ...(door ? { door } : {}) } });
      setChecklist(prev => prev.map(x => x.id === item.id ? { ...x, asBuilt, ...(camsDetails && x.camsDetails ? { camsDetails: { ...x.camsDetails, ...camsDetails } as CamsDetails } : {}), ...(door && x.door ? { door: { part: door.part ?? x.door.part, doors: door.doors ?? x.door.doors } } : {}) } : x));
      // A new door or new door details show up for the zone's other devices too.
      if (door) API.commissioning.list(projectId).then((data) => { setChecklist(data); cacheData(`commissioning:${projectId}`, data); }).catch(() => {});
    } catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to save as-built details"); }
  };

  const handleSaveNote = async (deviceId: string) => {
    try { await submit({ kind: "request", label: "commissioning notes", path: `/commissioning/${projectId}/${deviceId}`, method: "PATCH", body: { notes: noteText } }); }
    catch { toast.error("Failed to save notes"); return; }
    setChecklist(prev => prev.map(x => x.deviceId === deviceId ? { ...x, notes: noteText } : x));
    setEditingNotes(null);
    setNoteText("");
    toast.success("Note saved");
  };

  const handleGenerateReport = async () => {
    try {
      const { blob, filename } = await API.commissioning.generateReport(projectId);
      downloadBlob(blob, filename);
      toast.success("Report generated");
    } catch { toast.error("Failed to generate report"); }
  };

  const toggleSelect = (deviceId: string) => {
    setSelectedDevices(prev => {
      const next = new Set(prev);
      next.has(deviceId) ? next.delete(deviceId) : next.add(deviceId);
      return next;
    });
  };

  if (loading) return <Skeleton className="h-48 rounded-2xl" />;

  return (
    <div className="space-y-3">
      {asBuiltFor && <AsBuiltModal deviceName={asBuiltFor.deviceName} value={asBuiltFor.asBuilt} camsKind={asBuiltFor.camsKind} camsDetails={asBuiltFor.camsDetails} door={asBuiltFor.door} zoneDoors={asBuiltFor.zoneDoors} onClose={() => setAsBuiltFor(null)} onSave={(v, d, dr) => saveAsBuilt(asBuiltFor, v, d, dr)} />}
      <div className="flex items-center justify-between">
        <p className="text-[#8b949e] text-body">{checklist.length} devices{selectedDevices.size > 0 && ` · ${selectedDevices.size} selected`}</p>
        <div className="flex gap-2">
          <button onClick={() => setShowAdd(!showAdd)} className="flex items-center gap-1 h-8 px-3 rounded-xl text-white text-body font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add</button>
          <button onClick={handleGenerateReport} className="flex items-center gap-1 h-8 px-3 rounded-xl text-white text-body font-extrabold cursor-pointer" style={{ background: "#10b981" }}><ClipboardCheck className="w-3 h-3" /> Handover Report</button>
        </div>
      </div>
      {selectedDevices.size > 0 && (
        <div className="flex gap-2 px-3 py-2 rounded-xl" style={G.subtle}>
          <button onClick={() => handleBulkAction("pass")} className="h-7 px-3 rounded-lg text-meta font-extrabold text-emerald-400 cursor-pointer" style={{ background: "rgba(16,185,129,0.12)" }}>Bulk Pass</button>
          <button onClick={() => handleBulkAction("fail")} className="h-7 px-3 rounded-lg text-meta font-extrabold text-rose-400 cursor-pointer" style={{ background: "rgba(244,63,94,0.12)" }}>Bulk Fail</button>
          <button onClick={() => setSelectedDevices(new Set())} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer" style={G.btn}>Clear</button>
        </div>
      )}
      {showAdd && (
        <div className="rounded-xl p-3 space-y-2" style={G.card}>
          <input value={newDeviceName} onChange={e => setNewDeviceName(e.target.value)} placeholder="Device name" className="w-full h-8 rounded-lg px-2 text-body text-white" style={G.input} />
          <input value={newLocation} onChange={e => setNewLocation(e.target.value)} placeholder="Location" className="w-full h-8 rounded-lg px-2 text-body text-white" style={G.input} />
          <button onClick={handleAdd} className="w-full h-8 rounded-lg text-white text-body font-extrabold cursor-pointer" style={{ background: "#10b981" }}>Save</button>
        </div>
      )}
      {checklist.length === 0 && !showAdd ? <EmptyState icon={ClipboardCheck} title="No commissioning data" description="Sync from Installation or add devices manually." action={{ label: "Sync Devices", onClick: async () => { await API.commissioning.sync(projectId); const data = await API.commissioning.list(projectId); setChecklist(data); toast.success("Synced"); } }} /> : checklist.map((item) => (
        <div key={item.id} className="rounded-xl p-3" style={G.card}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button onClick={() => toggleSelect(item.deviceId || item.id)} className={clsx("w-4 h-4 rounded border-2 flex items-center justify-center", selectedDevices.has(item.deviceId || item.id) ? "bg-blue-500 border-blue-500" : "border-[#484f58]")}>{selectedDevices.has(item.deviceId || item.id) && <CheckCircle2 className="w-2.5 h-2.5 text-white" />}</button>
              <div className={clsx("w-6 h-6 rounded-full flex items-center justify-center", item.status === "pass" ? "bg-emerald-500/20" : item.status === "fail" ? "bg-rose-500/20" : "bg-white/5")}>{item.status === "pass" ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : item.status === "fail" ? <X className="w-3.5 h-3.5 text-rose-400" /> : <Clock className="w-3.5 h-3.5 text-[#8b949e]" />}</div>
              <div><p className="text-white text-[14px] font-bold">{item.deviceName}{item.camsSentAt && <span className="ml-2 text-label font-extrabold px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 align-middle" title="Passing commissioning sends the device to CAMS; changes to its details update it there">In CAMS</span>}</p><p className="text-[#8b949e] text-meta">{item.location || ""}</p></div>
            </div>
            <div className="flex gap-1">
              <button onClick={() => handleUpdate(item.deviceId || item.id, "pass")} className="h-7 px-2 rounded-lg text-meta font-extrabold text-emerald-400 cursor-pointer" style={{ background: "rgba(16,185,129,0.12)" }}>Pass</button>
              <button onClick={() => handleUpdate(item.deviceId || item.id, "fail")} className="h-7 px-2 rounded-lg text-meta font-extrabold text-rose-400 cursor-pointer" style={{ background: "rgba(244,63,94,0.12)" }}>Fail</button>
              <label className="h-7 px-2 rounded-lg text-meta font-extrabold text-blue-400 cursor-pointer flex items-center gap-1" style={{ background: "rgba(59,130,246,0.12)" }}>{uploadingPhoto === (item.deviceId || item.id) ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />} Photo<input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handlePhotoUpload(item.deviceId || item.id, e)} disabled={uploadingPhoto === (item.deviceId || item.id)} /></label>
              {item.asBuilt && <button onClick={() => setAsBuiltFor(item)} className="h-7 px-2 rounded-lg text-meta font-extrabold text-violet-400 cursor-pointer" style={{ background: "rgba(139,92,246,0.12)" }} title={item.camsKind === "door" ? "Serial, MAC, IP, firmware, warranty and the door details CAMS needs" : item.camsKind === "camera" ? "Serial, MAC, IP, firmware, warranty and the camera login" : "Serial, MAC, IP, firmware and warranty"}>{item.asBuilt.serialNumber ? `S/N ${item.asBuilt.serialNumber}` : "As-built"}</button>}
              <button onClick={() => { setEditingNotes(editingNotes === (item.deviceId || item.id) ? null : (item.deviceId || item.id)); setNoteText(item.notes || ""); }} className="h-7 px-2 rounded-lg text-meta font-extrabold text-amber-400 cursor-pointer" style={{ background: "rgba(245,158,11,0.12)" }}>Note</button>
            </div>
          </div>
          {item.notes && editingNotes !== (item.deviceId || item.id) && <p className="text-[#8b949e] text-meta mt-2">{item.notes}</p>}
          {editingNotes === (item.deviceId || item.id) && (
            <div className="mt-2 space-y-2">
              <textarea value={noteText} onChange={e => setNoteText(e.target.value)} rows={2} placeholder="Notes…" className="w-full rounded-lg px-2 py-1.5 text-body text-white resize-none" style={G.input} />
              <div className="flex gap-2"><button onClick={() => handleSaveNote(item.deviceId || item.id)} className="h-7 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer" style={{ background: "#10b981" }}>Save</button><button onClick={() => setEditingNotes(null)} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer" style={G.btn}>Cancel</button></div>
            </div>
          )}
          {item.photos && item.photos.length > 0 && <div className="flex gap-2 mt-2 flex-wrap">{item.photos.map((p, i) => <img key={i} src={fileHref(p)} alt="" className="w-16 h-16 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.10)" }} />)}</div>}
        </div>
      ))}
    </div>
  );
}
