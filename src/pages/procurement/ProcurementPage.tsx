import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, ExternalLink, FileText, FolderKanban, LayoutGrid, Link2, List, MapPin, Package, Pencil, Plus, Search, Trash2, Truck, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { EmptyState } from "../../components/EmptyState";
import { OrderFormModal, ReceiveInto, STAGE_COLOR, StageModal, Overlay, orderProjectLabel } from "../../components/Procurement";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useCurrency, useRole, useSessionUser } from "../../lib/contexts";
import { copyLink, goTo, setUrl } from "../../lib/router";
import { fmtDay } from "../../lib/utils";
import { PO_STAGES, PO_STAGE_LABELS, stageIndex } from "../../../server/src/lib/procurementMath";
import type { OrderDocument, OrderInventoryItem, Page, PoStage, PurchaseOrder, TutorialStep } from "../../types";

// The Procurement page (EEST-001): every order in one place, as a board (a column per stage) or a
// list, with filters, a summary strip and an order panel. Techs see Projects-pipeline and stock
// orders with no money (the server leaves costs out); admins see costs and add orders.

export const PROCUREMENT_STEPS: TutorialStep[] = [
  { target: "proc-summary", title: "At a glance", description: "Open orders, what's arriving in the next 7 days, what's late, and what reached site this month. Click one to filter the page." },
  { target: "proc-filters", title: "Find an order", description: "Search by PO number, tracking number, item or supplier, or filter by client, project, supplier and stage." },
  { target: "proc-views", title: "Board or list", description: "The board has a column per stage; the list is a sortable table. Your choice is remembered." },
  { target: "proc-new", title: "New order", description: "Add an order for a project, or for warehouse stock with no project. Open any order to log updates, tick items received and attach its papers." },
];

type Summary = "open" | "arriving" | "late" | "delivered" | null;
type SortKey = "po" | "project" | "client" | "supplier" | "stage" | "ordered" | "expected" | "late";
const isOpen = (o: PurchaseOrder) => o.stage !== "received" && o.stage !== "on_site";
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const plusDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysLate = (o: PurchaseOrder) => (o.late && o.expectedArrival ? Math.round((Date.parse(todayISO()) - Date.parse(o.expectedArrival)) / 86400000) : 0);
const itemSummary = (o: PurchaseOrder) => o.items.length === 0 ? "No items" : o.items.length === 1 ? `${o.items[0].quantity} × ${o.items[0].description}` : `${o.items[0].quantity} × ${o.items[0].description} +${o.items.length - 1} more`;
const onSiteThisMonth = (o: PurchaseOrder) => {
  if (o.stage !== "on_site") return false;
  const ev = [...o.events].reverse().find((e) => e.stage === "on_site");
  const month = todayISO().slice(0, 7);
  return (ev ? new Date(ev.occurredAt).toISOString() : o.updatedAt).slice(0, 7) === month;
};
const selectStyle = { ...G.input, background: "#0d1117", color: "#e6edf3" };

export function ProcurementPage({ navigate }: { navigate: (p: Page) => void }) {
  useAutoTutorial("procurement", PROCUREMENT_STEPS);
  const admin = !isTechRole(useRole());
  const { email } = useSessionUser();
  const [orders, setOrders] = useState<PurchaseOrder[] | null>(null);
  // A dashboard click hands over a filter once ({ stage } or { late: true }); the address can too (?late=1, ?stage=).
  const [handoff] = useState<{ stage?: string; late?: boolean }>(() => {
    const q = new URLSearchParams(window.location.search);
    let h: { stage?: string; late?: boolean } = {};
    try { h = JSON.parse(localStorage.getItem("procurement_filter_once") || "{}"); } catch { /* none */ } finally { localStorage.removeItem("procurement_filter_once"); }
    return { stage: h.stage ?? q.get("stage") ?? undefined, late: h.late ?? q.get("late") === "1" };
  });
  const viewKey = `procurement_view:${email || "local"}`;
  const [view, setView] = useState<"board" | "list">(() => (localStorage.getItem(viewKey) === "list" ? "list" : "board"));
  useEffect(() => { localStorage.setItem(viewKey, view); }, [view, viewKey]);
  const [search, setSearch] = useState("");
  const [client, setClient] = useState("");
  const [project, setProject] = useState("");
  const [supplier, setSupplier] = useState("");
  const [stage, setStage] = useState<string>(handoff.stage ?? "");
  const [lateOnly, setLateOnly] = useState(!!handoff.late);
  const [summary, setSummary] = useState<Summary>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "expected", dir: 1 });
  const [openId, setOpenId] = useState<string | null>(() => localStorage.getItem("procurement_open_order"));
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => API.procurement.list().then(setOrders).catch(() => { setOrders([]); toast.error("Failed to load orders"); }), []);
  useEffect(() => { load(); }, [load]);

  // The address follows the open order and the late/stage filters (/procurement/<id>?late=1).
  const firstUrl = useRef(true);
  useEffect(() => {
    if (openId) localStorage.setItem("procurement_open_order", openId); else localStorage.removeItem("procurement_open_order");
    const q = new URLSearchParams({ ...(lateOnly ? { late: "1" } : {}), ...(stage ? { stage } : {}) }).toString();
    setUrl(`/procurement${openId ? `/${openId}` : ""}${q ? `?${q}` : ""}`, firstUrl.current ? "replace" : "push");
    firstUrl.current = false;
  }, [openId, lateOnly, stage]);

  const all = useMemo(() => orders ?? [], [orders]);
  const today = todayISO();
  const counts = useMemo(() => ({
    open: all.filter(isOpen).length,
    arriving: all.filter((o) => isOpen(o) && o.expectedArrival && o.expectedArrival >= today && o.expectedArrival <= plusDays(today, 7)).length,
    late: all.filter((o) => o.late).length,
    delivered: all.filter(onSiteThisMonth).length,
  }), [all, today]);
  const options = useMemo(() => ({
    clients: [...new Set(all.map((o) => o.client).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    projects: [...new Map(all.map((o) => [o.projectId ?? "stock", orderProjectLabel(o)])).entries()].sort((a, b) => a[1].localeCompare(b[1])),
    suppliers: [...new Set(all.map((o) => o.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
  }), [all]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = all.filter((o) =>
      (!q || [o.poNumber, o.trackingNumber, o.supplier, ...o.items.map((i) => i.description), ...o.items.map((i) => i.deviceName || "")].some((v) => v && v.toLowerCase().includes(q)))
      && (!client || o.client === client)
      && (!project || (o.projectId ?? "stock") === project)
      && (!supplier || o.supplier === supplier)
      && (!stage || o.stage === stage)
      && (!lateOnly || o.late)
      && (summary !== "open" || isOpen(o))
      && (summary !== "arriving" || (isOpen(o) && !!o.expectedArrival && o.expectedArrival >= today && o.expectedArrival <= plusDays(today, 7)))
      && (summary !== "delivered" || onSiteThisMonth(o)));
    const val = (o: PurchaseOrder): string | number => {
      switch (sort.key) {
        case "po": return o.poNumber.toLowerCase();
        case "project": return orderProjectLabel(o).toLowerCase();
        case "client": return o.client.toLowerCase();
        case "supplier": return o.supplier.toLowerCase();
        case "stage": return stageIndex(o.stage);
        case "ordered": return o.orderedDate || "9999";
        case "expected": return o.expectedArrival || "9999";
        case "late": return daysLate(o);
      }
    };
    return [...list].sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [all, search, client, project, supplier, stage, lateOnly, summary, today, sort]);

  // A summary tile filters the page; clicking it again clears that filter.
  const pickSummary = (s: Summary) => { const next = summary === s ? null : s; setSummary(next); setLateOnly(next === "late"); };
  const changed = (o: PurchaseOrder) => setOrders((p) => (p ?? []).map((x) => (x.id === o.id ? o : x)));
  const open = all.find((o) => o.id === openId) ?? null;
  const filtersOn = !!(search || client || project || supplier || stage || lateOnly || summary);
  const clearFilters = () => { setSearch(""); setClient(""); setProject(""); setSupplier(""); setStage(""); setLateOnly(false); setSummary(null); };

  const tiles: { key: Exclude<Summary, null>; label: string; value: number; color: string }[] = [
    { key: "open", label: "Open orders", value: counts.open, color: "#3b82f6" },
    { key: "arriving", label: "Arriving in 7 days", value: counts.arriving, color: "#8b5cf6" },
    { key: "late", label: "Late", value: counts.late, color: "#f43f5e" },
    { key: "delivered", label: "Delivered to site this month", value: counts.delivered, color: "#14b8a6" },
  ];

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full space-y-4">
      {adding && <OrderFormModal projectId={null} pickProject onClose={() => setAdding(false)} onSaved={(o) => { setAdding(false); setOrders((p) => [o, ...(p ?? [])]); setOpenId(o.id); }} />}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-white font-extrabold text-xl md:text-2xl tracking-tight">Procurement</h1>
        <div className="flex items-center gap-2">
          <div data-tour="proc-views" className="flex rounded-xl overflow-hidden" style={G.btn}>
            {(["board", "list"] as const).map((v) => (
              <button key={v} onClick={() => setView(v)} className={clsx("h-9 px-3 flex items-center gap-1.5 text-[13px] font-bold cursor-pointer", view === v ? "text-white bg-white/[0.10]" : "text-[#a3acb9]")}>{v === "board" ? <LayoutGrid className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}{v === "board" ? "Board" : "List"}</button>
            ))}
          </div>
          {admin && <button data-tour="proc-new" onClick={() => setAdding(true)} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> New order</button>}
        </div>
      </div>

      <div data-tour="proc-summary" className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        {tiles.map((t) => (
          <button key={t.key} onClick={() => pickSummary(t.key)} className="rounded-2xl p-3 md:p-4 text-left cursor-pointer transition-all" style={{ ...G.card, ...(summary === t.key ? { border: `1px solid ${t.color}` } : {}) }}>
            <p className="text-[#a3acb9] text-[12px] font-extrabold uppercase">{t.label}</p>
            <p className="text-2xl md:text-3xl font-extrabold mt-1" style={{ color: t.key === "late" && t.value ? "#fb7185" : "#fff" }}>{orders ? t.value : "…"}</p>
          </button>
        ))}
      </div>

      <div data-tour="proc-filters" className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-[340px]">
          <Search className="w-3.5 h-3.5 text-[#8b949e] absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="PO, tracking, item or supplier" className="w-full h-9 rounded-xl pl-8 pr-3 text-[13px] text-white" style={G.input} />
        </div>
        <select value={client} onChange={(e) => setClient(e.target.value)} className="h-9 rounded-xl px-2 text-[13px] cursor-pointer max-w-[180px]" style={selectStyle}><option value="">All clients</option>{options.clients.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select value={project} onChange={(e) => setProject(e.target.value)} className="h-9 rounded-xl px-2 text-[13px] cursor-pointer max-w-[220px]" style={selectStyle}><option value="">All projects</option>{options.projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        <select value={supplier} onChange={(e) => setSupplier(e.target.value)} className="h-9 rounded-xl px-2 text-[13px] cursor-pointer max-w-[180px]" style={selectStyle}><option value="">All suppliers</option>{options.suppliers.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        <select value={stage} onChange={(e) => setStage(e.target.value)} className="h-9 rounded-xl px-2 text-[13px] cursor-pointer" style={selectStyle}><option value="">All stages</option>{PO_STAGES.map((s) => <option key={s} value={s}>{PO_STAGE_LABELS[s]}</option>)}</select>
        <button onClick={() => { setLateOnly((v) => !v); if (summary === "late") setSummary(null); }} className={clsx("flex items-center gap-1 h-9 px-3 rounded-xl text-[13px] font-bold cursor-pointer", lateOnly ? "text-white" : "text-[#a3acb9]")} style={lateOnly ? { background: "#f43f5e" } : G.btn}><AlertTriangle className="w-3.5 h-3.5" /> Late only</button>
        {filtersOn && <button onClick={clearFilters} className="h-9 px-3 rounded-xl text-[13px] font-bold text-[#a3acb9] hover:text-white cursor-pointer">Clear</button>}
        <span className="text-[#a3acb9] text-[13px] ml-auto">{shown.length} of {all.length} orders</span>
      </div>

      {orders === null ? <p className="text-[#a3acb9] text-[13px]">Loading…</p>
        : all.length === 0 ? <EmptyState icon={Truck} title="No orders yet" description={admin ? "Add an order to track it from the supplier to site." : "An admin adds orders here."} />
        : shown.length === 0 ? <EmptyState icon={Truck} title="Nothing matches" description="Try other filters." />
        : view === "board" ? <Board orders={shown} onOpen={setOpenId} />
        : <OrderList orders={shown} sort={sort} onSort={(key) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))} onOpen={setOpenId} />}

      <AnimatePresence>
        {open && <OrderPanel key={open.id} order={open} admin={admin} navigate={navigate} onClose={() => setOpenId(null)} onChanged={changed} onDeleted={(id) => { setOrders((p) => (p ?? []).filter((x) => x.id !== id)); setOpenId(null); }} />}
      </AnimatePresence>
      {openId && orders && !open && <OrderGone onClose={() => setOpenId(null)} />}
    </div>
  );
}

function LateTag() {
  return <span className="inline-flex items-center gap-1 px-2 h-5 rounded-full text-[11px] font-extrabold text-white" style={{ background: "#f43f5e" }}><AlertTriangle className="w-3 h-3" /> Late</span>;
}

// A column per stage; on a phone the columns scroll sideways.
function Board({ orders, onOpen }: { orders: PurchaseOrder[]; onOpen: (id: string) => void }) {
  return (
    <div className="flex gap-3 overflow-x-auto pb-2 snap-x" style={{ scrollbarWidth: "thin" }}>
      {PO_STAGES.map((s) => {
        const col = orders.filter((o) => o.stage === s);
        return (
          <div key={s} className="flex-shrink-0 w-[272px] md:w-auto md:flex-1 md:min-w-[230px] snap-start">
            <div className="flex items-center gap-2 mb-2 px-1"><span className="w-2.5 h-2.5 rounded-full" style={{ background: STAGE_COLOR[s] }} /><span className="text-white text-[13px] font-extrabold">{PO_STAGE_LABELS[s]}</span><span className="text-[#a3acb9] text-[12px] font-bold">{col.length}</span></div>
            <div className="space-y-2">
              {col.map((o) => (
                <button key={o.id} onClick={() => onOpen(o.id)} className="w-full text-left rounded-xl p-3 cursor-pointer hover:bg-white/[0.04]" style={{ ...G.card, ...(o.late ? { border: "1px solid rgba(244,63,94,0.6)" } : {}) }}>
                  <div className="flex items-center justify-between gap-2"><span className="text-white text-[13px] font-extrabold truncate">{o.supplier || "Supplier not set"}</span>{o.late && <LateTag />}</div>
                  <p className="text-[#a3acb9] text-[12px] truncate mt-0.5">{orderProjectLabel(o)}{o.client ? ` · ${o.client}` : ""}</p>
                  <p className="text-[#c9d1d9] text-[12px] truncate mt-1">{itemSummary(o)}</p>
                  <p className="text-[12px] mt-1" style={{ color: o.late ? "#fb7185" : "#a3acb9" }}>{o.poNumber ? `PO ${o.poNumber} · ` : ""}{o.expectedArrival ? `ETA ${fmtDay(o.expectedArrival)}` : "No ETA"}</p>
                </button>
              ))}
              {col.length === 0 && <p className="text-[#6e7681] text-[12px] px-1">None</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// A sortable table; on a phone each row stacks into a card.
function OrderList({ orders, sort, onSort, onOpen }: { orders: PurchaseOrder[]; sort: { key: SortKey; dir: 1 | -1 }; onSort: (k: SortKey) => void; onOpen: (id: string) => void }) {
  const cols: { key: SortKey | null; label: string }[] = [
    { key: "po", label: "PO" }, { key: "project", label: "Project" }, { key: "client", label: "Client" }, { key: "supplier", label: "Supplier" }, { key: null, label: "Items" },
    { key: "stage", label: "Stage" }, { key: "ordered", label: "Ordered" }, { key: "expected", label: "Expected" }, { key: "late", label: "Days late" }, { key: null, label: "Tracking" },
  ];
  const Tracking = ({ o }: { o: PurchaseOrder }) => o.trackingNumber ? (o.trackingUrl ? <a href={o.trackingUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-0.5 text-blue-400 hover:underline">{o.trackingNumber}<ExternalLink className="w-3 h-3" /></a> : <span>{o.trackingNumber}</span>) : <span className="text-[#6e7681]">—</span>;
  return (
    <>
      <div className="hidden md:block rounded-2xl overflow-x-auto" style={G.card}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[#a3acb9] text-[12px] font-extrabold uppercase" style={{ borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
              {cols.map((c) => (
                <th key={c.label} className="px-3 py-2.5 whitespace-nowrap">
                  {c.key ? <button onClick={() => onSort(c.key!)} className="inline-flex items-center gap-1 cursor-pointer hover:text-white">{c.label}{sort.key === c.key && (sort.dir === 1 ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}</button> : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} onClick={() => onOpen(o.id)} className="cursor-pointer hover:bg-white/[0.03] text-[#c9d1d9]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <td className="px-3 py-2.5 text-white font-bold whitespace-nowrap">{o.poNumber || "—"}</td>
                <td className="px-3 py-2.5 max-w-[200px] truncate">{orderProjectLabel(o)}</td>
                <td className="px-3 py-2.5 max-w-[160px] truncate">{o.client || "—"}</td>
                <td className="px-3 py-2.5 max-w-[160px] truncate">{o.supplier || "—"}</td>
                <td className="px-3 py-2.5 max-w-[240px] truncate">{itemSummary(o)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: STAGE_COLOR[o.stage] }} />{PO_STAGE_LABELS[o.stage]}</span></td>
                <td className="px-3 py-2.5 whitespace-nowrap">{fmtDay(o.orderedDate)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap" style={{ color: o.late ? "#fb7185" : undefined }}>{fmtDay(o.expectedArrival)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">{o.late ? <span className="text-rose-400 font-bold">{daysLate(o)}</span> : <span className="text-[#6e7681]">—</span>}</td>
                <td className="px-3 py-2.5 whitespace-nowrap"><Tracking o={o} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="md:hidden space-y-2">
        {orders.map((o) => (
          <button key={o.id} onClick={() => onOpen(o.id)} className="w-full text-left rounded-xl p-3 cursor-pointer" style={{ ...G.card, ...(o.late ? { border: "1px solid rgba(244,63,94,0.6)" } : {}) }}>
            <div className="flex items-center justify-between gap-2"><span className="text-white text-[14px] font-extrabold truncate">{o.poNumber ? `PO ${o.poNumber}` : o.supplier || "Order"}</span>{o.late ? <span className="text-rose-400 text-[12px] font-bold">{daysLate(o)} days late</span> : <span className="text-[#a3acb9] text-[12px]">{PO_STAGE_LABELS[o.stage]}</span>}</div>
            <p className="text-[#a3acb9] text-[12px] mt-0.5">{orderProjectLabel(o)}{o.client ? ` · ${o.client}` : ""} · {o.supplier || "No supplier"}</p>
            <p className="text-[#c9d1d9] text-[12px] mt-1">{itemSummary(o)}</p>
            <p className="text-[#a3acb9] text-[12px] mt-1">Ordered {fmtDay(o.orderedDate)} · Expected {fmtDay(o.expectedArrival)}{o.trackingNumber ? ` · ${o.trackingNumber}` : ""}</p>
          </button>
        ))}
      </div>
    </>
  );
}

function OrderGone({ onClose }: { onClose: () => void }) {
  return (
    <Overlay onClose={onClose}>
      <h3 className="text-white text-[16px] font-extrabold">This order is no longer available</h3>
      <p className="text-[#a3acb9] text-[14px]">It may have been deleted, or it's on a project you can't see.</p>
      <button onClick={onClose} className="w-full h-10 rounded-xl text-white text-[14px] font-bold cursor-pointer" style={{ background: "#3b82f6" }}>See all orders</button>
    </Overlay>
  );
}

// The order panel: items (tick received), timeline and Log update, shipping details, documents,
// costs (admins), the inventory it created, and links.
function OrderPanel({ order, admin, navigate, onClose, onChanged, onDeleted }: { order: PurchaseOrder; admin: boolean; navigate: (p: Page) => void; onClose: () => void; onChanged: (o: PurchaseOrder) => void; onDeleted: (id: string) => void }) {
  const { fmtCents } = useCurrency();
  const [logging, setLogging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [receiving, setReceiving] = useState<string | null>(null);
  const [receiveAt, setReceiveAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [docs, setDocs] = useState<OrderDocument[] | null>(null);
  const [stock, setStock] = useState<OrderInventoryItem[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const at = stageIndex(order.stage);
  const canLog = admin || at < PO_STAGES.length - 1;
  const loadStock = useCallback(() => { API.procurement.inventory(order.id).then(setStock).catch(() => setStock([])); }, [order.id]);
  useEffect(() => { loadStock(); }, [loadStock, order.updatedAt]);
  useEffect(() => { if (admin) API.procurement.documents(order.id).then(setDocs).catch(() => setDocs([])); }, [admin, order.id]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !logging && !editing && !receiving) onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose, logging, editing, receiving]);

  const receiveItem = async (itemId: string) => {
    setBusy(true);
    try { onChanged(await API.procurement.receiveItem(order.id, itemId, receiveAt || undefined)); setReceiving(null); toast.success("Item received into inventory"); }
    catch { toast.error("Couldn't receive that item"); }
    finally { setBusy(false); }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      try { const d = await API.procurement.uploadDocument(order.id, f); setDocs((p) => [d, ...(p ?? [])]); toast.success(`${f.name} attached`); }
      catch { toast.error(`Couldn't attach ${f.name}`); }
    }
  };
  const del = async () => { setDeleting(false); try { await API.procurement.delete(order.id); onDeleted(order.id); toast.success("Order deleted"); } catch { toast.error("Failed to delete the order"); } };
  const openProject = () => { if (!order.projectId) return; localStorage.setItem("active_project_id", order.projectId); localStorage.setItem("pd_tab", "procurement"); navigate("project-detail"); };
  const openItem = (id: string) => { localStorage.setItem("active_inventory_item_id", id); goTo("/inventory"); };
  const receivingItem = order.items.find((i) => i.id === receiving);
  const section = "rounded-xl p-3.5 space-y-2";
  const h = "text-[#a3acb9] text-[12px] font-extrabold uppercase";

  return (
    <div className="fixed inset-0 z-[300] flex justify-end" onClick={onClose}>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0" style={{ background: "rgba(0,0,0,0.5)" }} />
      <motion.aside initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }} transition={{ type: "spring", damping: 30, stiffness: 320 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[560px] h-full overflow-y-auto p-4 md:p-5 space-y-3" style={{ ...G.liquidGlass, borderRadius: 0 }}>
        {logging && <StageModal order={order} admin={admin} onClose={() => setLogging(false)} onSaved={(o) => { setLogging(false); onChanged(o); }} />}
        {editing && <OrderFormModal projectId={order.projectId} order={order} onClose={() => setEditing(false)} onSaved={(o) => { setEditing(false); onChanged(o); }} />}
        <ConfirmDialog open={deleting} title="Delete order?" message="The order and its timeline are deleted. Stock already received stays in inventory." onConfirm={del} onCancel={() => setDeleting(false)} />
        {receivingItem && (
          <Overlay onClose={() => setReceiving(null)}>
            <h3 className="text-white text-[16px] font-extrabold">Receive {receivingItem.quantity} × {receivingItem.description}</h3>
            <p className="text-[#a3acb9] text-[13px]">It goes into inventory now, {order.projectId ? `reserved to ${order.projectName}` : "as available stock"}. The rest of the order follows when it's received.</p>
            <ReceiveInto orderId={order.id} onlyItemId={receivingItem.id} onLocation={setReceiveAt} />
            <div className="flex gap-2 pt-1">
              <button onClick={() => setReceiving(null)} className="flex-1 h-10 rounded-xl text-[#a3acb9] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
              <button disabled={busy} onClick={() => receiveItem(receivingItem.id!)} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#10b981" }}>Receive</button>
            </div>
          </Overlay>
        )}

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap"><Truck className="w-4 h-4 text-[#a3acb9]" /><h2 className="text-white text-[18px] font-extrabold">{order.supplier || "Supplier not set"}</h2>{order.late && <LateTag />}</div>
            <p className="text-[#a3acb9] text-[13px] mt-0.5">{order.poNumber ? `PO ${order.poNumber} · ` : ""}{orderProjectLabel(order)}{order.client ? ` · ${order.client}` : ""}</p>
          </div>
          <button onClick={onClose} className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer flex-shrink-0" aria-label="Close"><X className="w-4 h-4 text-[#a3acb9]" /></button>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {canLog && <button onClick={() => setLogging(true)} className="h-9 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}>Log update</button>}
          {order.projectId && <button onClick={openProject} className="h-9 px-3 rounded-xl text-white text-[13px] font-bold cursor-pointer flex items-center gap-1.5" style={G.btn}><FolderKanban className="w-3.5 h-3.5" /> Open project</button>}
          <button onClick={() => copyLink(`/procurement/${order.id}`)} className="h-9 px-3 rounded-xl text-white text-[13px] font-bold cursor-pointer flex items-center gap-1.5" style={G.btn}><Link2 className="w-3.5 h-3.5" /> Copy link</button>
          {admin && <button onClick={() => setEditing(true)} className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Edit order"><Pencil className="w-3.5 h-3.5 text-[#a3acb9]" /></button>}
          {admin && <button onClick={() => setDeleting(true)} className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Delete order"><Trash2 className="w-3.5 h-3.5 text-[#a3acb9]" /></button>}
        </div>

        <div className="grid grid-cols-5 gap-1">
          {PO_STAGES.map((s, i) => (
            <div key={s}><div className="h-1.5 rounded-full" style={{ background: i <= at ? (order.late ? "#f43f5e" : STAGE_COLOR[order.stage]) : "rgba(255,255,255,0.08)" }} /><p className={clsx("text-[11px] mt-1 truncate", i === at ? "text-white font-bold" : "text-[#a3acb9]")}>{PO_STAGE_LABELS[s]}</p></div>
          ))}
        </div>

        <div className={section} style={G.subtle}>
          <p className={h}>Items</p>
          {order.items.map((it) => (
            <div key={it.id} className="flex items-center gap-2.5">
              <button disabled={!!it.receivedAt} onClick={() => setReceiving(it.id!)} title={it.receivedAt ? "In inventory" : "Tick when this item arrives: it goes into inventory now"} className={clsx("w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0", it.receivedAt ? "bg-emerald-500" : "border-2 border-[#6e7681] hover:border-white cursor-pointer")}>{it.receivedAt && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}</button>
              <span className="flex-1 min-w-0 text-[13px] text-[#c9d1d9]">{it.quantity} × {it.description}{it.deviceName && it.deviceName !== it.description && <span className="text-[#a3acb9]"> ({it.deviceName})</span>}{it.receivedAt && <span className="text-emerald-400 text-[12px]"> · received {fmtDay(it.receivedAt)}</span>}</span>
              {admin && it.unitCost != null && <span className="text-[#a3acb9] text-[13px] whitespace-nowrap">{fmtCents(it.unitCost)} ea</span>}
            </div>
          ))}
        </div>

        <div className={section} style={G.subtle}>
          <p className={h}>Shipping</p>
          <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-[13px]">
            <dt className="text-[#a3acb9]">PO number</dt><dd className="text-white">{order.poNumber || "—"}</dd>
            <dt className="text-[#a3acb9]">Carrier</dt><dd className="text-white">{order.carrier || "—"}</dd>
            <dt className="text-[#a3acb9]">Tracking</dt><dd className="text-white">{order.trackingNumber ? (order.trackingUrl ? <a href={order.trackingUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-400 hover:underline">{order.trackingNumber}<ExternalLink className="w-3 h-3" /></a> : order.trackingNumber) : "—"}</dd>
            <dt className="text-[#a3acb9]">Ordered</dt><dd className="text-white">{fmtDay(order.orderedDate, { year: true })}</dd>
            <dt className="text-[#a3acb9]">Expected</dt><dd style={{ color: order.late ? "#fb7185" : "#fff" }}>{fmtDay(order.expectedArrival, { year: true })}{order.late ? ` · ${daysLate(order)} days late` : ""}</dd>
          </dl>
          {order.notes && <p className="text-[#a3acb9] text-[13px] whitespace-pre-line pt-1">{order.notes}</p>}
        </div>

        {admin && order.total !== undefined && (
          <div className={section} style={G.subtle}>
            <p className={h}>Costs</p>
            <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-[13px]">
              <dt className="text-[#a3acb9]">Items</dt><dd className="text-white">{fmtCents(order.items.reduce((s, i) => s + i.quantity * (i.unitCost || 0), 0))}</dd>
              <dt className="text-[#a3acb9]">Shipping</dt><dd className="text-white">{order.shippingCost != null ? fmtCents(order.shippingCost) : "—"}</dd>
              <dt className="text-[#a3acb9]">Duties/other</dt><dd className="text-white">{order.otherCosts != null ? fmtCents(order.otherCosts) : "—"}</dd>
              <dt className="text-[#a3acb9] font-bold">Order total</dt><dd className="text-white font-extrabold">{fmtCents(order.total)}</dd>
            </dl>
          </div>
        )}

        <div className={section} style={G.subtle}>
          <p className={h}>Timeline</p>
          <ol className="ml-1 border-l pl-4 space-y-2" style={{ borderColor: "rgba(255,255,255,0.12)" }}>
            {[...order.events].reverse().map((e) => (
              <li key={e.id} className="relative">
                <span className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full" style={{ background: STAGE_COLOR[e.stage as PoStage] }} />
                <p className="text-white text-[13px] font-bold">{PO_STAGE_LABELS[e.stage as PoStage]} <span className="text-[#a3acb9] font-normal">· {new Date(e.occurredAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</span></p>
                <p className="text-[#a3acb9] text-[12px]">{e.location && <><MapPin className="inline w-3 h-3" /> {e.location} · </>}{e.loggedBy || "Unknown"}{e.note && <> · {e.note}</>}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className={section} style={G.subtle}>
          <p className={h}>In inventory</p>
          {stock.length === 0 ? <p className="text-[#a3acb9] text-[13px]">Nothing received yet. Items go into inventory when ticked, or when the order reaches Received.</p> : (
            <div className="space-y-1">{stock.map((i) => (
              <button key={i.id} onClick={() => openItem(i.id)} className="w-full flex items-center gap-2 text-left text-[13px] text-[#c9d1d9] hover:text-white cursor-pointer"><Package className="w-3.5 h-3.5 text-violet-400 flex-shrink-0" /><span className="truncate">{i.name}{i.serialNumber ? ` (${i.serialNumber})` : ""}</span><span className="text-[#a3acb9] ml-auto">{i.kind === "bulk" ? `+${i.quantity}` : "unit"}</span></button>
            ))}</div>
          )}
        </div>

        {admin && (
          <div className={section} style={G.subtle}>
            <div className="flex items-center justify-between"><p className={h}>Documents</p><button onClick={() => fileRef.current?.click()} className="h-8 px-3 rounded-lg text-white text-[12px] font-bold cursor-pointer flex items-center gap-1" style={G.btn}><Upload className="w-3 h-3" /> Attach</button></div>
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
            {docs === null ? <p className="text-[#a3acb9] text-[13px]">Loading…</p> : docs.length === 0 ? <p className="text-[#a3acb9] text-[13px]">Attach the PO, invoice and shipping papers. They're kept in the project's Procurement folder.</p> : (
              <div className="space-y-1">{docs.map((d) => (
                <div key={d.id} className="flex items-center gap-2 text-[13px]">
                  <FileText className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
                  <a href={d.fileUrl} target="_blank" rel="noreferrer" className="truncate text-[#c9d1d9] hover:text-white hover:underline">{d.filename}</a>
                  <span className="text-[#a3acb9] ml-auto whitespace-nowrap">{fmtDay(d.createdAt)}</span>
                  <button onClick={async () => { try { await API.procurement.deleteDocument(order.id, d.id); setDocs((p) => (p ?? []).filter((x) => x.id !== d.id)); } catch { toast.error("Couldn't remove it"); } }} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer" aria-label="Remove document"><Trash2 className="w-3 h-3 text-rose-400" /></button>
                </div>
              ))}</div>
            )}
          </div>
        )}
      </motion.aside>
    </div>
  );
}
