import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { AlertTriangle, ExternalLink, MapPin, Pencil, Plus, Trash2, Truck, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../api";
import { G } from "../lib/constants";
import { isTechRole, useCurrency, useRole } from "../lib/contexts";
import { fmtDay } from "../lib/utils";
import { CARRIERS, PO_STAGES, PO_STAGE_LABELS, stageIndex } from "../../server/src/lib/procurementMath";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptyState } from "./EmptyState";
import type { CatalogDevice, InventoryLocation, PoStage, Project, PurchaseOrder, PurchaseOrderInput, PurchaseOrderItem, ReceivePreviewLine } from "../types";

// Procurement tracking (F27): a shipment-style card per order, the stage log, and the admin order
// form. Used by Project Detail's Procurement tab and the Procurement page (EEST-001). Costs only ever
// arrive for admins (the server leaves them out for Tech).

export const orderProjectLabel = (o: PurchaseOrder) => o.projectId ? (o.projectName || "Project") : "Stock (no project)";

export const STAGE_COLOR: Record<PoStage, string> = { ordered: "#8b949e", shipped: "#3b82f6", arrived_jamaica: "#8b5cf6", received: "#10b981", on_site: "#14b8a6" };
const selectStyle = { ...G.input, background: "#0d1117", color: "#e6edf3" };
const fieldCls = "mt-1 w-full h-9 rounded-lg px-3 text-body text-white";

export function Overlay({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className={clsx("relative z-10 w-full rounded-2xl p-6 space-y-3 max-h-[90vh] overflow-y-auto", wide ? "max-w-[720px]" : "max-w-[420px]")} style={G.liquidGlass}>
        {children}
      </motion.div>
    </div>
  );
}

// Where the items will go when they're received (EEST-001): a "Receive into" location, and for each
// line the tracked units it becomes or the bulk item it adds to (or a new item).
export function ReceiveInto({ orderId, onLocation, onlyItemId }: { orderId: string; onLocation: (id: string) => void; onlyItemId?: string }) {
  const [locations, setLocations] = useState<InventoryLocation[]>([]);
  const [location, setLocation] = useState("");
  const [preview, setPreview] = useState<ReceivePreviewLine[] | null>(null);
  useEffect(() => {
    API.inventory.locations().then((ls) => { const open = ls.filter((l) => !l.archived); setLocations(open); const d = open.find((l) => l.isDefault) ?? open[0]; if (d) { setLocation(d.id); onLocation(d.id); } }).catch(() => setLocations([]));
    API.procurement.receivePreview(orderId).then(setPreview).catch(() => setPreview([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);
  const lines = (preview ?? []).filter((l) => !onlyItemId || l.itemId === onlyItemId);
  return (
    <div className="space-y-2">
      {locations.length > 0 && (
        <label className="block text-[#a3acb9] text-meta font-bold">Receive into
          <select value={location} onChange={(e) => { setLocation(e.target.value); onLocation(e.target.value); }} className={fieldCls} style={selectStyle}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.isDefault ? " (default)" : ""}</option>)}</select>
        </label>
      )}
      {preview === null ? <p className="text-[#a3acb9] text-meta">Checking the items…</p> : lines.length > 0 && (
        <div className="rounded-lg p-2.5 space-y-1" style={G.subtle}>
          {lines.map((l) => (
            <p key={l.itemId} className="text-meta text-[#c9d1d9]">{l.quantity} × {l.description} <span className="text-[#a3acb9]">→ {l.kind === "unit" ? `${l.quantity} tracked unit${l.quantity === 1 ? "" : "s"}${l.deviceName ? ` of ${l.deviceName}` : ""}` : l.match ? <>adds to <span className="text-white font-bold">{l.match.name}</span></> : <span className="text-amber-300 font-bold">new item</span>}</span></p>
          ))}
        </div>
      )}
    </div>
  );
}

// Log a stage: forward for anyone, back only for an admin (the server checks too).
export function StageModal({ order, admin, onClose, onSaved }: { order: PurchaseOrder; admin: boolean; onClose: () => void; onSaved: (o: PurchaseOrder) => void }) {
  const next = PO_STAGES[Math.min(stageIndex(order.stage) + 1, PO_STAGES.length - 1)];
  const [stage, setStage] = useState<PoStage>(next);
  const [when, setWhen] = useState(() => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); });
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [receiveAt, setReceiveAt] = useState("");
  const choices = PO_STAGES.filter((s) => admin ? s !== order.stage : stageIndex(s) > stageIndex(order.stage));
  const back = stageIndex(stage) < stageIndex(order.stage);
  const save = async () => {
    setSaving(true);
    try { onSaved(await API.procurement.logStage(order.id, { stage, occurredAt: new Date(when).toISOString(), location, note, locationId: receiveAt || undefined })); toast.success(`Logged: ${PO_STAGE_LABELS[stage]}`); }
    catch { toast.error("Failed to log the stage"); setSaving(false); }
  };
  return (
    <Overlay onClose={onClose}>
      <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">Log a stage</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      <label className="block text-[#8b949e] text-meta font-bold">Stage
        <select value={stage} onChange={(e) => setStage(e.target.value as PoStage)} className={fieldCls} style={selectStyle}>{choices.map((s) => <option key={s} value={s}>{PO_STAGE_LABELS[s]}{stageIndex(s) < stageIndex(order.stage) ? " (correction)" : ""}</option>)}</select>
      </label>
      {back && <p className="text-amber-400 text-meta">This moves the order back from {PO_STAGE_LABELS[order.stage]}. Stock already received stays in inventory.</p>}
      {(stage === "received" || stage === "on_site") && order.items.some((i) => !i.receivedAt) && <>
        <p className="text-emerald-400 text-meta">{order.items.some((i) => i.receivedAt) ? "The items not yet received" : "The items"} go into inventory, {order.projectId ? `reserved to ${order.projectName}` : "as available stock"}.</p>
        <ReceiveInto orderId={order.id} onLocation={setReceiveAt} />
      </>}
      <label className="block text-[#8b949e] text-meta font-bold">Date and time<input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={fieldCls} style={{ ...G.input, colorScheme: "dark" }} /></label>
      <label className="block text-[#8b949e] text-meta font-bold">Location<input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Miami, Kingston Wharves" className={fieldCls} style={G.input} /></label>
      <label className="block text-[#8b949e] text-meta font-bold">Note<textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="mt-1 w-full rounded-lg px-3 py-2 text-body text-white" style={G.input} /></label>
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={saving || !choices.length} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#3b82f6" }}>Log {PO_STAGE_LABELS[stage]}</button>
      </div>
    </Overlay>
  );
}

// New / edit order (admin). Amounts are entered in USD. pickProject (the Procurement page): choose the
// project, or "Stock (no project)" for warehouse stock.
// changeOrder (EEST-020): a new order made from an approved change order, linked to it.
export function OrderFormModal({ projectId, order, onClose, onSaved, pickProject, changeOrder }: { projectId: string | null; order?: PurchaseOrder; onClose: () => void; onSaved: (o: PurchaseOrder) => void; pickProject?: boolean; changeOrder?: { id: string; title: string } }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [chosenProject, setChosenProject] = useState<string>(projectId ?? "");
  useEffect(() => { if (pickProject && !order) API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project" && p.projectStage !== "complete").sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setProjects([])); }, [pickProject, order]);
  const [f, setF] = useState<PurchaseOrderInput>(() => ({
    supplier: order?.supplier ?? "", poNumber: order?.poNumber ?? "", carrier: order?.carrier ?? "", carrierUrl: order?.carrierUrl ?? "", trackingNumber: order?.trackingNumber ?? "",
    orderedDate: order?.orderedDate ?? new Date().toISOString().slice(0, 10), expectedArrival: order?.expectedArrival ?? "", notes: order?.notes ?? "",
    shippingCost: order?.shippingCost ?? null, otherCosts: order?.otherCosts ?? null,
  }));
  const [items, setItems] = useState<PurchaseOrderItem[]>(() => order?.items.map((i) => ({ ...i })) ?? [{ description: "", quantity: 1, unitCost: null }]);
  const [devices, setDevices] = useState<CatalogDevice[]>([]);
  const [saving, setSaving] = useState(false);
  const itemsLocked = !!order?.items.some((i) => i.receivedAt);
  useEffect(() => { API.devices.list().then(setDevices).catch(() => setDevices([])); }, []);
  const set = (k: keyof PurchaseOrderInput, v: unknown) => setF((p) => ({ ...p, [k]: v }));
  const setItem = (n: number, patch: Partial<PurchaseOrderItem>) => setItems((p) => p.map((it, i) => (i === n ? { ...it, ...patch } : it)));
  const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
  const save = async () => {
    const body: PurchaseOrderInput = { ...f, ...(changeOrder && !order ? { changeOrderId: changeOrder.id } : {}), ...(itemsLocked ? {} : { items: items.filter((i) => i.description.trim()).map((i) => ({ description: i.description, quantity: Number(i.quantity) || 1, unitCost: i.unitCost ?? null, deviceId: i.deviceId || undefined })) }) };
    if (!itemsLocked && !body.items?.length) { toast.error("Add at least one item"); return; }
    setSaving(true);
    try { onSaved(order ? await API.procurement.update(order.id, body) : await API.procurement.create(pickProject ? (chosenProject || null) : projectId, body)); toast.success(order ? "Order saved" : "Order added"); }
    catch (e) { toast.error(e instanceof Error && e.message.includes("409") ? "Items already in inventory can't change" : "Failed to save the order"); setSaving(false); }
  };
  const input = (k: keyof PurchaseOrderInput, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-[#8b949e] text-meta font-bold">{label}
      <input value={(f[k] as string | number | null | undefined) ?? ""} onChange={(e) => set(k, props.type === "number" ? numOrNull(e.target.value) : e.target.value)} className={fieldCls} style={{ ...G.input, colorScheme: "dark" }} {...props} />
    </label>
  );
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">{order ? "Edit order" : changeOrder ? `New order for change order: ${changeOrder.title}` : "New order"}</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      {pickProject && !order && (
        <label className="block text-[#a3acb9] text-meta font-bold">Project
          <select value={chosenProject} onChange={(e) => setChosenProject(e.target.value)} className={fieldCls} style={selectStyle}>
            <option value="">Stock (no project)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client}</option>)}
          </select>
        </label>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {input("supplier", "Supplier", { placeholder: "e.g. ADI Global" })}
        {input("poNumber", "PO number")}
        <label className="block text-[#8b949e] text-meta font-bold">Carrier
          <select value={f.carrier ?? ""} onChange={(e) => set("carrier", e.target.value)} className={fieldCls} style={selectStyle}><option value="">—</option>{CARRIERS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        </label>
        {input("trackingNumber", "Tracking number")}
        {f.carrier === "Other" && <div className="sm:col-span-2">{input("carrierUrl", "Tracking link", { placeholder: "https://…" })}</div>}
        {input("orderedDate", "Ordered", { type: "date" })}
        {input("expectedArrival", "Expected arrival", { type: "date" })}
        {input("shippingCost", "Shipping (US$)", { type: "number", min: 0, step: "0.01" })}
        {input("otherCosts", "Duties and other costs (US$)", { type: "number", min: 0, step: "0.01" })}
      </div>
      <div>
        <p className="text-[#8b949e] text-meta font-bold mb-1">Items{itemsLocked && " (already in inventory, so they can't change)"}</p>
        <div className="space-y-2">
          {items.map((it, n) => (
            <div key={n} className="grid grid-cols-[1fr_70px_100px_32px] gap-2 items-start">
              <div className="space-y-1">
                <input disabled={itemsLocked} value={it.description} onChange={(e) => setItem(n, { description: e.target.value })} placeholder="Description" className="w-full h-9 rounded-lg px-3 text-body text-white disabled:opacity-60" style={G.input} />
                <select disabled={itemsLocked} value={it.deviceId ?? ""} onChange={(e) => { const d = devices.find((x) => x.id === e.target.value); setItem(n, { deviceId: e.target.value || undefined, ...(d && !it.description ? { description: `${d.manufacturer} ${d.model}` } : {}) }); }} className="w-full h-8 rounded-lg px-2 text-meta disabled:opacity-60" style={selectStyle}>
                  <option value="">No Device Library model (bulk stock)</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.manufacturer} {d.model} (tracked units)</option>)}
                </select>
              </div>
              <input disabled={itemsLocked} type="number" min={1} value={it.quantity} onChange={(e) => setItem(n, { quantity: Number(e.target.value) })} title="Quantity" className="h-9 rounded-lg px-2 text-body text-white disabled:opacity-60" style={G.input} />
              <input disabled={itemsLocked} type="number" min={0} step="0.01" value={it.unitCost ?? ""} onChange={(e) => setItem(n, { unitCost: numOrNull(e.target.value) })} placeholder="Unit US$" title="Unit cost (US$)" className="h-9 rounded-lg px-2 text-body text-white disabled:opacity-60" style={G.input} />
              <button disabled={itemsLocked || items.length === 1} onClick={() => setItems((p) => p.filter((_, i) => i !== n))} className="h-9 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-30" style={G.btn} aria-label="Remove item"><Trash2 className="w-3.5 h-3.5 text-[#8b949e]" /></button>
            </div>
          ))}
        </div>
        {!itemsLocked && <button onClick={() => setItems((p) => [...p, { description: "", quantity: 1, unitCost: null }])} className="mt-2 flex items-center gap-1 h-8 px-3 rounded-lg text-[#c9d1d9] text-meta font-bold cursor-pointer" style={G.btn}><Plus className="w-3 h-3" /> Item</button>}
      </div>
      <label className="block text-[#8b949e] text-meta font-bold">Notes<textarea value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} rows={2} className="mt-1 w-full rounded-lg px-3 py-2 text-body text-white" style={G.input} /></label>
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={saving} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#3b82f6" }}>{order ? "Save" : "Add order"}</button>
      </div>
    </Overlay>
  );
}

export function OrderCard({ order, showProject, onChanged, onDeleted }: { order: PurchaseOrder; showProject?: boolean; onChanged: (o: PurchaseOrder) => void; onDeleted: (id: string) => void }) {
  const admin = !isTechRole(useRole());
  const { fmtCents } = useCurrency();
  const [logging, setLogging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  const at = stageIndex(order.stage);
  const canLog = admin || at < PO_STAGES.length - 1;
  const del = async () => { setDeleting(false); try { await API.procurement.delete(order.id); onDeleted(order.id); toast.success("Order deleted"); } catch { toast.error("Failed to delete the order"); } };
  return (
    <div className="rounded-2xl p-4" style={{ ...G.card, ...(order.late ? { border: "1px solid rgba(244,63,94,0.6)" } : {}) }}>
      {logging && <StageModal order={order} admin={admin} onClose={() => setLogging(false)} onSaved={(o) => { setLogging(false); onChanged(o); }} />}
      {editing && <OrderFormModal projectId={order.projectId} order={order} onClose={() => setEditing(false)} onSaved={(o) => { setEditing(false); onChanged(o); }} />}
      <ConfirmDialog open={deleting} title="Delete order?" message="The order and its timeline are deleted. Stock already received stays in inventory." onConfirm={del} onCancel={() => setDeleting(false)} />
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Truck className="w-4 h-4 text-[#8b949e]" />
            <span className="text-white text-[15px] font-extrabold">{order.supplier || "Supplier not set"}</span>
            {order.poNumber && <span className="text-[#8b949e] text-body">PO {order.poNumber}</span>}
            {order.late && <span className="flex items-center gap-1 px-2 h-5 rounded-full text-meta font-extrabold text-white" style={{ background: "#f43f5e" }}><AlertTriangle className="w-3 h-3" /> Late</span>}
          </div>
          {showProject && <p className="text-[#8b949e] text-meta mt-0.5">{order.projectId ? `${order.projectName} · ${order.client}` : "Stock (no project)"}</p>}
          <p className="text-meta mt-1" style={{ color: order.late ? "#fb7185" : "#8b949e" }}>
            {order.orderedDate && <>Ordered {fmtDay(order.orderedDate, { year: true })} · </>}
            {order.expectedArrival ? <>ETA {fmtDay(order.expectedArrival, { year: true })}</> : "No ETA"}
            {order.carrier && <> · {order.carrier}</>}
            {order.trackingNumber && (order.trackingUrl
              ? <> · <a href={order.trackingUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-blue-400 hover:underline">{order.trackingNumber}<ExternalLink className="w-3 h-3" /></a></>
              : <> · {order.trackingNumber}</>)}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {admin && order.total !== undefined && <span className="text-white text-[14px] font-extrabold mr-1">{fmtCents(order.total)}</span>}
          {canLog && <button onClick={() => setLogging(true)} className="h-8 px-3 rounded-xl text-white text-meta font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}>Log stage</button>}
          {admin && <button onClick={() => setEditing(true)} className="w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Edit order"><Pencil className="w-3.5 h-3.5 text-[#8b949e]" /></button>}
          {admin && <button onClick={() => setDeleting(true)} className="w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Delete order"><Trash2 className="w-3.5 h-3.5 text-[#8b949e]" /></button>}
        </div>
      </div>

      {/* Progress across the five stages */}
      <div className="mt-4 grid grid-cols-5 gap-1">
        {PO_STAGES.map((s, i) => (
          <div key={s}>
            <div className="h-1.5 rounded-full" style={{ background: i <= at ? (order.late ? "#f43f5e" : STAGE_COLOR[order.stage]) : "rgba(255,255,255,0.08)" }} />
            <p className={clsx("text-meta mt-1 truncate", i === at ? "text-white font-bold" : "text-[#8b949e]")}>{PO_STAGE_LABELS[s]}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 text-body text-[#c9d1d9] space-y-0.5">
        {order.items.map((it) => (
          <div key={it.id} className="flex items-center justify-between gap-2">
            <span className="truncate">{it.quantity} × {it.description}{it.deviceName && it.deviceName !== it.description && <span className="text-[#8b949e]"> ({it.deviceName})</span>}{it.receivedAt && <span className="text-emerald-400 text-meta"> · in inventory</span>}</span>
            {admin && it.unitCost != null && <span className="text-[#8b949e] whitespace-nowrap">{fmtCents(it.unitCost)} ea</span>}
          </div>
        ))}
        {admin && (order.shippingCost != null || order.otherCosts != null) && (
          <p className="text-[#8b949e] text-meta pt-1">{order.shippingCost != null && <>Shipping {fmtCents(order.shippingCost)}</>}{order.shippingCost != null && order.otherCosts != null && " · "}{order.otherCosts != null && <>Duties/other {fmtCents(order.otherCosts)}</>}</p>
        )}
        {order.notes && <p className="text-[#8b949e] text-meta pt-1 whitespace-pre-line">{order.notes}</p>}
      </div>

      <button onClick={() => setShowTimeline((v) => !v)} className="mt-3 text-meta font-bold text-blue-400 cursor-pointer">{showTimeline ? "Hide timeline" : `Timeline (${order.events.length})`}</button>
      {showTimeline && (
        <ol className="mt-2 ml-1 border-l pl-4 space-y-2" style={{ borderColor: "rgba(255,255,255,0.12)" }}>
          {[...order.events].reverse().map((e) => (
            <li key={e.id} className="relative">
              <span className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full" style={{ background: STAGE_COLOR[e.stage] }} />
              <p className="text-white text-body font-bold">{PO_STAGE_LABELS[e.stage]} <span className="text-[#8b949e] font-normal">· {new Date(e.occurredAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</span></p>
              <p className="text-[#8b949e] text-meta">{e.location && <><MapPin className="inline w-3 h-3" /> {e.location} · </>}{e.loggedBy || "Unknown"}{e.note && <> · {e.note}</>}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Project Detail → Procurement.
export function ProcurementTab({ projectId }: { projectId: string }) {
  const admin = !isTechRole(useRole());
  const [orders, setOrders] = useState<PurchaseOrder[] | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => { API.procurement.forProject(projectId).then(setOrders).catch(() => { setOrders([]); toast.error("Failed to load orders"); }); }, [projectId]);
  useEffect(() => { load(); }, [load]);
  const changed = (o: PurchaseOrder) => setOrders((p) => (p ?? []).map((x) => (x.id === o.id ? o : x)));
  return (
    <div className="px-3 md:px-5 py-4 space-y-3">
      {adding && <OrderFormModal projectId={projectId} onClose={() => setAdding(false)} onSaved={(o) => { setAdding(false); setOrders((p) => [o, ...(p ?? [])]); }} />}
      <div className="flex items-center justify-between">
        <p className="text-[#8b949e] text-body">{orders ? `${orders.length} order${orders.length === 1 ? "" : "s"}${orders.some((o) => o.late) ? ` · ${orders.filter((o) => o.late).length} late` : ""}` : "Loading…"}</p>
        {admin && <button onClick={() => setAdding(true)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-white text-body font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> New order</button>}
      </div>
      {orders && orders.length === 0 && <EmptyState icon={Truck} title="No orders yet" description={admin ? "Add an order to track it from the supplier to site." : "An admin adds orders here."} />}
      {orders?.map((o) => <OrderCard key={o.id} order={o} onChanged={changed} onDeleted={(id) => setOrders((p) => (p ?? []).filter((x) => x.id !== id))} />)}
    </div>
  );
}
