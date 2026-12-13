import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Download, FileDown, Loader2, MapPin, Package, Pencil, Plus, Search, Trash2, Upload } from "lucide-react";
import { API, downloadBlob, fileHref } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { InlineEditCell } from "../../components/InlineEditCell";
import { Skeleton } from "../../components/Skeleton";
import { ASSET_CATEGORY_LABELS, G } from "../../lib/constants";
import { ASSET_CATEGORIES, deviceCategoriesForAsset, installTypeFor } from "../../../server/src/lib/categories";
import { isTechRole, useAutoTutorial, useCurrency, useRole } from "../../lib/contexts";
import type { AssetCategory, CatalogDevice, InstallZone, ProjectAsset, SystemType, TutorialStep } from "../../types";
import { AddAssetModal, type AddAssetResult } from "./AddAssetModal";

// Device Library categories offered for each asset category, and each asset's install device type,
// come from the one category mapping shared with the server (server/src/lib/categories.ts).
export const CATALOG_CATEGORIES_FOR_ASSET: Record<AssetCategory, CatalogDevice["category"][]> = Object.fromEntries(
  (Object.keys(ASSET_CATEGORIES) as AssetCategory[]).map((c) => [c, deviceCategoriesForAsset(c)])
) as Record<AssetCategory, CatalogDevice["category"][]>;
export const INSTALL_DEVICE_TYPE_FOR_ASSET = (asset: ProjectAsset, storeDevices: CatalogDevice[]) =>
  installTypeFor(asset.category, storeDevices.find((d) => d.id === asset.deviceStoreRef)?.category);

export const DEFAULT_SYSTEM_FOR_ASSET: Record<AssetCategory, SystemType> = { camera: "VSS", "access-control": "EAC", "network-hardware": "VSS", "cable-wire": "VSS", intercom: "Intercom", software: "VSS", other: "VSS" };

export const ASSETS_TAB_STEPS: TutorialStep[] = [
  { target: "assets-add", title: "Add Asset", description: "Add from Inventory (stock we have, reserved to this project), from the Device Library (to be ordered), or manually — including cable runs." },
  { target: "assets-search", title: "Search & Filter", description: "Search by item, location, or purpose, or filter down to a single category." },
  { target: "assets-export", title: "Export", description: "Download the full equipment list as a CSV, or a branded Word equipment summary for the client." },
  { target: "assets-row", title: "Asset Rows", description: "Click any asset to edit it. Update its unit price inline, upload coverage photos, or delete it. Each row shows its Installation zone, and whether it's reserved from Inventory or still to be ordered." },
];

export function ProjectAssetsTab({ projectId, projectName, clientName }: { projectId: string; projectName: string; clientName: string }) {
  const { fmt } = useCurrency();
  const tech = isTechRole(useRole());
  useAutoTutorial("project-detail.assets", ASSETS_TAB_STEPS);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [storeDevices, setStoreDevices] = useState<CatalogDevice[]>([]);
  const [zones, setZones] = useState<InstallZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<AssetCategory | "all">("all");
  const [uploadingPhoto, setUploadingPhoto] = useState<string | null>(null);

  const [newZoneName, setNewZoneName] = useState("");
  // Removing an asset (or lowering it) that reserved stock asks whether the stock goes back (EEST-003).
  const [removing, setRemoving] = useState<ProjectAsset | null>(null);
  const [renamingZone, setRenamingZone] = useState<{ id: string; name: string } | null>(null);


  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [assetData, deviceData, zoneData] = await Promise.all([API.projectAssets.list(projectId), API.devices.list(), API.install.zones()]);
      setAssets(assetData);
      setStoreDevices(deviceData);
      setZones(zoneData.filter(z => z.projectId === projectId));
    } catch { setAssets([]); } finally { setLoading(false); }
  }, [projectId]);
  useEffect(() => { fetchAll(); }, [fetchAll]);
  const refreshZones = () => API.install.zones().then(z => setZones(z.filter(x => x.projectId === projectId))).catch(() => {});
  const showWarnings = (warnings?: string[]) => (warnings || []).forEach(w => toast.warning(w, { duration: 10000 }));

  const errorText = (err: unknown, fallback: string) => ((err as { body?: { error?: string } })?.body?.error) || fallback;
  const createZone = async (name: string): Promise<InstallZone | null> => {
    if (!name.trim()) return null;
    try {
      const zone = await API.install.createZone({ name: name.trim(), projectId });
      setZones(prev => [...prev, zone]);
      return zone;
    } catch (err) { toast.error(errorText(err, "Failed to add zone")); return null; }
  };
  const renameZone = async () => {
    if (!renamingZone || !renamingZone.name.trim()) return;
    try {
      await API.install.renameZone(renamingZone.id, renamingZone.name.trim());
      setZones(prev => prev.map(z => z.id === renamingZone.id ? { ...z, name: renamingZone.name.trim() } : z));
      setRenamingZone(null);
    } catch (err) { toast.error(errorText(err, "Failed to rename zone")); }
  };
  const moveZone = async (index: number, delta: number) => {
    const next = [...zones];
    const [moved] = next.splice(index, 1);
    next.splice(index + delta, 0, moved);
    setZones(next);
    try { await API.install.reorderZones(projectId, next.map(z => z.id)); } catch { toast.error("Failed to reorder zones"); refreshZones(); }
  };
  const deleteZone = async (zone: InstallZone) => {
    try {
      await API.install.deleteZone(zone.id);
      setZones(prev => prev.filter(z => z.id !== zone.id));
      setAssets(prev => prev.map(a => a.zoneId === zone.id ? { ...a, zoneId: undefined } : a));
    } catch (err) { toast.error(errorText(err, "Failed to delete zone")); }
  };
  // Assets with no zone go into the project's "Unassigned" zone, so the picker shows that as the blank choice.
  const pickableZones = zones.filter(z => z.name !== "Unassigned");

  const openAddForm = () => { setEditingAssetId(null); setShowForm(true); };
  const openEditForm = (asset: ProjectAsset) => { setEditingAssetId(asset.id); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditingAssetId(null); };
  const onAdded = (r: AddAssetResult & { edited?: ProjectAsset }) => {
    if (r.edited) setAssets(prev => prev.map(a => a.id === r.edited!.id ? { ...a, ...r.edited } : a));
    if (r.assets.length || r.edited) fetchAssets();
    showWarnings(r.warnings);
    refreshZones();
    if (!r.keepOpen) closeForm();
  };
  const fetchAssets = () => API.projectAssets.list(projectId).then(setAssets).catch(() => {});
  const takeStock = async (asset: ProjectAsset) => {
    const want = asset.quantity - (asset.linkedQuantity ?? 0);
    try { const r = await API.projectAssets.takeStock(projectId, asset.id, Math.min(want, asset.availableInStock ?? want)); toast.success(`${r.taken} reserved from Inventory`); fetchAssets(); }
    catch (err) { toast.error(errorText(err, "Couldn't take it from Inventory")); }
  };

  const handleDelete = async (asset: ProjectAsset, releaseStock = false) => {
    if ((asset.linkedQuantity ?? 0) > 0 && removing?.id !== asset.id) { setRemoving(asset); return; }
    setRemoving(null);
    try {
      const r = await API.projectAssets.delete(projectId, asset.id, releaseStock);
      setAssets(prev => prev.filter(a => a.id !== asset.id));
      toast.success("Asset removed");
      showWarnings(r?.warnings);
      refreshZones();
    } catch { toast.error("Failed to remove asset"); }
  };

  const handlePriceUpdate = async (asset: ProjectAsset, newPrice: number) => {
    try {
      let updated: ProjectAsset;
      if (asset.category === "cable-wire" && asset.cableSpec) {
        const cableSpec = { ...asset.cableSpec, costPerFt: newPrice };
        updated = await API.projectAssets.update(projectId, asset.id, { cableSpec });
      } else {
        updated = await API.projectAssets.update(projectId, asset.id, { unitCost: newPrice });
      }
      setAssets(prev => prev.map(a => a.id === asset.id ? updated : a));
      toast.success("Price updated");
    } catch { toast.error("Failed to update price"); }
  };

  const handlePhotoUpload = async (asset: ProjectAsset, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(asset.id);
    try {
      const result = await API.documents.upload(projectId, file, "photo");
      const photos = [...(asset.coveragePhotos || []), result.fileUrl];
      const updated = await API.projectAssets.update(projectId, asset.id, { coveragePhotos: photos });
      setAssets(prev => prev.map(a => a.id === asset.id ? updated : a));
      toast.success("Photo uploaded");
    } catch { toast.error("Upload failed"); }
    setUploadingPhoto(null);
    e.target.value = "";
  };

  const filtered = useMemo(() => {
    let result = assets;
    if (categoryFilter !== "all") result = result.filter(a => a.category === categoryFilter);
    if (search.trim()) { const q = search.toLowerCase(); result = result.filter(a => describeAsset(a, storeDevices).toLowerCase().includes(q) || a.location.toLowerCase().includes(q) || a.purpose.toLowerCase().includes(q)); }
    return result;
  }, [assets, storeDevices, categoryFilter, search]);

  const grouped = useMemo(() => {
    const map = new Map<AssetCategory, ProjectAsset[]>();
    filtered.forEach(a => { const list = map.get(a.category) || []; list.push(a); map.set(a.category, list); });
    return map;
  }, [filtered]);

  const exportRows = () => filtered.map(a => ({ category: ASSET_CATEGORY_LABELS[a.category], item: describeAsset(a, storeDevices), qty: a.quantity, location: a.location, purpose: a.purpose }));

  const exportCsv = () => {
    const rows = exportRows();
    const csv = ["Category,Item,Qty,Location,Purpose", ...rows.map(r => [r.category, r.item, r.qty, r.location, r.purpose].map(v => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${projectName.replace(/\s+/g, "-")}-equipment-list.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const exportEquipmentSummary = async () => {
    try {
      const { blob, filename } = await API.projectAssets.equipmentSummary(projectId);
      downloadBlob(blob, filename);
    } catch { toast.error("Failed to generate equipment summary"); }
  };


  if (loading) return <div className="space-y-3"><Skeleton className="h-10 w-48" /><Skeleton className="h-40 rounded-2xl" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <button data-tour="assets-add" onClick={openAddForm} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Add Asset</button>
        <div data-tour="assets-search" className="relative"><Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-[#484f58]" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search assets…" className="h-9 rounded-xl pl-7 pr-3 text-[13px] text-[#e6edf3] focus:outline-none w-48" style={G.input} /></div>
        <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value as AssetCategory | "all")} className="h-9 rounded-xl px-2 text-[13px] cursor-pointer" style={{ ...G.input, background: "#0d1117", color: "#e6edf3" }}>
          <option value="all">All Categories</option>
          {(Object.keys(ASSET_CATEGORY_LABELS) as AssetCategory[]).map(c => <option key={c} value={c}>{ASSET_CATEGORY_LABELS[c]}</option>)}
        </select>
        <div className="flex-1" />
        <span className="text-[#8b949e] text-[13px]">{filtered.length} assets</span>
        <div data-tour="assets-export" className="flex items-center gap-2">
          <button onClick={exportCsv} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-[#8b949e] hover:text-white text-[13px] font-bold cursor-pointer" style={G.btn}><Download className="w-3.5 h-3.5" /> CSV</button>
          <button onClick={exportEquipmentSummary} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-[#8b949e] hover:text-white text-[13px] font-bold cursor-pointer" style={G.btn}><FileDown className="w-3.5 h-3.5" /> Equipment Summary</button>
        </div>
      </div>

      <div className="rounded-2xl p-4" style={G.card}>
        <div className="flex items-center gap-2 mb-3"><MapPin className="w-3.5 h-3.5 text-blue-400" /><h3 className="text-white text-[14px] font-extrabold">Install Zones</h3><span className="text-[#8b949e] text-[12px]">Each asset unit becomes a device in its zone on the Installation page</span></div>
        <div className="space-y-1.5">
          {zones.map((zone, i) => (
            <div key={zone.id} className="flex items-center gap-2 rounded-xl px-3 py-1.5" style={G.subtle}>
              {renamingZone?.id === zone.id
                ? <input autoFocus value={renamingZone.name} onChange={e => setRenamingZone({ id: zone.id, name: e.target.value })} onKeyDown={e => { if (e.key === "Enter") renameZone(); if (e.key === "Escape") setRenamingZone(null); }} onBlur={renameZone} className="flex-1 h-7 rounded-lg px-2 text-[13px] text-white focus:outline-none" style={G.input} />
                : <span className="flex-1 text-white text-[13px] font-bold">{zone.name} <span className="text-[#8b949e] font-semibold">· {zone.devices.length} device{zone.devices.length === 1 ? "" : "s"}</span></span>}
              <button onClick={() => moveZone(i, -1)} disabled={i === 0} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer disabled:opacity-30 disabled:cursor-default" title="Move up"><ArrowUp className="w-3 h-3 text-[#8b949e]" /></button>
              <button onClick={() => moveZone(i, 1)} disabled={i === zones.length - 1} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer disabled:opacity-30 disabled:cursor-default" title="Move down"><ArrowDown className="w-3 h-3 text-[#8b949e]" /></button>
              <button onClick={() => setRenamingZone({ id: zone.id, name: zone.name })} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer" title="Rename"><Pencil className="w-3 h-3 text-[#8b949e]" /></button>
              <button onClick={() => deleteZone(zone)} disabled={zone.devices.length > 0} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer disabled:opacity-30 disabled:cursor-default" title={zone.devices.length > 0 ? "Only an empty zone can be deleted" : "Delete zone"}><Trash2 className="w-3 h-3 text-rose-400" /></button>
            </div>
          ))}
          <form onSubmit={async e => { e.preventDefault(); if (await createZone(newZoneName)) setNewZoneName(""); }} className="flex items-center gap-2 pt-1">
            <input value={newZoneName} onChange={e => setNewZoneName(e.target.value)} placeholder="New zone, e.g. Main Lobby" className="flex-1 h-8 rounded-lg px-2 text-[13px] text-white focus:outline-none" style={G.input} />
            <button type="submit" disabled={!newZoneName.trim()} className="flex items-center gap-1 h-8 px-3 rounded-lg text-white text-[12px] font-extrabold cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add Zone</button>
          </form>
        </div>
      </div>

      {showForm && <AddAssetModal projectId={projectId} tech={tech} devices={storeDevices} zones={pickableZones} createZone={createZone} editing={editingAssetId ? assets.find(a => a.id === editingAssetId) ?? null : null} onDone={onAdded} onClose={closeForm} />}
      {removing && (
        <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={() => setRemoving(null)}>
          <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
          <div onClick={e => e.stopPropagation()} className="relative z-10 w-full max-w-[420px] rounded-2xl p-6 space-y-3" style={G.liquidGlass}>
            <h3 className="text-white text-[16px] font-extrabold">Return the reserved stock to storage?</h3>
            <p className="text-[#a3acb9] text-[14px]">{describeAsset(removing, storeDevices)} has {removing.linkedQuantity} reserved from Inventory. Removing the asset can put it back in storage, or keep it reserved for this project.</p>
            <div className="flex flex-col gap-2 pt-1">
              <button onClick={() => handleDelete(removing, true)} className="h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}>Remove and return to storage</button>
              <button onClick={() => handleDelete(removing, false)} className="h-10 rounded-xl text-white text-[14px] font-bold cursor-pointer" style={G.btn}>Remove, keep it reserved for the project</button>
              <button onClick={() => setRemoving(null)} className="h-10 rounded-xl text-[#a3acb9] text-[14px] font-bold cursor-pointer">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState icon={Package} title="No assets yet" description="Add cameras, access control, network hardware, or cable runs to this project." action={{ label: "Add Asset", onClick: openAddForm }} />
      ) : (
        Array.from(grouped.entries()).map(([cat, items]) => (
          <div key={cat} className="rounded-2xl overflow-hidden" style={G.card}>
            <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}><h3 className="text-white text-[14px] font-extrabold">{ASSET_CATEGORY_LABELS[cat]}</h3><span className="text-[#8b949e] text-[12px]">({items.length})</span></div>
            <div className="divide-y" style={{ borderColor: "rgba(255,255,255,0.04)" }}>
              {items.map(asset => (
                <div key={asset.id} data-tour="assets-row" onClick={() => openEditForm(asset)} className="px-4 py-3 flex items-start justify-between gap-3 cursor-pointer hover:bg-white/[0.02]" title="Click to edit asset">
                  <div className="flex-1 min-w-0">
                    <p className="text-white text-[13px] font-bold">{describeAsset(asset, storeDevices)} <span className="text-[#8b949e] font-semibold">×{asset.quantity}</span></p>
                    <p className="text-[#8b949e] text-[12px] mt-0.5">{asset.location || "No location set"}{asset.purpose ? ` · ${asset.purpose}` : ""}</p>
                    {(asset.linkedQuantity ?? 0) > 0 && <p className="text-emerald-400 text-[12px] font-bold mt-0.5">{asset.linkedQuantity === asset.quantity ? "Reserved from Inventory" : `${asset.linkedQuantity} of ${asset.quantity} reserved from Inventory`}</p>}
                    {asset.deviceStoreRef && (asset.linkedQuantity ?? 0) < asset.quantity && (
                      <p className="text-[12px] mt-0.5 flex items-center gap-2 flex-wrap" onClick={e => e.stopPropagation()}>
                        <span className="text-amber-300 font-bold">Not in stock</span>
                        {(asset.availableInStock ?? 0) > 0 && <span className="text-[#a3acb9]">{asset.availableInStock} available in Inventory</span>}
                        {!tech && (asset.availableInStock ?? 0) > 0 && <button onClick={() => takeStock(asset)} className="text-blue-400 font-bold hover:underline cursor-pointer">Take {Math.min(asset.quantity - (asset.linkedQuantity ?? 0), asset.availableInStock ?? 0)} from Inventory</button>}
                      </p>
                    )}
                    {!tech && (
                      <div className="flex items-center gap-1.5 mt-1.5" onClick={e => e.stopPropagation()}>
                        <span className="text-[#484f58] text-[11px] font-extrabold uppercase tracking-widest">Unit Price</span>
                        <InlineEditCell type="number" value={assetUnitCost(asset, storeDevices)} onChange={(val) => handlePriceUpdate(asset, parseFloat(val) || 0)} />
                        <span className="text-[#484f58] text-[11px]">· Total {fmt(assetUnitCost(asset, storeDevices) * asset.quantity)}</span>
                      </div>
                    )}
                    {INSTALL_DEVICE_TYPE_FOR_ASSET(asset, storeDevices) && <p className="text-[#484f58] text-[11px] mt-0.5">Zone: {(asset.zoneId && zones.find(z => z.id === asset.zoneId)?.name) || "Unassigned"} · {asset.quantity} install device{asset.quantity === 1 ? "" : "s"}</p>}
                    {asset.notes && <p className="text-[#484f58] text-[11px] mt-0.5 italic">{asset.notes}</p>}
                    {asset.category === "camera" && asset.coveragePhotos && asset.coveragePhotos.length > 0 && (
                      <div className="flex gap-2 mt-2 flex-wrap">
                        {asset.coveragePhotos.map((p, i) => (
                          <div key={i} className="relative group/photo">
                            <img src={fileHref(p)} alt="" className="w-14 h-14 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.10)" }} />
                            <img src={fileHref(p)} alt="" className="hidden group-hover/photo:block absolute z-50 pointer-events-none rounded-xl object-cover" style={{ bottom: "calc(100% + 8px)", left: 0, width: "220px", height: "220px", border: "2px solid rgba(255,255,255,0.20)", boxShadow: "0 12px 40px rgba(0,0,0,0.6)" }} />
                          </div>
                        ))}
                      </div>
                    )}
                    {asset.category === "camera" && <label onClick={e => e.stopPropagation()} className="inline-flex items-center gap-1 mt-2 text-[11px] text-blue-400 cursor-pointer">{uploadingPhoto === asset.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />} {uploadingPhoto === asset.id ? "Uploading…" : "Add coverage photo"}<input type="file" accept="image/*" className="hidden" onChange={e => handlePhotoUpload(asset, e)} disabled={uploadingPhoto === asset.id} /></label>}
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); handleDelete(asset); }} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer flex-shrink-0"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export function describeAsset(asset: ProjectAsset, storeDevices: CatalogDevice[]): string {
  const sd = asset.deviceStoreRef ? storeDevices.find(d => d.id === asset.deviceStoreRef) : null;
  if (sd) return `${sd.manufacturer} ${sd.model}`.trim();
  if (asset.cableSpec) return `${asset.cableSpec.cableType}${asset.cableSpec.runDescription ? " — " + asset.cableSpec.runDescription : ""}`;
  return asset.description || asset.purpose || asset.category;
}

export function assetUnitCost(asset: ProjectAsset, storeDevices: CatalogDevice[]): number {
  if (asset.category === "cable-wire") {
    if (asset.cableSpec?.costPerFt && asset.cableSpec.lengthFt) return asset.cableSpec.costPerFt * asset.cableSpec.lengthFt;
    return 0;
  }
  if (asset.unitCost !== undefined && asset.unitCost !== null) return asset.unitCost;
  const sd = asset.deviceStoreRef ? storeDevices.find(d => d.id === asset.deviceStoreRef) : null;
  if (sd?.price) return sd.price;
  return 0;
}
