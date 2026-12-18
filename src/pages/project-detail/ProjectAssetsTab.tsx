import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Download, ExternalLink, FileDown, Loader2, MapPin, Package, PackageCheck, Pencil, Plus, Search, ShoppingCart, Trash2, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { API, downloadBlob, fileHref } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { InlineEditCell } from "../../components/InlineEditCell";
import { Skeleton } from "../../components/Skeleton";
import { OrderCard, OrderFormModal, Overlay, STAGE_COLOR } from "../../components/Procurement";
import { ASSET_CATEGORY_LABELS, G } from "../../lib/constants";
import { ASSET_CATEGORIES, deviceCategoriesForAsset, installTypeFor } from "../../../server/src/lib/categories";
import { PO_STAGE_LABELS } from "../../../server/src/lib/procurementMath";
import { isTechRole, useAutoTutorial, useCurrency, useRole } from "../../lib/contexts";
import { fmtDay } from "../../lib/utils";
import { actionLabel } from "../inventory/shared";
import type { AssetCategory, CatalogDevice, EquipmentList, EquipmentRow, EquipmentStatus, InstallZone, InventoryTransaction, ProjectAsset, PurchaseOrder, PurchaseOrderItem, SystemType, TutorialStep } from "../../types";
import { AddAssetModal, type AddAssetResult } from "./AddAssetModal";
import { ReserveModal } from "./ProjectInventoryTab";

// Device Library categories offered for each asset category, and each asset's install device type,
// come from the one category mapping shared with the server (server/src/lib/categories.ts).
export const CATALOG_CATEGORIES_FOR_ASSET: Record<AssetCategory, CatalogDevice["category"][]> = Object.fromEntries(
  (Object.keys(ASSET_CATEGORIES) as AssetCategory[]).map((c) => [c, deviceCategoriesForAsset(c)])
) as Record<AssetCategory, CatalogDevice["category"][]>;
export const INSTALL_DEVICE_TYPE_FOR_ASSET = (asset: ProjectAsset, storeDevices: CatalogDevice[]) =>
  installTypeFor(asset.category, storeDevices.find((d) => d.id === asset.deviceStoreRef)?.category);

export const DEFAULT_SYSTEM_FOR_ASSET: Record<AssetCategory, SystemType> = { camera: "VSS", "access-control": "EAC", "network-hardware": "VSS", "cable-wire": "VSS", intercom: "Intercom", software: "VSS", other: "VSS" };

export const ASSETS_TAB_STEPS: TutorialStep[] = [
  { target: "assets-add", title: "Add", description: "Add from Inventory (stock we have, reserved to this project), from the Device Library (to be ordered), or manually — including cable runs." },
  { target: "assets-summary", title: "Equipment Status", description: "One row per item: how many are needed, in stock for the project, on order (with the order's step and expected date) and installed. The chips filter the list: Need to order, On order, Ready (stock and installed cover what's needed) and Installed." },
  { target: "assets-row", title: "Rows", description: "Reserve from stock takes what's still needed from Inventory; Order (admins) starts a new order with the item and missing quantity filled in; View order opens it. Click a row for its install devices, its orders with their timeline and its inventory log. Ordered items and reserved stock that match no row are listed at the bottom." },
  { target: "assets-export", title: "Export", description: "Download the full equipment list as a CSV, or a branded Word equipment summary for the client." },
];

const STATUS_META: Record<EquipmentStatus, { label: string; color: string; bg: string }> = {
  need: { label: "Need to order", color: "#fbbf24", bg: "rgba(245,158,11,0.14)" },
  on_order: { label: "On order", color: "#60a5fa", bg: "rgba(59,130,246,0.14)" },
  ready: { label: "Ready", color: "#34d399", bg: "rgba(16,185,129,0.14)" },
  installed: { label: "Installed", color: "#2dd4bf", bg: "rgba(20,184,166,0.16)" },
};
const FILTERS: ("all" | EquipmentStatus)[] = ["all", "need", "on_order", "ready", "installed"];
const DEVICE_STATUS: Record<string, string> = { complete: "Complete", "in-progress": "In progress", failed: "Failed", pending: "Pending" };

// A project's Equipment (EEST-040): one list for what the project needs, what's in stock for it,
// on order and installed. It replaced the Assets, Inventory and Procurement sub-tabs.
export function ProjectAssetsTab({ projectId, projectName }: { projectId: string; projectName: string; clientName?: string }) {
  const { fmt } = useCurrency();
  const tech = isTechRole(useRole());
  useAutoTutorial("project-detail.assets", ASSETS_TAB_STEPS);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [equipment, setEquipment] = useState<EquipmentList>({ rows: [], otherOrdered: [], otherReserved: [] });
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [storeDevices, setStoreDevices] = useState<CatalogDevice[]>([]);
  // INT-12: the project's sites (each an install zone tied to a client site), and the client's sites.
  const [zones, setZones] = useState<InstallZone[]>([]);
  const [clientSites, setClientSites] = useState<{ id: string; name: string }[]>([]);
  const [siteToAdd, setSiteToAdd] = useState("");
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | EquipmentStatus>("all");
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [newZoneName, setNewZoneName] = useState("");
  // Removing an asset (or lowering it) that reserved stock asks whether the stock goes back (EEST-003).
  const [removing, setRemoving] = useState<ProjectAsset | null>(null);
  const [renamingZone, setRenamingZone] = useState<{ id: string; name: string } | null>(null);
  const [ordering, setOrdering] = useState<PurchaseOrderItem[] | null>(null);
  const [viewOrders, setViewOrders] = useState<string[] | null>(null);
  const [reserving, setReserving] = useState(false);

  const fetchNumbers = useCallback(() => Promise.all([
    API.projectAssets.list(projectId).then(setAssets),
    API.projectAssets.equipment(projectId).then(setEquipment),
    API.procurement.forProject(projectId).then(setOrders),
  ]).catch(() => toast.error("Couldn't load the equipment list")), [projectId]);
  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [deviceData, zoneData] = await Promise.all([API.devices.list(), API.install.zones(), fetchNumbers()]);
      API.install.clientSites(projectId).then(setClientSites).catch(() => setClientSites([]));
      setStoreDevices(deviceData);
      setZones(zoneData.filter(z => z.projectId === projectId));
    } catch { /* fetchNumbers says so */ } finally { setLoading(false); }
  }, [projectId, fetchNumbers]);
  useEffect(() => { fetchAll(); }, [fetchAll]);
  const refreshZones = () => API.install.zones().then(z => setZones(z.filter(x => x.projectId === projectId))).catch(() => {});
  const showWarnings = (warnings?: string[]) => (warnings || []).forEach(w => toast.warning(w, { duration: 10000 }));

  const errorText = (err: unknown, fallback: string) => ((err as { body?: { error?: string } })?.body?.error) || fallback;
  // Adds one of the client's sites to the project (siteId), or the client's site by name (a new
  // client site, and so a new site in CAMS, when the client has none by that name).
  const createZone = async (input: { siteId?: string; name?: string }): Promise<InstallZone | null> => {
    if (!input.siteId && !input.name?.trim()) return null;
    try {
      const zone = await API.install.createZone({ ...(input.siteId ? { siteId: input.siteId } : { name: input.name!.trim() }), projectId });
      setZones(prev => prev.some(z => z.id === zone.id) ? prev : [...prev, zone]);
      if (zone.siteId && !clientSites.some(c => c.id === zone.siteId)) setClientSites(prev => [...prev, { id: zone.siteId!, name: zone.name }].sort((a, b) => a.name.localeCompare(b.name)));
      return zone;
    } catch (err) { toast.error(errorText(err, "Failed to add the site")); return null; }
  };
  const renameZone = async () => {
    if (!renamingZone || !renamingZone.name.trim()) return;
    try {
      await API.install.renameZone(renamingZone.id, renamingZone.name.trim());
      setZones(prev => prev.map(z => z.id === renamingZone.id ? { ...z, name: renamingZone.name.trim() } : z));
      setRenamingZone(null);
    } catch (err) { toast.error(errorText(err, "Failed to rename the site")); }
  };
  const moveZone = async (index: number, delta: number) => {
    const next = [...zones];
    const [moved] = next.splice(index, 1);
    next.splice(index + delta, 0, moved);
    setZones(next);
    try { await API.install.reorderZones(projectId, next.map(z => z.id)); } catch { toast.error("Failed to reorder sites"); refreshZones(); }
  };
  const deleteZone = async (zone: InstallZone) => {
    try {
      await API.install.deleteZone(zone.id);
      setZones(prev => prev.filter(z => z.id !== zone.id));
      setAssets(prev => prev.map(a => a.zoneId === zone.id ? { ...a, zoneId: undefined } : a));
    } catch (err) { toast.error(errorText(err, "Failed to remove the site")); }
  };
  // Assets with no site go into the project's "Unassigned" bucket, so the picker shows that as the
  // blank choice (No site). The client's other sites can be picked too (they join the project).
  const pickableZones = zones.filter(z => z.name !== "Unassigned" || z.siteId);
  const otherSites = clientSites.filter(c => !zones.some(z => z.siteId === c.id));

  const openAddForm = () => { setEditingAssetId(null); setShowForm(true); };
  const openEditForm = (asset: ProjectAsset) => { setEditingAssetId(asset.id); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditingAssetId(null); };
  const onAdded = (r: AddAssetResult & { edited?: ProjectAsset }) => {
    if (r.edited) setAssets(prev => prev.map(a => a.id === r.edited!.id ? { ...a, ...r.edited } : a));
    if (r.assets.length || r.edited) fetchNumbers();
    showWarnings(r.warnings);
    refreshZones();
    if (!r.keepOpen) closeForm();
  };
  // Reserve from stock: the existing take-from-Inventory flow, up to what's still needed.
  const reserveQty = (asset: ProjectAsset, row?: EquipmentRow) => Math.max(0, Math.min((row ? row.needed - row.inStock - row.installed : asset.quantity), asset.availableInStock ?? 0));
  const takeStock = async (asset: ProjectAsset, quantity: number) => {
    try { const r = await API.projectAssets.takeStock(projectId, asset.id, quantity); toast.success(`${r.taken} reserved from Inventory`); fetchNumbers(); }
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
      fetchNumbers();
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
      setAssets(prev => prev.map(a => a.id === asset.id ? { ...a, ...updated } : a));
      toast.success("Price updated");
    } catch { toast.error("Failed to update price"); }
  };

  const rowOf = useMemo(() => new Map(equipment.rows.map((r) => [r.assetId, r])), [equipment]);
  const statusOf = (a: ProjectAsset): EquipmentStatus => rowOf.get(a.id)?.status ?? "need";
  const counts = useMemo(() => {
    const c: Record<"all" | EquipmentStatus, number> = { all: assets.length, need: 0, on_order: 0, ready: 0, installed: 0 };
    for (const a of assets) c[rowOf.get(a.id)?.status ?? "need"] += 1;
    return c;
  }, [assets, rowOf]);
  const filtered = useMemo(() => {
    let result = filter === "all" ? assets : assets.filter((a) => (rowOf.get(a.id)?.status ?? "need") === filter);
    if (search.trim()) { const q = search.toLowerCase(); result = result.filter(a => describeAsset(a, storeDevices).toLowerCase().includes(q) || a.location.toLowerCase().includes(q) || a.purpose.toLowerCase().includes(q)); }
    return result;
  }, [assets, rowOf, filter, search, storeDevices]);

  const exportRows = () => assets.map(a => ({ category: ASSET_CATEGORY_LABELS[a.category], item: describeAsset(a, storeDevices), qty: a.quantity, location: a.location, purpose: a.purpose }));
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

  const ready = counts.ready + counts.installed;
  const ordersById = new Map(orders.map((o) => [o.id, o]));
  const grid = tech ? "lg:grid-cols-[minmax(0,2.4fr)_70px_80px_minmax(0,1.3fr)_80px_120px_minmax(0,1.4fr)]" : "lg:grid-cols-[minmax(0,2.2fr)_70px_80px_minmax(0,1.2fr)_80px_120px_minmax(0,1fr)_minmax(0,1.5fr)]";

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <button data-tour="assets-add" onClick={openAddForm} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-body font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Add</button>
        <div className="relative"><Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-[#8b949e]" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search equipment…" className="h-9 rounded-xl pl-7 pr-3 text-body text-[#e6edf3] focus:outline-none w-48" style={G.input} /></div>
        <div className="flex-1" />
        <div data-tour="assets-export" className="flex items-center gap-2">
          <button onClick={exportCsv} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-[#8b949e] hover:text-white text-body font-bold cursor-pointer" style={G.btn}><Download className="w-3.5 h-3.5" /> CSV</button>
          <button onClick={exportEquipmentSummary} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-[#8b949e] hover:text-white text-body font-bold cursor-pointer" style={G.btn}><FileDown className="w-3.5 h-3.5" /> Equipment Summary</button>
        </div>
      </div>

      <div data-tour="assets-summary" className="space-y-2">
        <p className="text-white text-[15px] font-extrabold">{ready} of {assets.length} item{assets.length === 1 ? "" : "s"} ready · {counts.installed} installed</p>
        <div className="flex items-center gap-1.5 flex-wrap">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={clsx("h-8 px-3 rounded-full text-meta font-bold cursor-pointer flex items-center gap-1.5", filter === f ? "text-white" : "text-[#a3acb9]")} style={filter === f ? { background: f === "all" ? "rgba(255,255,255,0.12)" : STATUS_META[f].bg, color: f === "all" ? "#fff" : STATUS_META[f].color } : G.btn}>
              {f === "all" ? "All" : STATUS_META[f].label} <span className="tabular-nums opacity-80">{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>

      {showForm && <AddAssetModal projectId={projectId} tech={tech} devices={storeDevices} zones={pickableZones} otherSites={otherSites} createZone={createZone} editing={editingAssetId ? assets.find(a => a.id === editingAssetId) ?? null : null} onDone={onAdded} onClose={closeForm} />}
      {ordering && <OrderFormModal projectId={projectId} initialItems={ordering} onClose={() => setOrdering(null)} onSaved={() => { setOrdering(null); fetchNumbers(); }} />}
      {viewOrders && (
        <Overlay onClose={() => setViewOrders(null)} wide>
          <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">{viewOrders.length === 1 ? "Order" : "Orders"}</h3><button onClick={() => setViewOrders(null)} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
          {viewOrders.map((id) => ordersById.get(id)).filter((o): o is PurchaseOrder => !!o).map((o) => (
            <OrderCard key={o.id} order={o} onChanged={(n) => { setOrders((p) => p.map((x) => (x.id === n.id ? n : x))); fetchNumbers(); }} onDeleted={(id) => { setViewOrders((v) => (v ?? []).filter((x) => x !== id)); fetchNumbers(); }} />
          ))}
        </Overlay>
      )}
      {reserving && <ReserveModal projectId={projectId} onClose={() => setReserving(false)} onDone={() => { setReserving(false); fetchNumbers(); }} />}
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

      {assets.length === 0 ? (
        <EmptyState icon={Package} title="No equipment yet" description="Add cameras, access control, network hardware, or cable runs to this project." action={{ label: "Add", onClick: openAddForm }} />
      ) : (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          <div className={clsx("hidden lg:grid gap-3 px-4 py-2 text-[#8b949e] text-label font-extrabold uppercase tracking-wider", grid)} style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
            <span>Item</span><span className="text-right">Needed</span><span className="text-right">In stock</span><span>On order</span><span className="text-right">Installed</span><span>Status</span>{!tech && <span>Unit price · Total</span>}<span className="text-right">Actions</span>
          </div>
          {filtered.length === 0 && <p className="px-4 py-6 text-center text-[#8b949e] text-body">Nothing matches.</p>}
          {filtered.map((asset) => {
            const row = rowOf.get(asset.id);
            const st = STATUS_META[statusOf(asset)];
            const sd = asset.deviceStoreRef ? storeDevices.find((d) => d.id === asset.deviceStoreRef) : undefined;
            const open = row?.orders.filter((o) => o.open) ?? [];
            const toOrder = row ? row.needed - row.inStock - row.onOrder - row.installed : asset.quantity;
            const canReserve = !tech && !!asset.deviceStoreRef && reserveQty(asset, row) > 0;
            const orderIds = [...new Set((row?.orders ?? []).map((o) => o.orderId))];
            const expanded = openRow === asset.id;
            return (
              <div key={asset.id} data-tour="assets-row" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <div onClick={() => setOpenRow(expanded ? null : asset.id)} className={clsx("grid grid-cols-2 gap-x-3 gap-y-1.5 px-4 py-3 items-center cursor-pointer hover:bg-white/[0.02]", grid)}>
                  <div className="col-span-2 lg:col-span-1 min-w-0 flex items-start gap-2">
                    {expanded ? <ChevronDown className="w-4 h-4 text-[#8b949e] mt-0.5 flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-[#8b949e] mt-0.5 flex-shrink-0" />}
                    <div className="min-w-0">
                      <p className="text-white text-body font-bold truncate">{describeAsset(asset, storeDevices)}</p>
                      <p className="text-[#8b949e] text-meta truncate">{sd ? `${sd.manufacturer} · ${sd.model}` : ASSET_CATEGORY_LABELS[asset.category]}{asset.location ? ` · ${asset.location}` : ""}</p>
                    </div>
                  </div>
                  <Num label="Needed" n={row?.needed ?? asset.quantity} />
                  <Num label="In stock" n={row?.inStock ?? 0} />
                  <div className="min-w-0">
                    <span className="lg:hidden text-[#8b949e] text-meta mr-1">On order</span>
                    <span className="text-white text-body font-bold tabular-nums">{row?.onOrder ?? 0}</span>
                    {open[0] && <p className={clsx("text-meta truncate", open[0].late ? "text-rose-400 font-bold" : "text-[#8b949e]")}>{PO_STAGE_LABELS[open[0].stage]} · {open[0].expectedArrival ? `ETA ${fmtDay(open[0].expectedArrival)}` : "No ETA"}{open[0].late ? " · Late" : ""}{open.length > 1 ? ` · +${open.length - 1} more` : ""}</p>}
                  </div>
                  <Num label="Installed" n={row?.installed ?? 0} />
                  <span><span className="inline-flex items-center h-6 px-2.5 rounded-full text-meta font-extrabold whitespace-nowrap" style={{ background: st.bg, color: st.color }}>{st.label}</span></span>
                  {!tech && (
                    <div className="flex items-center gap-1.5 min-w-0" onClick={(e) => e.stopPropagation()}>
                      <InlineEditCell type="number" value={assetUnitCost(asset, storeDevices)} onChange={(val) => handlePriceUpdate(asset, parseFloat(val) || 0)} />
                      <span className="text-[#8b949e] text-meta whitespace-nowrap">· {fmt(assetUnitCost(asset, storeDevices) * asset.quantity)}</span>
                    </div>
                  )}
                  <div className="col-span-2 lg:col-span-1 flex items-center gap-1 flex-wrap lg:justify-end" onClick={(e) => e.stopPropagation()}>
                    {canReserve && <button onClick={() => takeStock(asset, reserveQty(asset, row))} title={`${asset.availableInStock} in storage`} className="h-7 px-2 rounded-lg text-meta font-bold text-emerald-300 cursor-pointer flex items-center gap-1" style={{ background: "rgba(16,185,129,0.12)" }}><PackageCheck className="w-3 h-3" /> Reserve {reserveQty(asset, row)}</button>}
                    {!tech && toOrder > 0 && <button onClick={() => setOrdering([{ description: describeAsset(asset, storeDevices), quantity: toOrder, unitCost: null, deviceId: asset.deviceStoreRef, projectAssetId: asset.id }])} className="h-7 px-2 rounded-lg text-meta font-bold text-amber-300 cursor-pointer flex items-center gap-1" style={{ background: "rgba(245,158,11,0.12)" }}><ShoppingCart className="w-3 h-3" /> Order {toOrder}</button>}
                    {orderIds.length > 0 && <button onClick={() => setViewOrders(orderIds)} className="h-7 px-2 rounded-lg text-meta font-bold text-blue-300 cursor-pointer flex items-center gap-1" style={{ background: "rgba(59,130,246,0.12)" }}><ExternalLink className="w-3 h-3" /> View order{orderIds.length > 1 ? "s" : ""}</button>}
                    <button onClick={() => openEditForm(asset)} title="Edit" className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer"><Pencil className="w-3.5 h-3.5 text-[#8b949e]" /></button>
                    <button onClick={() => handleDelete(asset)} title="Remove" className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
                  </div>
                </div>
                {expanded && <RowDetail projectId={projectId} asset={asset} row={row} orders={orderIds.map((id) => ordersById.get(id)).filter((o): o is PurchaseOrder => !!o)} zones={zones} storeDevices={storeDevices} onAssetChanged={(a) => setAssets((p) => p.map((x) => (x.id === a.id ? { ...x, ...a } : x)))} />}
              </div>
            );
          })}
        </div>
      )}

      {equipment.otherOrdered.length > 0 && (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          <div className="px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}><h3 className="text-white text-[14px] font-extrabold">Other ordered items <span className="text-[#8b949e] text-meta font-semibold">· on this project's orders, not on the list</span></h3></div>
          {equipment.otherOrdered.map((l) => (
            <div key={l.lineId} className="flex items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <div className="flex-1 min-w-0"><p className="text-white text-body font-bold truncate">{l.quantity} × {l.description}</p><p className={clsx("text-meta truncate", l.late ? "text-rose-400" : "text-[#8b949e]")}>{l.supplier || "Supplier not set"}{l.poNumber ? ` · PO ${l.poNumber}` : ""} · {PO_STAGE_LABELS[l.stage]}{l.open ? (l.expectedArrival ? ` · ETA ${fmtDay(l.expectedArrival)}` : " · No ETA") : ""}{l.late ? " · Late" : ""}</p></div>
              <button onClick={() => setViewOrders([l.orderId])} className="h-7 px-2 rounded-lg text-meta font-bold text-blue-300 cursor-pointer" style={{ background: "rgba(59,130,246,0.12)" }}>View order</button>
            </div>
          ))}
        </div>
      )}

      {(equipment.otherReserved.length > 0 || !tech) && (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          <div className="px-4 py-2.5 flex items-center gap-2" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
            <h3 className="flex-1 text-white text-[14px] font-extrabold">Other reserved stock <span className="text-[#8b949e] text-meta font-semibold">· reserved for this project, not on the list</span></h3>
            {!tech && <button onClick={() => setReserving(true)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-white text-meta font-extrabold cursor-pointer" style={{ background: "#8b5cf6" }}><Plus className="w-3 h-3" /> Assign from inventory</button>}
          </div>
          {equipment.otherReserved.length === 0 && <p className="px-4 py-3 text-[#8b949e] text-meta">None.</p>}
          {equipment.otherReserved.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <Package className="w-4 h-4 text-[#8b949e] flex-shrink-0" />
              <p className="flex-1 min-w-0 text-white text-body font-bold truncate">{s.name} {s.serialNumber && <span className="text-[#8b949e] font-mono font-normal">{s.serialNumber}</span>}</p>
              <span className="text-[#c9d1d9] text-meta font-bold">{s.quantity} reserved</span>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl p-4" style={G.card}>
        <div className="flex items-center gap-2 mb-3"><MapPin className="w-3.5 h-3.5 text-blue-400" /><h3 className="text-white text-[14px] font-extrabold">Sites</h3><span className="text-[#8b949e] text-meta">The client's sites this project works at. Each asset unit becomes a device at its site on the Installation page</span></div>
        <div className="space-y-1.5">
          {zones.map((zone, i) => {
            const noSite = !zone.siteId && zone.name === "Unassigned";
            return (
            <div key={zone.id} className="flex items-center gap-2 rounded-xl px-3 py-1.5" style={G.subtle}>
              {renamingZone?.id === zone.id
                ? <input autoFocus value={renamingZone.name} onChange={e => setRenamingZone({ id: zone.id, name: e.target.value })} onKeyDown={e => { if (e.key === "Enter") renameZone(); if (e.key === "Escape") setRenamingZone(null); }} onBlur={renameZone} className="flex-1 h-7 rounded-lg px-2 text-body text-white focus:outline-none" style={G.input} />
                : <span className="flex-1 text-white text-body font-bold">{noSite ? "No site" : zone.name} <span className="text-[#8b949e] font-semibold">· {zone.devices.length} device{zone.devices.length === 1 ? "" : "s"}</span></span>}
              <button onClick={() => moveZone(i, -1)} disabled={i === 0} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer disabled:opacity-30 disabled:cursor-default" title="Move up"><ArrowUp className="w-3 h-3 text-[#8b949e]" /></button>
              <button onClick={() => moveZone(i, 1)} disabled={i === zones.length - 1} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer disabled:opacity-30 disabled:cursor-default" title="Move down"><ArrowDown className="w-3 h-3 text-[#8b949e]" /></button>
              {/* A client site is renamed on the client's page; only a project's own group can be renamed here. */}
              {!zone.siteId && !noSite && <button onClick={() => setRenamingZone({ id: zone.id, name: zone.name })} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/[0.06] cursor-pointer" title="Rename"><Pencil className="w-3 h-3 text-[#8b949e]" /></button>}
              <button onClick={() => deleteZone(zone)} disabled={zone.devices.length > 0} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer disabled:opacity-30 disabled:cursor-default" title={zone.devices.length > 0 ? "Only a site with no devices can be taken off the project" : "Take this site off the project (the client keeps it)"}><Trash2 className="w-3 h-3 text-rose-400" /></button>
            </div>
            );
          })}
          <form onSubmit={async e => {
            e.preventDefault();
            const added = siteToAdd === "__new" ? await createZone({ name: newZoneName }) : siteToAdd ? await createZone({ siteId: siteToAdd }) : null;
            if (added) { setNewZoneName(""); setSiteToAdd(""); }
          }} className="flex items-center gap-2 pt-1 flex-wrap">
            <select value={siteToAdd} onChange={e => setSiteToAdd(e.target.value)} className="flex-1 min-w-[160px] h-8 rounded-lg px-2 text-body cursor-pointer focus:outline-none" style={{ ...G.input, background: "#0d1117", color: siteToAdd ? "#e6edf3" : "#8b949e" }} aria-label="Site to add">
              <option value="">Add one of the client's sites…</option>
              {otherSites.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value="__new">+ New site</option>
            </select>
            {siteToAdd === "__new" && <input autoFocus value={newZoneName} onChange={e => setNewZoneName(e.target.value)} placeholder="New site, e.g. Main Warehouse" className="flex-1 min-w-[160px] h-8 rounded-lg px-2 text-body text-white focus:outline-none" style={G.input} />}
            <button type="submit" disabled={!siteToAdd || (siteToAdd === "__new" && !newZoneName.trim())} className="flex items-center gap-1 h-8 px-3 rounded-lg text-white text-meta font-extrabold cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }} title={siteToAdd === "__new" ? "Adds the site to the client too (and to CAMS)" : undefined}><Plus className="w-3 h-3" /> Add site</button>
          </form>
        </div>
      </div>
    </div>
  );
}

function Num({ label, n }: { label: string; n: number }) {
  return <span className="lg:text-right"><span className="lg:hidden text-[#8b949e] text-meta mr-1">{label}</span><span className="text-white text-body font-bold tabular-nums">{n}</span></span>;
}

// A row, opened: its install devices, its orders with their timeline, its inventory log, and the
// asset's purpose, zone, notes and coverage photos.
function RowDetail({ projectId, asset, row, orders, zones, storeDevices, onAssetChanged }: { projectId: string; asset: ProjectAsset; row?: EquipmentRow; orders: PurchaseOrder[]; zones: InstallZone[]; storeDevices: CatalogDevice[]; onAssetChanged: (a: ProjectAsset) => void }) {
  const [log, setLog] = useState<InventoryTransaction[] | null>(null);
  const [uploading, setUploading] = useState(false);
  useEffect(() => { API.projectAssets.log(projectId, asset.id).then(setLog).catch(() => setLog([])); }, [projectId, asset.id, row?.inStock]);
  const addPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const result = await API.documents.upload(projectId, file, "photo");
      const updated = await API.projectAssets.update(projectId, asset.id, { coveragePhotos: [...(asset.coveragePhotos || []), result.fileUrl] });
      onAssetChanged(updated);
      toast.success("Photo uploaded");
    } catch { toast.error("Upload failed"); }
    setUploading(false);
    e.target.value = "";
  };
  const section = "text-[#8b949e] text-label font-extrabold uppercase tracking-widest mb-1.5";
  return (
    <div className="px-4 pb-4 pl-10 grid gap-4 lg:grid-cols-3" style={{ background: "rgba(255,255,255,0.015)" }}>
      <div className="space-y-1">
        <p className={section}>Install devices</p>
        {!row?.devices.length ? <p className="text-[#8b949e] text-meta">{INSTALL_DEVICE_TYPE_FOR_ASSET(asset, storeDevices) ? "None yet." : "This item has no install devices."}</p> : row.devices.map((d) => (
          <p key={d.id} className="text-body text-[#c9d1d9] flex items-center gap-2"><span className="flex-1 min-w-0 truncate">{d.name} <span className="text-[#8b949e] text-meta">· {d.zone}</span></span><span className={clsx("text-meta font-bold", d.status === "complete" ? "text-emerald-400" : d.status === "failed" ? "text-rose-400" : "text-[#8b949e]")}>{DEVICE_STATUS[d.status] ?? d.status}</span></p>
        ))}
        <p className="text-[#8b949e] text-meta pt-2">Site: {(asset.zoneId && zones.find(z => z.id === asset.zoneId && (z.siteId || z.name !== "Unassigned"))?.name) || "No site"}{asset.purpose ? ` · ${asset.purpose}` : ""}</p>
        {asset.notes && <p className="text-[#8b949e] text-meta italic">{asset.notes}</p>}
        {asset.category === "camera" && (
          <div className="pt-2 space-y-1.5">
            {asset.coveragePhotos && asset.coveragePhotos.length > 0 && <div className="flex gap-2 flex-wrap">{asset.coveragePhotos.map((p, i) => <img key={i} src={fileHref(p)} alt="" className="w-14 h-14 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.10)" }} />)}</div>}
            <label className="inline-flex items-center gap-1 text-meta text-blue-400 cursor-pointer">{uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />} {uploading ? "Uploading…" : "Add coverage photo"}<input type="file" accept="image/*" className="hidden" onChange={addPhoto} disabled={uploading} /></label>
          </div>
        )}
      </div>
      <div className="space-y-2">
        <p className={section}>Orders</p>
        {orders.length === 0 ? <p className="text-[#8b949e] text-meta">No orders for this item.</p> : orders.map((o) => {
          const lines = row?.orders.filter((x) => x.orderId === o.id) ?? [];
          return (
            <div key={o.id} className="rounded-xl p-2.5" style={G.subtle}>
              <p className="text-white text-body font-bold">{o.supplier || "Supplier not set"}{o.poNumber ? ` · PO ${o.poNumber}` : ""} <span className="text-[#8b949e] font-normal">· {lines.reduce((s, l) => s + l.quantity, 0)} for this item</span></p>
              <p className={clsx("text-meta", o.late ? "text-rose-400 font-bold" : "text-[#8b949e]")}>{o.expectedArrival ? `ETA ${fmtDay(o.expectedArrival, { year: true })}` : "No ETA"}{o.late ? " · Late" : ""}</p>
              <ol className="mt-1.5 ml-1 border-l pl-3 space-y-1" style={{ borderColor: "rgba(255,255,255,0.12)" }}>
                {o.events.map((e) => (
                  <li key={e.id} className="relative text-meta"><span className="absolute -left-[17px] top-1 w-2 h-2 rounded-full" style={{ background: STAGE_COLOR[e.stage] }} /><span className="text-white font-bold">{PO_STAGE_LABELS[e.stage]}</span> <span className="text-[#8b949e]">· {fmtDay(e.occurredAt.slice(0, 10), { year: true })}{e.location ? ` · ${e.location}` : ""}</span></li>
                ))}
              </ol>
            </div>
          );
        })}
      </div>
      <div className="space-y-1">
        <p className={section}>Inventory log</p>
        {!log ? <Loader2 className="w-4 h-4 text-blue-400 animate-spin" /> : log.length === 0 ? <p className="text-[#8b949e] text-meta">No stock for this item yet.</p> : log.slice(0, 30).map((t) => (
          <p key={t.id} className="text-meta text-[#c9d1d9]"><span className="font-bold">{actionLabel(t)}</span> · {t.itemName}{t.quantity && Math.abs(t.quantity) !== 1 ? ` · ${Math.abs(t.quantity)}` : ""} <span className="text-[#8b949e]">· {new Date(t.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · {t.userName}</span></p>
        ))}
      </div>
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
