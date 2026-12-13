import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Boxes, ChevronDown, ChevronRight, Download, FileUp, LogIn, LogOut, MapPin, Package, PackageOpen, Plus, Search, Tags, X } from "lucide-react";
import { clsx } from "clsx";
import { API, fileHref } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { DemoChip } from "../../components/DemoChip";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useRole, useSessionUser } from "../../lib/contexts";
import { downloadCSV, localDay } from "../../lib/utils";
import type { InventoryBatchAction, InventoryCategory, InventoryItem, InventoryKind, InventoryLocation, Page, TutorialStep, UnitStatus } from "../../types";
import { BatchActionModal, ImportModal, INVENTORY_CSV_COLUMNS } from "./BatchModals";
import { ItemDetailModal } from "./ItemDetailModal";
import { ItemFormModal } from "./ItemFormModal";
import { ListManagerModal } from "./ListManagerModal";
import { isLowStock, itemPhoto, itemTitle, UNIT_STATUS_META, whereLabel } from "./shared";

export const INVENTORY_STEPS: TutorialStep[] = [
  { target: "inv-counts", title: "At a Glance", description: "How many tracked units are in storage, checked out, installed, defective or waiting to be returned, plus what needs attention: low stock and warranties ending soon. Click one to filter the list." },
  { target: "inv-filters", title: "Search & Filter", description: "Search by name, serial, MAC or part number, narrow by kind, status, category or location, switch to My items, and group units by model. Export CSV downloads exactly what's shown." },
  { target: "inv-row", title: "Items", description: "Tick items to check several out or in at once, or click one to see its details, check it in or out, and its full history — including every project it was installed at." },
];

const COUNTS: { status: UnitStatus; label: string }[] = [
  { status: "in_storage", label: "In storage" },
  { status: "checked_out", label: "Checked out" },
  { status: "installed", label: "Installed" },
  { status: "defective", label: "Defective" },
  { status: "to_be_returned", label: "To be returned" },
];
type Attention = "low_stock" | "warranty";
const WARRANTY_DAYS = 30;

type SortKey = "item" | "serial" | "status" | "location" | "holder";
const SORT_STORAGE = "inventory_sort";
const GROUP_STORAGE = "inventory_group_by_model";
const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "item", label: "Item" }, { key: "serial", label: "Serial / Qty" }, { key: "status", label: "Status" }, { key: "location", label: "Location" }, { key: "holder", label: "Holder" },
];

const selectStyle = { ...G.btn, background: "#0d1117", color: "#e6edf3" };

// A unit's warranty ends within the next 30 days (today included).
function warrantyEndingSoon(i: InventoryItem): boolean {
  if (i.kind !== "unit" || !i.warrantyExpiry) return false;
  const end = localDay(i.warrantyExpiry);
  if (!end) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = (end.getTime() - today.getTime()) / 86_400_000;
  return days >= 0 && days <= WARRANTY_DAYS;
}

// Tracked units of the same model group together: by Device Library link, else make + model (or
// the name when neither is set).
const groupKey = (i: InventoryItem) => (i.deviceId ? `d:${i.deviceId}` : `n:${([i.manufacturer, i.model].filter(Boolean).join(" ") || itemTitle(i)).trim().toLowerCase()}`);
const modelTitle = (i: InventoryItem) => (i.deviceId || i.manufacturer || i.model ? [i.manufacturer, i.model].filter(Boolean).join(" ") || itemTitle(i) : itemTitle(i));

function sortValue(i: InventoryItem, key: SortKey): string | number {
  switch (key) {
    case "item": return itemTitle(i).toLowerCase();
    case "serial": return i.kind === "unit" ? (i.serialNumber || "").toLowerCase() : i.quantityOnHand;
    case "status": return i.status ? UNIT_STATUS_META[i.status].label.toLowerCase() : "";
    case "location": return whereLabel(i).toLowerCase();
    case "holder": return (i.status === "checked_out" ? i.holderName || "" : "").toLowerCase();
  }
}
function compare(a: InventoryItem, b: InventoryItem, key: SortKey): number {
  const va = sortValue(a, key), vb = sortValue(b, key);
  // Serial / Qty: units (by serial) before bulk (by quantity).
  if (typeof va !== typeof vb) return typeof va === "string" ? -1 : 1;
  const c = typeof va === "number" ? va - (vb as number) : va.localeCompare(vb as string, undefined, { numeric: true });
  return c || itemTitle(a).localeCompare(itemTitle(b));
}

type Row = { type: "item"; item: InventoryItem } | { type: "group"; key: string; units: InventoryItem[] };

export function InventoryPage({ navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  const me = useSessionUser();
  useAutoTutorial("inventory", INVENTORY_STEPS);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [locations, setLocations] = useState<InventoryLocation[]>([]);
  const [categories, setCategories] = useState<InventoryCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<InventoryKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<UnitStatus | "all">("all");
  // A dashboard click can open a filtered view once (F31).
  const [attention, setAttention] = useState<Attention | null>(() => { const a = localStorage.getItem("inventory_attention_once"); localStorage.removeItem("inventory_attention_once"); return a === "low_stock" ? "low_stock" : null; });
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [locationFilter, setLocationFilter] = useState("all");
  // My items is where Tech starts.
  const [view, setView] = useState<"all" | "mine" | "procurement">(() => {
    const once = localStorage.getItem("inventory_view_once"); localStorage.removeItem("inventory_view_once");
    return once === "procurement" ? "procurement" : once === "all" ? "all" : tech ? "mine" : "all";
  });
  const [groupByModel, setGroupByModel] = useState(() => localStorage.getItem(GROUP_STORAGE) !== "false");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() => {
    try { const s = JSON.parse(localStorage.getItem(SORT_STORAGE) || "null"); if (s && COLUMNS.some((c) => c.key === s.key)) return { key: s.key, dir: s.dir === -1 ? -1 : 1 }; } catch { /* default */ }
    return { key: "item", dir: 1 };
  });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<InventoryBatchAction | null>(null);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState<InventoryKind | null>(null);
  // Search opens an item here by setting active_inventory_item_id (read once).
  const takeSearchedItem = () => { const id = localStorage.getItem("active_inventory_item_id"); localStorage.removeItem("active_inventory_item_id"); return id; };
  const [openItemId, setOpenItemId] = useState<string | null>(takeSearchedItem);
  useEffect(() => {
    const onChange = () => { const id = takeSearchedItem(); if (id) setOpenItemId(id); };
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  const [managing, setManaging] = useState<"locations" | "categories" | null>(null);
  useEffect(() => { localStorage.setItem(SORT_STORAGE, JSON.stringify(sort)); }, [sort]);
  useEffect(() => { localStorage.setItem(GROUP_STORAGE, String(groupByModel)); }, [groupByModel]);

  const fetchAll = useCallback(async () => {
    try {
      const [its, locs, cats] = await Promise.all([API.inventory.items(), API.inventory.locations(), API.inventory.categories()]);
      setItems(its); setLocations(locs); setCategories(cats);
      setSelected((prev) => new Set([...prev].filter((id) => its.some((i) => i.id === id))));
    } catch { setItems([]); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchAll(); }, [fetchAll]);
  const closeItem = useCallback(() => setOpenItemId(null), []);

  const myEmail = me.email.toLowerCase();
  const isMine = useCallback((i: InventoryItem) => (i.kind === "unit" ? i.status === "checked_out" && !!myEmail && (i.holderEmail || "").toLowerCase() === myEmail : (i.myCheckedOut ?? 0) > 0), [myEmail]);
  const counts = useMemo(() => Object.fromEntries(COUNTS.map((c) => [c.status, items.filter((i) => i.kind === "unit" && i.status === c.status).length])), [items]);
  const lowStockCount = useMemo(() => items.filter(isLowStock).length, [items]);
  const warrantyCount = useMemo(() => items.filter(warrantyEndingSoon).length, [items]);
  const mineCount = useMemo(() => items.filter(isMine).length, [items, isMine]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (view === "mine" && !isMine(i)) return false;
      if (kindFilter !== "all" && i.kind !== kindFilter) return false;
      if (statusFilter !== "all" && i.status !== statusFilter) return false;
      if (attention === "low_stock" && !isLowStock(i)) return false;
      if (attention === "warranty" && !warrantyEndingSoon(i)) return false;
      if (categoryFilter !== "all" && i.categoryId !== categoryFilter) return false;
      if (locationFilter !== "all" && i.locationId !== locationFilter) return false;
      if (!q) return true;
      return [i.name, i.manufacturer, i.model, i.serialNumber, i.macAddress, i.partNumber, i.category, i.supplier, i.holderName, i.projectName, i.storageSpot]
        .some((v) => v?.toLowerCase().includes(q));
    }).sort((a, b) => sort.dir * compare(a, b, sort.key));
  }, [items, search, view, isMine, kindFilter, statusFilter, attention, categoryFilter, locationFilter, sort]);

  // Grouped: units of a model share one row (at the position of its first unit in the sort order);
  // a model with a single unit, and bulk items, stay as plain rows.
  const rows: Row[] = useMemo(() => {
    if (!groupByModel) return filtered.map((item) => ({ type: "item", item }));
    const groups = new Map<string, InventoryItem[]>();
    for (const i of filtered) if (i.kind === "unit") groups.set(groupKey(i), [...(groups.get(groupKey(i)) || []), i]);
    const out: Row[] = [];
    const placed = new Set<string>();
    for (const i of filtered) {
      if (i.kind !== "unit" || groups.get(groupKey(i))!.length === 1) { out.push({ type: "item", item: i }); continue; }
      const key = groupKey(i);
      if (placed.has(key)) continue;
      placed.add(key);
      out.push({ type: "group", key, units: groups.get(key)! });
    }
    return out;
  }, [filtered, groupByModel]);

  const selectedItems = items.filter((i) => selected.has(i.id));
  const toggle = (ids: string[], on: boolean) => setSelected((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });
  const setSortKey = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  const pickStatus = (s: UnitStatus) => { setAttention(null); setStatusFilter(statusFilter === s ? "all" : s); };
  const pickAttention = (a: Attention) => { setStatusFilter("all"); setAttention(attention === a ? null : a); };

  const exportCsv = () => {
    // Cost is only present for admins (the server never sends it to Tech).
    const header = tech ? INVENTORY_CSV_COLUMNS.filter((c) => c !== "Purchase cost") : INVENTORY_CSV_COLUMNS.map((c) => (c === "Purchase cost" ? "Purchase cost (USD)" : c));
    const csvRows = filtered.map((i) => {
      const row = [i.kind === "unit" ? "Tracked unit" : "Bulk", itemTitle(i), i.manufacturer ?? "", i.model ?? "", i.category ?? "", i.partNumber ?? "", i.sizeSpec ?? "",
        i.serialNumber ?? "", i.macAddress ?? "", String(i.quantityOnHand), i.lowStockLevel?.toString() ?? "", i.status ? UNIT_STATUS_META[i.status].label : "",
        i.locationName ?? "", i.storageSpot ?? "", i.projectName ?? "", i.holderName ?? "", i.supplier ?? "", i.purchaseDate ?? "", i.warrantyExpiry ?? ""];
      if (!tech) row.push(i.purchaseCost == null ? "" : i.purchaseCost.toFixed(2));
      return row;
    });
    downloadCSV(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, [header, ...csvRows]);
  };

  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-24 rounded-2xl" /><Skeleton className="h-64 rounded-2xl" /></div>);

  const thumb = (i: InventoryItem, size = "w-10 h-10") => {
    const photo = itemPhoto(i);
    return (
      <div className={clsx(size, "rounded-lg overflow-hidden flex items-center justify-center flex-shrink-0")} style={{ background: "rgba(255,255,255,0.04)" }}>
        {photo ? <img src={fileHref(photo)} alt="" className="w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} /> : i.kind === "unit" ? <Package className="w-4 h-4 text-[#8b949e]" /> : <Boxes className="w-4 h-4 text-[#8b949e]" />}
      </div>
    );
  };
  const subtitle = (i: InventoryItem) => (i.kind === "unit" ? [i.manufacturer, i.model].filter(Boolean).join(" ") || "Tracked unit" : [i.category, i.partNumber, i.sizeSpec].filter(Boolean).join(" · ") || "Bulk stock");
  const statusBadge = (i: InventoryItem) => { const meta = i.status ? UNIT_STATUS_META[i.status] : null; return meta ? <span className="inline-block px-2 py-0.5 rounded-lg text-[11px] font-extrabold whitespace-nowrap" style={{ background: meta.bg, color: meta.color }}>{meta.label}</span> : <span className="text-[#8b949e] text-[12px]">—</span>; };
  const qtyCell = (i: InventoryItem) => i.kind === "unit" ? <span className="text-[#c9d1d9] text-[12px] font-mono">{i.serialNumber || "—"}</span> : (
    <span className="inline-flex items-center gap-1.5 flex-wrap"><span className="text-white text-[13px] font-extrabold">{i.quantityOnHand}</span>{isLowStock(i) && <span className="px-1.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase" style={{ background: "rgba(245,158,11,0.15)", color: "#fbbf24" }}>Low stock</span>}{(i.myCheckedOut ?? 0) > 0 && <span className="text-[#60a5fa] text-[11px] font-bold">{i.myCheckedOut} with you</span>}</span>
  );
  const holderText = (i: InventoryItem) => (i.status === "checked_out" ? i.holderName || "—" : "—");
  const statusSummary = (units: InventoryItem[]) => {
    const n = new Map<UnitStatus, number>();
    for (const u of units) if (u.status) n.set(u.status, (n.get(u.status) || 0) + 1);
    return [...n.entries()].map(([s, c]) => `${c} ${UNIT_STATUS_META[s].label.toLowerCase()}`).join(" · ");
  };
  const checkbox = (ids: string[], label: string) => {
    const on = ids.every((id) => selected.has(id));
    const some = !on && ids.some((id) => selected.has(id));
    return <input type="checkbox" aria-label={label} checked={on} ref={(el) => { if (el) el.indeterminate = some; }} onClick={(e) => e.stopPropagation()} onChange={(e) => toggle(ids, e.target.checked)} className="w-4 h-4 cursor-pointer accent-blue-500" />;
  };
  const toggleGroup = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  const tableRow = (i: InventoryItem, indent = false) => (
    <tr key={i.id} data-tour="inv-row" onClick={() => setOpenItemId(i.id)} className={clsx("cursor-pointer hover:bg-white/[0.03]", selected.has(i.id) && "bg-blue-500/[0.06]")} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
      <td className="pl-3 py-2 w-[36px]">{checkbox([i.id], `Select ${itemTitle(i)}`)}</td>
      <td className={clsx("py-2 w-[56px]", indent ? "pl-8 pr-3" : "px-3")}>{thumb(i)}</td>
      <td className="px-3 py-2 min-w-0"><p className="text-white text-[13px] font-bold truncate max-w-[320px]">{itemTitle(i)} <DemoChip show={!!i.isDemo} /></p><p className="text-[#8b949e] text-[11px] truncate max-w-[320px]">{subtitle(i)}</p></td>
      <td className="px-3 py-2">{qtyCell(i)}</td>
      <td className="px-3 py-2">{statusBadge(i)}</td>
      <td className="px-3 py-2 text-[#c9d1d9] text-[12px]">{whereLabel(i)}</td>
      <td className="px-3 py-2 text-[#c9d1d9] text-[12px]">{holderText(i)}</td>
    </tr>
  );
  const card = (i: InventoryItem, indent = false) => (
    <div key={i.id} data-tour="inv-row" onClick={() => setOpenItemId(i.id)} className={clsx("flex items-start gap-3 p-3 cursor-pointer", indent && "pl-8", selected.has(i.id) && "bg-blue-500/[0.06]")} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
      <div className="pt-3">{checkbox([i.id], `Select ${itemTitle(i)}`)}</div>
      {thumb(i, "w-12 h-12")}
      <div className="min-w-0 flex-1">
        <p className="text-white text-[14px] font-bold truncate">{itemTitle(i)} <DemoChip show={!!i.isDemo} /></p>
        <p className="text-[#8b949e] text-[12px] truncate">{subtitle(i)}</p>
        <div className="flex items-center gap-2 mt-1 flex-wrap">{statusBadge(i)}{qtyCell(i)}</div>
        <p className="text-[#8b949e] text-[12px] mt-1 truncate">{whereLabel(i)}{i.status === "checked_out" && i.holderName ? ` · with ${i.holderName}` : ""}</p>
      </div>
    </div>
  );
  const groupHeader = (key: string, units: InventoryItem[], asCard: boolean) => {
    const open = expanded.has(key);
    const first = units.find((u) => itemPhoto(u)) ?? units[0];
    const ids = units.map((u) => u.id);
    const inner = (
      <>
        <span className="flex items-center gap-2">{checkbox(ids, `Select all ${modelTitle(first)}`)}{open ? <ChevronDown className="w-4 h-4 text-[#8b949e]" /> : <ChevronRight className="w-4 h-4 text-[#8b949e]" />}</span>
        {thumb(first, asCard ? "w-12 h-12" : "w-10 h-10")}
        <div className="min-w-0 flex-1">
          <p className="text-white text-[14px] font-extrabold truncate">{modelTitle(first)} <span className="text-[#8b949e] font-bold">× {units.length}</span> <DemoChip show={units.some((u) => u.isDemo)} /></p>
          <p className="text-[#8b949e] text-[12px] truncate">{statusSummary(units)}</p>
        </div>
      </>
    );
    return asCard
      ? <div key={key} onClick={() => toggleGroup(key)} className="flex items-center gap-3 p-3 cursor-pointer" style={{ borderBottom: "1px solid rgba(255,255,255,0.05)", background: "rgba(255,255,255,0.02)" }}>{inner}</div>
      : <tr key={key} onClick={() => toggleGroup(key)} className="cursor-pointer hover:bg-white/[0.03]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)", background: "rgba(255,255,255,0.02)" }}><td colSpan={7} className="px-3 py-2"><div className="flex items-center gap-3">{inner}</div></td></tr>;
  };

  const countCard = (key: string, value: number, label: string, color: string, active: boolean, onClick: () => void) => (
    <button key={key} onClick={onClick} className="rounded-2xl p-3 md:p-4 text-left cursor-pointer transition-all" style={{ ...G.card, ...(active ? { border: `1px solid ${color}` } : {}) }}>
      <p className="text-[1.5rem] md:text-[1.8rem] font-extrabold leading-none" style={{ color }}>{value}</p>
      <p className="text-[#8b949e] text-[12px] mt-1">{label}</p>
    </button>
  );

  // All items | My items. Procurement moved to its own page (EEST-001): a link stays here for a while.
  const viewToggle = (
    <div className="inline-flex items-center gap-2 flex-wrap">
    <div className="inline-flex h-8 rounded-xl overflow-hidden" style={G.btn}>
      {(["all", "mine"] as const).map((v) => <button key={v} onClick={() => setView(v)} className={clsx("px-3 text-[13px] font-bold cursor-pointer", view === v ? "text-white bg-white/[0.10]" : "text-[#8b949e]")}>{v === "all" ? "All items" : `My items (${mineCount})`}</button>)}
    </div>
    <button onClick={() => navigate("procurement")} className="h-8 px-3 rounded-xl text-[13px] font-bold text-blue-400 hover:text-blue-300 cursor-pointer" title="Orders are now on the Procurement page">Procurement has moved →</button>
    </div>
  );

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full pb-24">
      {adding && <ItemFormModal kind={adding} locations={locations} categories={categories} onClose={() => setAdding(null)} onSaved={(item, created) => { setAdding(null); fetchAll(); if (!created || created === 1) setOpenItemId(item.id); }} />}
      {openItemId && <ItemDetailModal itemId={openItemId} locations={locations} categories={categories} onClose={closeItem} onChanged={fetchAll} />}
      {batch && <BatchActionModal action={batch} items={selectedItems} onClose={() => setBatch(null)} onDone={() => { setBatch(null); setSelected(new Set()); fetchAll(); }} />}
      {importing && <ImportModal onClose={() => setImporting(false)} onImported={() => { setImporting(false); fetchAll(); }} />}
      {managing === "locations" && <ListManagerModal title="Locations" noun="Location" placeholder="New location, e.g. Van 2" entries={locations} create={API.inventory.createLocation} update={API.inventory.updateLocation} onClose={() => setManaging(null)} onChanged={fetchAll} />}
      {managing === "categories" && <ListManagerModal title="Categories" noun="Category" placeholder="New category" entries={categories} create={API.inventory.createCategory} update={API.inventory.updateCategory} onClose={() => setManaging(null)} onChanged={fetchAll} />}

      <div className="flex items-center justify-between gap-3 mb-4 md:mb-6 flex-wrap">
        <div><h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Inventory</h1><p className="text-[#8b949e] text-[13px] mt-0.5">{items.filter((i) => i.kind === "unit").length} tracked units · {items.filter((i) => i.kind === "bulk").length} bulk items</p></div>
        <div className="flex items-center gap-2 flex-wrap">
        {!tech && (
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => setManaging("categories")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-[#c9d1d9] hover:text-white text-[13px] font-bold cursor-pointer" style={G.btn}><Tags className="w-3.5 h-3.5" /> Categories</button>
            <button onClick={() => setManaging("locations")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-[#c9d1d9] hover:text-white text-[13px] font-bold cursor-pointer" style={G.btn}><MapPin className="w-3.5 h-3.5" /> Locations</button>
            <button onClick={() => setImporting(true)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-[#c9d1d9] hover:text-white text-[13px] font-bold cursor-pointer" style={G.btn}><FileUp className="w-3.5 h-3.5" /> Import CSV</button>
            <button onClick={() => setAdding("bulk")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#8b5cf6" }}><Plus className="w-3.5 h-3.5" /> Bulk item</button>
            <button onClick={() => setAdding("unit")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Tracked unit</button>
          </div>
        )}
        </div>
      </div>

      {view === "procurement" ? <ProcurementMoved navigate={navigate} /> : <>
      <div data-tour="inv-counts" className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 md:gap-3 mb-4">
        {COUNTS.map((c) => countCard(c.status, counts[c.status], c.label, UNIT_STATUS_META[c.status].color, statusFilter === c.status, () => pickStatus(c.status)))}
        {countCard("low_stock", lowStockCount, "Low stock", "#fbbf24", attention === "low_stock", () => pickAttention("low_stock"))}
        {countCard("warranty", warrantyCount, `Warranty ends ≤ ${WARRANTY_DAYS} days`, "#f472b6", attention === "warranty", () => pickAttention("warranty"))}
      </div>

      <div data-tour="inv-filters" className="mb-4 flex items-center gap-2 flex-wrap">
        {viewToggle}
        <div className="relative flex-1 min-w-[180px] max-w-sm"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8b949e]" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, serial, MAC, part #…" className="h-9 rounded-xl pl-9 w-full text-[14px] text-[#e6edf3] focus:outline-none" style={G.input} /></div>
        <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as InventoryKind | "all")} className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}>
          <option value="all">All kinds</option><option value="unit">Tracked units</option><option value="bulk">Bulk stock</option>
        </select>
        <select value={statusFilter} onChange={(e) => { setAttention(null); setStatusFilter(e.target.value as UnitStatus | "all"); }} className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}>
          <option value="all">All statuses</option>
          {(Object.keys(UNIT_STATUS_META) as UnitStatus[]).map((s) => <option key={s} value={s}>{UNIT_STATUS_META[s].label}</option>)}
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}>
          <option value="all">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? " (archived)" : ""}</option>)}
        </select>
        <select value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)} className="h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}>
          <option value="all">All locations</option>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.archived ? " (archived)" : ""}</option>)}
        </select>
        <div className="flex h-8 rounded-xl overflow-hidden" style={G.btn}>
          <button onClick={() => setGroupByModel(true)} className={clsx("px-3 text-[13px] font-bold cursor-pointer", groupByModel ? "text-white bg-white/[0.10]" : "text-[#8b949e]")}>Group by model</button>
          <button onClick={() => setGroupByModel(false)} className={clsx("px-3 text-[13px] font-bold cursor-pointer", !groupByModel ? "text-white bg-white/[0.10]" : "text-[#8b949e]")}>All units</button>
        </div>
        <select value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(":"); setSort({ key: k as SortKey, dir: d === "-1" ? -1 : 1 }); }} className="md:hidden h-8 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle} aria-label="Sort">
          {COLUMNS.flatMap((c) => [<option key={`${c.key}1`} value={`${c.key}:1`}>{c.label} ↑</option>, <option key={`${c.key}-1`} value={`${c.key}:-1`}>{c.label} ↓</option>])}
        </select>
        <button onClick={exportCsv} disabled={filtered.length === 0} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-[#c9d1d9] hover:text-white text-[13px] font-bold cursor-pointer disabled:opacity-40" style={G.btn}><Download className="w-3.5 h-3.5" /> Export CSV</button>
      </div>

      {items.length === 0 ? <EmptyState icon={PackageOpen} title="No inventory yet" description={tech ? "An admin adds units and stock here." : "Add a tracked unit or a bulk item to start tracking stock."} /> :
        filtered.length === 0 ? <EmptyState icon={Search} title="Nothing matches" description={view === "mine" ? "Nothing is checked out to you. Switch to All items to see everything." : "Try adjusting the search or filters."} /> : (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          {/* Phones: cards. md and up: the table. */}
          <div className="md:hidden">
            <div className="flex items-center gap-2 px-3 py-2 text-[#8b949e] text-[12px]" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>{checkbox(filtered.map((i) => i.id), "Select all shown")} Select all ({filtered.length})</div>
            {rows.map((r) => r.type === "item" ? card(r.item) : <div key={r.key}>{groupHeader(r.key, r.units, true)}{expanded.has(r.key) && r.units.map((u) => card(u, true))}</div>)}
          </div>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full" style={{ minWidth: "800px" }}>
              <thead>
                <tr style={{ background: "rgba(255,255,255,0.03)", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
                  <th className="pl-3 py-3 w-[36px] text-left">{checkbox(filtered.map((i) => i.id), "Select all shown")}</th>
                  <th className="px-3 py-3" />
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="px-3 py-3 text-left">
                      <button onClick={() => setSortKey(c.key)} className={clsx("inline-flex items-center gap-1 text-[12px] font-extrabold uppercase tracking-widest cursor-pointer", sort.key === c.key ? "text-white" : "text-[#8b949e] hover:text-white")}>
                        {c.label}{sort.key === c.key && (sort.dir === 1 ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => r.type === "item" ? tableRow(r.item) : [groupHeader(r.key, r.units, false), ...(expanded.has(r.key) ? r.units.map((u) => tableRow(u, true)) : [])])}
              </tbody>
            </table>
          </div>
        </div>
      )}

      </>}

      {selected.size > 0 && view !== "procurement" && (
        <div className="fixed bottom-4 inset-x-3 md:inset-x-auto md:left-1/2 md:-translate-x-1/2 z-[300] flex items-center gap-2 p-2 rounded-2xl" style={{ ...G.liquidGlass, background: "rgba(7,12,26,0.95)" }}>
          <span className="text-white text-[13px] font-bold px-2 whitespace-nowrap">{selected.size} selected</span>
          <button onClick={() => setBatch("check_out")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><LogOut className="w-3.5 h-3.5" /> Check out ({selected.size})</button>
          <button onClick={() => setBatch("check_in")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#10b981" }}><LogIn className="w-3.5 h-3.5" /> Check in ({selected.size})</button>
          <button onClick={() => setSelected(new Set())} className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Clear selection"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
      )}
    </div>
  );
}

// An old Inventory → Procurement handoff: orders now live on the Procurement page (EEST-001).
function ProcurementMoved({ navigate }: { navigate: (p: Page) => void }) {
  return (
    <div className="rounded-2xl p-6 text-center" style={G.card}>
      <p className="text-white text-[16px] font-extrabold mb-1">Procurement has moved</p>
      <p className="text-[#a3acb9] text-[14px] mb-4">Every order is now on the Procurement page, in the main menu.</p>
      <button onClick={() => navigate("procurement")} className="h-10 px-4 rounded-xl text-white text-[14px] font-bold cursor-pointer" style={{ background: "#3b82f6" }}>Open Procurement</button>
    </div>
  );
}
