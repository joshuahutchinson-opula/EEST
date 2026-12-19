import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Download, FileUp, FolderInput, MapPin, MoreHorizontal, Package, PackageOpen, Plus, Search, SlidersHorizontal, Tags, Undo2, X } from "lucide-react";
import { clsx } from "clsx";
import { API, fileHref } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { DemoChip } from "../../components/DemoChip";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useRole } from "../../lib/contexts";
import { downloadCSV, localDay } from "../../lib/utils";
import type { InventoryBatchAction, InventoryCategory, InventoryItem, ItemLocationType, Page, Project, TutorialStep } from "../../types";
import { LOCATION_TYPE_LABELS, useLocationLists } from "./LocationPicker";
import { BatchActionModal, ImportModal, INVENTORY_CSV_COLUMNS } from "./BatchModals";
import { ItemDetailModal } from "./ItemDetailModal";
import { ItemFormModal } from "./ItemFormModal";
import { ListManagerModal } from "./ListManagerModal";
import { countsInWords, groupOf, isLowStock, itemPhoto, itemTitle, productCounts, productKey, productTitle, STATUS_GROUPS, type StatusGroup, UNIT_STATUS_META, whereLabel } from "./shared";
import { themed } from "../../lib/contrast";
import { buildFileName } from "../../lib/fileNames";

export const INVENTORY_STEPS: TutorialStep[] = [
  { target: "inv-tabs", title: "Where Everything Is", description: "Available is on the shelf, In use is assigned to or installed at a project, Needs attention is defective, being repaired or waiting to go back, and Gone is returned to the supplier or retired. Each tab shows its count." },
  { target: "inv-filters", title: "Search & Filter", description: "Search by name, model, serial, MAC or part number and pick a location: Storage unit, Technician vehicle, With client or Other, then which technician or client. Category, low stock, warranties ending soon and project are under More filters." },
  { target: "inv-row", title: "One Row per Product", description: "Each product shows its counts in words. Click it to see each serial-numbered item and where it is, or how much counted stock is where. Tick items to Assign to project, Return to storage or Report a problem in one go." },
];

const WARRANTY_DAYS = 30;
type Tab = StatusGroup | "all";

// An item's warranty ends within the next 30 days (today included).
function warrantyEndingSoon(i: InventoryItem): boolean {
  if (!i.warrantyExpiry) return false;
  const end = localDay(i.warrantyExpiry);
  if (!end) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = (end.getTime() - today.getTime()) / 86_400_000;
  return days >= 0 && days <= WARRANTY_DAYS;
}

// Whether an item has anything in the tab: a serial-numbered item by its status; counted stock by
// what's on the shelf (Available) or assigned/installed (In use).
function inTab(i: InventoryItem, tab: Tab): boolean {
  if (i.kind === "unit") return tab === "all" ? groupOf(i.status) !== "gone" : groupOf(i.status) === tab;
  if (tab === "all") return true;
  if (tab === "available") return i.quantityOnHand > 0;
  if (tab === "in_use") return (i.projects ?? []).some((p) => p.reserved || p.installed);
  return false;
}

const selectStyle = { ...G.btn, background: "var(--color-canvas)", color: "var(--color-fg)" };

export function InventoryPage({ navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  useAutoTutorial("inventory", INVENTORY_STEPS);
  const [items, setItems] = useState<InventoryItem[]>([]);
  // EEST-057: filter by the four location types, then by technician or client.
  const { technicians, clients } = useLocationLists();
  const [categories, setCategories] = useState<InventoryCategory[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const [locationFilter, setLocationFilter] = useState<"all" | ItemLocationType>("all");
  const [locationWho, setLocationWho] = useState("all");
  // A dashboard click can open the low-stock view once (F31).
  const [lowStockOnly, setLowStockOnly] = useState(() => { const a = localStorage.getItem("inventory_attention_once"); localStorage.removeItem("inventory_attention_once"); return a === "low_stock"; });
  const [warrantyOnly, setWarrantyOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [moreFilters, setMoreFilters] = useState(lowStockOnly);
  const [menuOpen, setMenuOpen] = useState(false);
  // An old Inventory → Procurement handoff shows the "has moved" note (EEST-001).
  const [procurementMoved] = useState(() => { const once = localStorage.getItem("inventory_view_once"); localStorage.removeItem("inventory_view_once"); return once === "procurement"; });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<InventoryBatchAction | null>(null);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  // Search opens an item here by setting active_inventory_item_id (read once).
  const takeSearchedItem = () => { const id = localStorage.getItem("active_inventory_item_id"); localStorage.removeItem("active_inventory_item_id"); return id; };
  const [openItemId, setOpenItemId] = useState<string | null>(takeSearchedItem);
  useEffect(() => {
    const onChange = () => { const id = takeSearchedItem(); if (id) setOpenItemId(id); };
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  const [managing, setManaging] = useState<"categories" | null>(null);

  const fetchAll = useCallback(async () => {
    try {
      const [its, cats] = await Promise.all([API.inventory.items(), API.inventory.categories()]);
      setItems(its); setCategories(cats);
      setSelected((prev) => new Set([...prev].filter((id) => its.some((i) => i.id === id))));
    } catch { setItems([]); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchAll(); }, [fetchAll]);
  useEffect(() => { API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project"))).catch(() => {}); }, []);
  const closeItem = useCallback(() => setOpenItemId(null), []);

  // Every filter except the tab: what the tab counts and product rows are worked out from.
  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (lowStockOnly && !isLowStock(i)) return false;
      if (warrantyOnly && !warrantyEndingSoon(i)) return false;
      if (categoryFilter !== "all" && i.categoryId !== categoryFilter) return false;
      if (locationFilter !== "all" && i.location?.type !== locationFilter) return false;
      if (locationFilter === "vehicle" && locationWho !== "all" && i.location?.technician !== locationWho) return false;
      if (locationFilter === "client" && locationWho !== "all" && i.location?.clientId !== locationWho) return false;
      if (projectFilter !== "all" && i.projectId !== projectFilter && !(i.projects ?? []).some((p) => p.projectId === projectFilter)) return false;
      if (!q) return true;
      return [i.name, i.manufacturer, i.model, i.serialNumber, i.macAddress, i.partNumber, i.category, i.supplier, i.projectName, i.storageSpot]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [items, search, lowStockOnly, warrantyOnly, categoryFilter, locationFilter, locationWho, projectFilter]);

  const tabCounts = useMemo(() => {
    const c = productCounts(matching);
    return { all: c.total, available: c.available, in_use: c.inUse, attention: c.attention, gone: c.gone } as Record<Tab, number>;
  }, [matching]);

  // One row per product (sorted by name), with its items that are in the current tab.
  const products = useMemo(() => {
    const groups = new Map<string, InventoryItem[]>();
    for (const i of matching) groups.set(productKey(i), [...(groups.get(productKey(i)) || []), i]);
    return [...groups.entries()]
      .map(([key, all]) => ({ key, all, shown: all.filter((i) => inTab(i, tab)), title: productTitle(all[0]) }))
      .filter((p) => p.shown.length > 0)
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  }, [matching, tab]);
  const shownIds = useMemo(() => products.flatMap((p) => p.shown.map((i) => i.id)), [products]);

  const selectedItems = items.filter((i) => selected.has(i.id));
  const toggle = (ids: string[], on: boolean) => setSelected((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });
  const toggleProduct = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const extraFilters = [lowStockOnly, warrantyOnly, categoryFilter !== "all", projectFilter !== "all"].filter(Boolean).length;

  const exportCsv = () => {
    // Cost is only present for admins (the server never sends it to Tech).
    const header = tech ? INVENTORY_CSV_COLUMNS.filter((c) => c !== "Purchase cost") : INVENTORY_CSV_COLUMNS.map((c) => (c === "Purchase cost" ? "Purchase cost (USD)" : c));
    const rows = products.flatMap((p) => p.shown).map((i) => {
      const row = [itemTitle(i), i.manufacturer ?? "", i.model ?? "", i.category ?? "", i.partNumber ?? "", i.sizeSpec ?? "",
        i.serialNumber ?? "", i.macAddress ?? "", String(i.quantityOnHand), i.lowStockLevel?.toString() ?? "", i.status ? UNIT_STATUS_META[i.status].label : "",
        i.locationName ?? "", i.storageSpot ?? "", i.projectName ?? "", i.supplier ?? "", i.purchaseDate ?? "", i.warrantyExpiry ?? ""];
      if (!tech) row.push(i.purchaseCost == null ? "" : i.purchaseCost.toFixed(2));
      return row;
    });
    const filtered = !!search.trim() || tab !== "all" || locationFilter !== "all" || extraFilters > 0;
    downloadCSV(buildFileName({ what: "Inventory", filtered, ext: "csv" }), [header, ...rows]);
  };

  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-24 rounded-2xl" /><Skeleton className="h-64 rounded-2xl" /></div>);

  const thumb = (i: InventoryItem) => {
    const photo = itemPhoto(i);
    return (
      <div className="w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center flex-shrink-0" style={{ background: "rgba(var(--ink),0.04)" }}>
        {photo ? <img src={fileHref(photo)} alt="" className="w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} /> : <Package className="w-4 h-4 text-muted" />}
      </div>
    );
  };
  const checkbox = (ids: string[], label: string) => {
    const on = ids.length > 0 && ids.every((id) => selected.has(id));
    const some = !on && ids.some((id) => selected.has(id));
    return <input type="checkbox" aria-label={label} checked={on} ref={(el) => { if (el) el.indeterminate = some; }} onClick={(e) => e.stopPropagation()} onChange={(e) => toggle(ids, e.target.checked)} className="w-4 h-4 cursor-pointer accent-blue-500 flex-shrink-0" />;
  };
  const badge = (label: string, color: string, bg: string) => <span className="inline-block px-2 py-0.5 rounded-lg text-meta font-extrabold whitespace-nowrap" style={{ background: bg, color: themed(color) }}>{label}</span>;

  // An expanded product's lines: each serial-numbered item, or a counted item's stock by place.
  const itemLine = (i: InventoryItem) => {
    const meta = i.status ? UNIT_STATUS_META[i.status] : null;
    const counted = i.kind === "bulk";
    const where = counted
      ? [`${i.quantityOnHand} at ${[i.locationName, i.storageSpot].filter(Boolean).join(" · ") || "storage"}`, ...(i.projects ?? []).flatMap((p) => [p.reserved ? `${p.reserved} reserved for ${p.projectName}` : "", p.installed ? `${p.installed} installed at ${p.projectName}` : ""]).filter(Boolean)].join(" · ")
      : whereLabel(i);
    return (
      <div key={i.id} onClick={() => setOpenItemId(i.id)} className={clsx("flex items-center gap-3 pl-10 pr-3 py-2 cursor-pointer hover:bg-ink/[0.03]", selected.has(i.id) && "bg-blue-500/[0.06]")} style={{ borderTop: "1px solid rgba(var(--ink),0.04)" }}>
        {checkbox([i.id], `Select ${itemTitle(i)}`)}
        <div className="min-w-0 flex-1">
          <p className="text-fg text-body font-bold truncate">
            {counted ? (itemTitle(i) !== productTitle(i) ? itemTitle(i) : "Stock") : <span className="font-mono">{i.serialNumber || "No serial number"}</span>}
            {!counted && i.macAddress && <span className="text-muted font-mono font-normal"> · {i.macAddress}</span>}
            {" "}<DemoChip show={!!i.isDemo} />
          </p>
          <p className="text-muted text-meta truncate">{where}</p>
        </div>
        {meta && badge(meta.label, meta.color, meta.bg)}
        {isLowStock(i) && badge("Low stock", "#fbbf24", "rgba(245,158,11,0.15)")}
        {warrantyEndingSoon(i) && badge("Warranty ending", "#f472b6", "rgba(236,72,153,0.14)")}
      </div>
    );
  };
  const menuItem = (label: React.ReactNode, onClick: () => void, className = "text-fg") => (
    <button onClick={() => { setMenuOpen(false); onClick(); }} className={clsx("w-full flex items-center gap-2 text-left px-3 py-2 text-body hover:bg-ink/[0.06] cursor-pointer", className)}>{label}</button>
  );

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full pb-24">
      {adding && <ItemFormModal categories={categories} onClose={() => setAdding(false)} onSaved={(item, created) => { setAdding(false); fetchAll(); if (!created || created === 1) setOpenItemId(item.id); }} />}
      {openItemId && <ItemDetailModal itemId={openItemId} categories={categories} onClose={closeItem} onChanged={fetchAll} />}
      {batch && <BatchActionModal action={batch} items={selectedItems} onClose={() => setBatch(null)} onDone={() => { setBatch(null); setSelected(new Set()); fetchAll(); }} />}
      {importing && <ImportModal onClose={() => setImporting(false)} onImported={() => { setImporting(false); fetchAll(); }} />}
      {managing === "categories" && <ListManagerModal title="Categories" noun="Category" placeholder="New category" entries={categories} create={API.inventory.createCategory} update={API.inventory.updateCategory} onClose={() => setManaging(null)} onChanged={fetchAll} />}

      <div className="flex items-center justify-between gap-3 mb-4 md:mb-6 flex-wrap">
        <div><h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">Inventory</h1><p className="text-muted text-body mt-0.5">Materials for projects · {products.length} product{products.length === 1 ? "" : "s"}</p></div>
        <div className="flex items-center gap-2">
          {!tech && <button onClick={() => setAdding(true)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-fg-2 hover:text-ink text-body font-bold cursor-pointer" style={G.btn}><Plus className="w-3.5 h-3.5" /> Add item</button>}
          <div className="relative">
            <button onClick={() => setMenuOpen((o) => !o)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-fg-2 hover:text-ink text-body font-bold cursor-pointer" style={G.btn}><MoreHorizontal className="w-4 h-4" /> More</button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-56 rounded-xl overflow-hidden py-1" style={{ background: "var(--color-canvas)", border: "1px solid rgba(var(--ink),0.12)" }}>
                  {menuItem(<><Download className="w-3.5 h-3.5" /> Export CSV</>, exportCsv)}
                  {!tech && menuItem(<><FileUp className="w-3.5 h-3.5" /> Import CSV</>, () => setImporting(true))}
                  {!tech && menuItem(<><Tags className="w-3.5 h-3.5" /> Manage lists: categories</>, () => setManaging("categories"))}
                  {!tech && menuItem("Orders are on Procurement →", () => navigate("procurement"), "text-blue-400")}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {procurementMoved && !tech && (
        <div className="rounded-2xl p-4 mb-4 flex items-center justify-between gap-3 flex-wrap" style={G.card}>
          <p className="text-fg-2 text-body"><span className="text-ink font-extrabold">Procurement has moved.</span> Every order is now on the Procurement page, in the main menu.</p>
          <button onClick={() => navigate("procurement")} className="h-9 px-4 rounded-xl text-on-solid text-body font-bold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}>Open Procurement</button>
        </div>
      )}

      <div data-tour="inv-tabs" className="flex gap-1 mb-3 overflow-x-auto">
        {([{ id: "all", label: "All", color: "var(--color-fg)" }, ...STATUS_GROUPS] as { id: Tab; label: string; color: string }[]).map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={clsx("h-9 px-3 rounded-xl text-body font-bold whitespace-nowrap cursor-pointer flex items-center gap-1.5", tab === t.id ? "text-ink bg-ink/[0.10]" : "text-muted hover:text-ink")}>
            {t.label}<span className="px-1.5 rounded-md text-meta font-extrabold" style={{ color: themed(t.color), background: "rgba(var(--ink),0.06)" }}>{tabCounts[t.id]}</span>
          </button>
        ))}
      </div>

      <div data-tour="inv-filters" className="mb-4 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-md"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, model, serial, MAC, part #…" className="h-9 rounded-xl pl-9 w-full text-[14px] text-fg focus:outline-none" style={G.input} /></div>
          <select value={locationFilter} onChange={(e) => { setLocationFilter(e.target.value as "all" | ItemLocationType); setLocationWho("all"); }} className="h-9 rounded-xl px-2 text-body cursor-pointer" style={selectStyle} aria-label="Location">
            <option value="all">All locations</option>
            {(Object.keys(LOCATION_TYPE_LABELS) as ItemLocationType[]).map((t) => <option key={t} value={t}>{LOCATION_TYPE_LABELS[t]}</option>)}
          </select>
          {locationFilter === "vehicle" && (
            <select value={locationWho} onChange={(e) => setLocationWho(e.target.value)} className="h-9 rounded-xl px-2 text-body cursor-pointer" style={selectStyle} aria-label="Technician">
              <option value="all">All technicians</option>
              {technicians.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          )}
          {locationFilter === "client" && (
            <select value={locationWho} onChange={(e) => setLocationWho(e.target.value)} className="h-9 rounded-xl px-2 text-body cursor-pointer" style={selectStyle} aria-label="Client">
              <option value="all">All clients</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} · ${c.name}` : c.name}</option>)}
            </select>
          )}
          <button onClick={() => setMoreFilters((o) => !o)} className={clsx("flex items-center gap-1.5 h-9 px-3 rounded-xl text-body font-bold cursor-pointer", moreFilters || extraFilters ? "text-ink" : "text-fg-2")} style={G.btn}><SlidersHorizontal className="w-3.5 h-3.5" /> More filters{extraFilters ? ` (${extraFilters})` : ""}</button>
        </div>
        {moreFilters && (
          <div className="flex items-center gap-2 flex-wrap rounded-xl p-2" style={G.subtle}>
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="h-8 rounded-xl px-2 text-body cursor-pointer" style={selectStyle} aria-label="Category">
              <option value="all">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? " (archived)" : ""}</option>)}
            </select>
            <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} className="h-8 rounded-xl px-2 text-body cursor-pointer" style={selectStyle} aria-label="Project">
              <option value="all">Any project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button onClick={() => setLowStockOnly((v) => !v)} className={clsx("h-8 px-3 rounded-xl text-body font-bold cursor-pointer", lowStockOnly ? "text-c-amber-400" : "text-muted")} style={G.btn}>Low stock</button>
            <button onClick={() => setWarrantyOnly((v) => !v)} className={clsx("h-8 px-3 rounded-xl text-body font-bold cursor-pointer", warrantyOnly ? "text-c-pink-400" : "text-muted")} style={G.btn}>Warranty ends ≤ {WARRANTY_DAYS} days</button>
            {extraFilters > 0 && <button onClick={() => { setLowStockOnly(false); setWarrantyOnly(false); setCategoryFilter("all"); setProjectFilter("all"); }} className="h-8 px-2 text-muted hover:text-ink text-body cursor-pointer">Clear</button>}
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <EmptyState icon={PackageOpen} title="No inventory yet" description={tech ? "Stock arrives here on its own when an order is received." : "Stock arrives here on its own when an order is received on the Procurement page."} action={tech ? undefined : { label: "Open Procurement", onClick: () => navigate("procurement") }} />
      ) : products.length === 0 ? <EmptyState icon={Search} title="Nothing matches" description="Try another tab, or adjust the search or filters." /> : (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          <div className="flex items-center gap-2 px-3 py-2 text-muted text-meta" style={{ borderBottom: "1px solid rgba(var(--ink),0.06)" }}>{checkbox(shownIds, "Select all shown")} Select all shown</div>
          {products.map((p) => {
            const open = expanded.has(p.key);
            const first = p.all.find((i) => itemPhoto(i)) ?? p.all[0];
            const counts = productCounts(p.all);
            return (
              <div key={p.key} style={{ borderBottom: "1px solid rgba(var(--ink),0.05)" }}>
                <div data-tour="inv-row" onClick={() => toggleProduct(p.key)} className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-ink/[0.03]">
                  {checkbox(p.shown.map((i) => i.id), `Select all ${p.title}`)}
                  {open ? <ChevronDown className="w-4 h-4 text-muted flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted flex-shrink-0" />}
                  {thumb(first)}
                  <div className="min-w-0 flex-1">
                    <p className="text-ink text-[14px] font-extrabold truncate">{p.title} <DemoChip show={p.all.some((i) => i.isDemo)} /></p>
                    <p className="text-muted text-meta truncate">{[first.category, countsInWords(counts)].filter(Boolean).join(" · ")}</p>
                  </div>
                  {p.all.some(isLowStock) && badge("Low stock", "#fbbf24", "rgba(245,158,11,0.15)")}
                  {counts.attention > 0 && <span title="Needs attention"><AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" /></span>}
                </div>
                {open && p.shown.map(itemLine)}
              </div>
            );
          })}
        </div>
      )}

      {selected.size > 0 && (
        <div className="fixed bottom-4 inset-x-3 md:inset-x-auto md:left-1/2 md:-translate-x-1/2 z-[300] flex items-center gap-2 p-2 rounded-2xl flex-wrap" style={{ ...G.liquidGlass, background: "rgba(var(--panel),0.95)" }}>
          <span className="text-ink text-body font-bold px-2 whitespace-nowrap">{selected.size} selected</span>
          {!tech && <button onClick={() => setBatch("reserve")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-violet)" }}><FolderInput className="w-3.5 h-3.5" /> Assign to project</button>}
          {!tech && <button onClick={() => setBatch("move")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-cyan)" }}><MapPin className="w-3.5 h-3.5" /> Move</button>}
          <button onClick={() => setBatch("check_in")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}><Undo2 className="w-3.5 h-3.5" /> Return to storage</button>
          <button onClick={() => setBatch("mark_defective")} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-rose)" }}><AlertTriangle className="w-3.5 h-3.5" /> Report a problem</button>
          <button onClick={() => setSelected(new Set())} className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Clear selection"><X className="w-4 h-4 text-muted" /></button>
        </div>
      )}
    </div>
  );
}
