import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { AlertTriangle, ExternalLink, FileText, Loader2, MapPin, Pencil, Plus, Trash2, Truck, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../api";
import { G } from "../lib/constants";
import { isTechRole, useCurrency, useRole } from "../lib/contexts";
import { fmtDay } from "../lib/utils";
import { CARRIERS, PO_STAGES, PO_STAGE_LABELS, stageIndex } from "../../server/src/lib/procurementMath";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptyState } from "./EmptyState";
import { AddToLibrary, ColumnMapper, DOC_TYPE_LABELS } from "./OrderFiles";
import { ACCEPT, errText, readRing, warnRing } from "./orderFileUtils";
import type { CatalogDevice, InventoryLocation, PoStage, Project, PurchaseOrder, PurchaseOrderInput, PurchaseOrderItem, ReceivePreviewLine, OrderDocType, OrderFileRead, ImportColumns } from "../types";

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
// EEST-029: a new order can take files (QuickBooks POs, supplier quotes or confirmations, any order
// paper). The first file attached is read and fills the fields for checking, as "New order from file"
// did; every file is attached to the order when it's saved. Without a file it works exactly as before.
type FormItem = PurchaseOrderItem & { partNumber?: string; fromFile?: boolean };
const READ_KEYS = ["supplier", "poNumber", "orderedDate", "expectedArrival", "carrier", "trackingNumber", "shippingCost", "otherCosts"] as const;
type ReadKey = (typeof READ_KEYS)[number];
export function OrderFormModal({ projectId, order, onClose, onSaved, pickProject, changeOrder, onUpdateExisting }: { projectId: string | null; order?: PurchaseOrder; onClose: () => void; onSaved: (o: PurchaseOrder) => void; pickProject?: boolean; changeOrder?: { id: string; title: string }; onUpdateExisting?: (orderId: string, docId: string) => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [chosenProject, setChosenProject] = useState<string>(projectId ?? "");
  useEffect(() => { if (pickProject && !order) API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project" && p.projectStage !== "complete").sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setProjects([])); }, [pickProject, order]);
  const [f, setF] = useState<PurchaseOrderInput>(() => ({
    supplier: order?.supplier ?? "", poNumber: order?.poNumber ?? "", carrier: order?.carrier ?? "", carrierUrl: order?.carrierUrl ?? "", trackingNumber: order?.trackingNumber ?? "",
    orderedDate: order?.orderedDate ?? new Date().toISOString().slice(0, 10), expectedArrival: order?.expectedArrival ?? "", notes: order?.notes ?? "",
    shippingCost: order?.shippingCost ?? null, otherCosts: order?.otherCosts ?? null,
  }));
  const [items, setItems] = useState<FormItem[]>(() => order?.items.map((i) => ({ ...i })) ?? [{ description: "", quantity: 1, unitCost: null }]);
  const [devices, setDevices] = useState<CatalogDevice[]>([]);
  const [saving, setSaving] = useState(false);
  const itemsLocked = !!order?.items.some((i) => i.receivedAt);
  useEffect(() => { API.devices.list().then(setDevices).catch(() => setDevices([])); }, []);
  const set = (k: keyof PurchaseOrderInput, v: unknown) => setF((p) => ({ ...p, [k]: v }));
  const setItem = (n: number, patch: Partial<FormItem>) => setItems((p) => p.map((it, i) => (i === n ? { ...it, ...patch } : it)));
  const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

  // Files (new orders only).
  const [files, setFiles] = useState<{ file: File; docType: OrderDocType | "" }[]>([]);
  const [readRes, setReadRes] = useState<OrderFileRead | null>(null);
  const [readFrom, setReadFrom] = useState<File | null>(null);
  const [readKeys, setReadKeys] = useState<Set<ReadKey>>(new Set());
  const [reading, setReading] = useState(false);
  const [libraryFor, setLibraryFor] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const take = (r: OrderFileRead, file: File) => {
    setReadRes(r); setReadFrom(file);
    setFiles((p) => p.map((x) => (x.file === file ? { ...x, docType: r.docType } : x)));
    const rd = r.read; const keys = new Set<ReadKey>();
    const put = (k: ReadKey, v: unknown) => { if (v !== null && v !== undefined && v !== "") { keys.add(k); set(k, v); } };
    put("supplier", rd.supplier); put("poNumber", rd.poNumber); put("orderedDate", rd.orderedDate); put("expectedArrival", rd.expectedArrival);
    put("carrier", rd.carrier); put("trackingNumber", rd.trackingNumber); put("shippingCost", rd.shippingCost); put("otherCosts", rd.otherCosts);
    setReadKeys(keys);
    if (rd.lines.length) setItems(rd.lines.map((l) => ({ description: l.description || l.partNumber || "", partNumber: l.partNumber ?? undefined, quantity: l.quantity ?? (null as unknown as number), unitCost: l.unitCost, deviceId: l.deviceId ?? undefined, fromFile: true })));
  };
  const readFile = async (file: File, docType?: OrderDocType, columns?: ImportColumns) => {
    setReading(true);
    try {
      const r = columns && readRes && readFrom === file ? await API.procurement.readFile({ fileToken: readRes.fileToken, filename: readRes.filename }, readRes.docType, columns) : await API.procurement.readFile({ file }, docType);
      take(r, file);
      toast.success(`Filled from ${file.name}: check the fields before saving`);
    } catch (err) { toast.error(errText(err, "Couldn't read the file. It will still be attached.")); }
    finally { setReading(false); }
  };
  const addFiles = (list: File[]) => {
    if (!list.length) return;
    setFiles((p) => [...p, ...list.map((file) => ({ file, docType: "" as const }))]);
    if (!readRes && !reading) readFile(list[0]);
  };
  const removeFile = (file: File) => {
    setFiles((p) => p.filter((x) => x.file !== file));
    if (readFrom === file) { setReadRes(null); setReadFrom(null); setReadKeys(new Set()); }
  };
  const updateExisting = async () => {
    if (!readRes?.duplicate) return;
    setSaving(true);
    try {
      const { document } = await API.procurement.attachStagedFile(readRes.duplicate.id, { fileToken: readRes.fileToken, filename: readRes.filename, docType: readRes.docType });
      if (onUpdateExisting) onUpdateExisting(readRes.duplicate.id, document.id);
      else { toast.success("The file is attached to that order: open it and use Read to update it"); onClose(); }
    } catch (err) { toast.error(errText(err, "Couldn't attach the file to that order")); setSaving(false); }
  };
  const addToLibrary = async (n: number, d: { manufacturer: string; model: string; category: CatalogDevice["category"] }) => {
    try {
      const dev = await API.devices.create({ manufacturer: d.manufacturer.trim(), model: d.model.trim(), category: d.category, sku: items[n].partNumber?.trim() || undefined });
      setDevices((p) => [...p, dev]); setItem(n, { deviceId: dev.id }); setLibraryFor(null);
      toast.success("Added to the Device Library");
    } catch (err) { toast.error(errText(err, "Couldn't add it to the library")); }
  };

  const save = async () => {
    const lineItems = items.filter((i) => i.description.trim()).map((i) => ({ description: i.description, quantity: Number(i.quantity) || 1, unitCost: i.unitCost ?? null, deviceId: i.deviceId || undefined, ...(i.partNumber ? { partNumber: i.partNumber } : {}) }));
    const body: PurchaseOrderInput = { ...f, ...(changeOrder && !order ? { changeOrderId: changeOrder.id } : {}), ...(itemsLocked ? {} : { items: lineItems }) };
    if (!itemsLocked && !body.items?.length) { toast.error("Add at least one item"); return; }
    if (readRes && items.some((i) => i.description.trim() && (!Number.isInteger(Number(i.quantity)) || Number(i.quantity) < 1))) { toast.error("Each line needs a quantity of 1 or more"); return; }
    setSaving(true);
    const target = pickProject ? (chosenProject || null) : projectId;
    let saved: PurchaseOrder;
    try {
      if (order) saved = await API.procurement.update(order.id, body);
      else if (readRes && readFrom) saved = (await API.procurement.createFromFile({ ...body, items: lineItems, fileToken: readRes.fileToken, filename: readRes.filename, docType: readRes.docType, projectId: target, ...(readRes.table ? { columns: readRes.table.columns, headers: readRes.table.headers } : {}) })).order;
      else saved = await API.procurement.create(target, body);
    } catch (e) {
      const dup = e instanceof ApiError ? (e.body as { duplicate?: OrderFileRead["duplicate"] } | null)?.duplicate : null;
      if (dup && readRes) { setReadRes({ ...readRes, duplicate: dup }); toast.error(errText(e, "That order already exists")); }
      else toast.error(e instanceof Error && e.message.includes("409") ? "Items already in inventory can't change" : errText(e, "Failed to save the order"));
      setSaving(false); return;
    }
    // The other files go on the order too (types as chosen, or suggested by the server).
    const rest = files.filter((x) => x.file !== readFrom);
    if (!order && rest.length) {
      try { await API.procurement.uploadDocuments(saved.id, rest.map((x) => x.file), rest.map((x) => x.docType || null)); }
      catch { toast.error("The order was added, but some files couldn't be attached: add them on the order"); }
    }
    onSaved(saved);
    toast.success(order ? "Order saved" : files.length ? `Order added with ${files.length} file${files.length === 1 ? "" : "s"} attached` : "Order added");
  };
  // Read from the file: blue outline; a field the file didn't give: amber, as before.
  const ring = (k: keyof PurchaseOrderInput) => {
    if (!readRes || !(READ_KEYS as readonly string[]).includes(k)) return {};
    const v = f[k];
    if ((v === null || v === undefined || v === "") && k !== "carrier" && k !== "trackingNumber" && k !== "otherCosts") return warnRing;
    return readKeys.has(k as ReadKey) ? readRing : {};
  };
  const input = (k: keyof PurchaseOrderInput, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-[#8b949e] text-meta font-bold">{label}
      <input value={(f[k] as string | number | null | undefined) ?? ""} onChange={(e) => set(k, props.type === "number" ? numOrNull(e.target.value) : e.target.value)} className={fieldCls} style={{ ...G.input, colorScheme: "dark", ...ring(k) }} {...props} />
    </label>
  );
  const lineTotal = items.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0) + (Number(f.shippingCost) || 0) + (Number(f.otherCosts) || 0);
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">{order ? "Edit order" : changeOrder ? `New order for change order: ${changeOrder.title}` : "New order"}</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      {!order && (
        <div data-tour="proc-attach" className="space-y-2">
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(Array.from(e.dataTransfer.files)); }} onClick={() => !reading && fileRef.current?.click()} className="rounded-xl px-4 py-3 text-center cursor-pointer border border-dashed border-white/20 hover:border-blue-400/60">
            {reading ? <p className="text-[#c9d1d9] text-body flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Reading the file…</p> : <>
              <p className="text-white text-body font-bold flex items-center justify-center gap-1.5"><Upload className="w-4 h-4 text-[#8b949e]" /> Attach files</p>
              <p className="text-[#8b949e] text-meta">Optional. Drop a QuickBooks PO or a supplier's quote or confirmation to fill in the order; any other papers are attached too.</p>
            </>}
          </div>
          <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          {files.map((x) => (
            <div key={`${x.file.name}-${x.file.size}-${x.file.lastModified}`} className="flex items-center gap-2 text-body">
              <FileText className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
              <span className="flex-1 min-w-0 truncate text-[#c9d1d9]">{x.file.name}{readFrom === x.file && <span className="text-blue-300 font-bold"> · read into this order</span>}</span>
              <select value={x.docType} onChange={(e) => { const t = e.target.value as OrderDocType | ""; setFiles((p) => p.map((y) => (y.file === x.file ? { ...y, docType: t } : y))); if (readFrom === x.file && t) readFile(x.file, t); }} className="h-7 rounded-lg px-1 text-meta cursor-pointer max-w-[150px]" style={selectStyle} aria-label="File type">
                <option value="">Suggest the type</option>{(Object.keys(DOC_TYPE_LABELS) as OrderDocType[]).map((t) => <option key={t} value={t}>{DOC_TYPE_LABELS[t]}</option>)}
              </select>
              {readFrom !== x.file && <button disabled={reading} onClick={() => readFile(x.file, x.docType || undefined)} className="h-7 px-2 rounded-lg text-meta font-bold text-blue-300 cursor-pointer disabled:opacity-40" style={G.btn} title="Fill in the order from this file">Read</button>}
              <button onClick={() => removeFile(x.file)} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer" aria-label="Remove file"><Trash2 className="w-3 h-3 text-rose-400" /></button>
            </div>
          ))}
          {readRes && <p className="text-[#8b949e] text-meta">Filled from {readRes.filename} ({DOC_TYPE_LABELS[readRes.docType]}): fields read from it are outlined blue, anything it didn't show is outlined amber. Check everything before saving.</p>}
          {readRes?.unreadable && <p className="text-amber-300 text-meta flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{readRes.unreadable}</p>}
          {readRes?.duplicate && (
            <div className="rounded-lg p-2.5 flex items-center gap-2 flex-wrap" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)" }}>
              <p className="text-amber-200 text-body flex-1 min-w-[200px]">{readRes.duplicate.supplier} {/^p\.?o\b/i.test(readRes.duplicate.poNumber) ? readRes.duplicate.poNumber : `PO ${readRes.duplicate.poNumber}`} is already an order{readRes.duplicate.projectName ? ` on ${readRes.duplicate.projectName}` : " (stock)"}.</p>
              <button disabled={saving} onClick={updateExisting} className="h-8 px-3 rounded-lg text-white text-meta font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#d97706" }}>Update that order instead</button>
            </div>
          )}
          {readRes?.table && readFrom && <ColumnMapper table={readRes.table} busy={reading} onRead={(c) => readFile(readFrom, undefined, c)} />}
        </div>
      )}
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
          <select value={f.carrier ?? ""} onChange={(e) => set("carrier", e.target.value)} className={fieldCls} style={{ ...selectStyle, ...ring("carrier") }}><option value="">—</option>{CARRIERS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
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
            <div key={n} className="space-y-1">
              <div className="grid grid-cols-[1fr_70px_100px_32px] gap-2 items-start">
                <div className="space-y-1">
                  <input disabled={itemsLocked} value={it.description} onChange={(e) => setItem(n, { description: e.target.value })} placeholder="Description" className="w-full h-9 rounded-lg px-3 text-body text-white disabled:opacity-60" style={{ ...G.input, ...(it.fromFile && !it.description ? warnRing : {}) }} />
                  <select disabled={itemsLocked} value={it.deviceId ?? ""} onChange={(e) => { const d = devices.find((x) => x.id === e.target.value); setItem(n, { deviceId: e.target.value || undefined, ...(d && !it.description ? { description: `${d.manufacturer} ${d.model}` } : {}) }); }} className="w-full h-8 rounded-lg px-2 text-meta disabled:opacity-60" style={selectStyle}>
                    <option value="">No Device Library model (bulk stock)</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.manufacturer} {d.model} (tracked units)</option>)}
                  </select>
                </div>
                <input disabled={itemsLocked} type="number" min={1} value={it.quantity ?? ""} onChange={(e) => setItem(n, { quantity: Number(e.target.value) })} title="Quantity" className="h-9 rounded-lg px-2 text-body text-white disabled:opacity-60" style={{ ...G.input, ...(it.fromFile && (it.quantity === null || it.quantity === undefined) ? warnRing : {}) }} />
                <input disabled={itemsLocked} type="number" min={0} step="0.01" value={it.unitCost ?? ""} onChange={(e) => setItem(n, { unitCost: numOrNull(e.target.value) })} placeholder="Unit US$" title="Unit cost (US$)" className="h-9 rounded-lg px-2 text-body text-white disabled:opacity-60" style={{ ...G.input, ...(it.fromFile && (it.unitCost === null || it.unitCost === undefined) ? warnRing : {}) }} />
                <button disabled={itemsLocked || items.length === 1} onClick={() => setItems((p) => p.filter((_, i) => i !== n))} className="h-9 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-30" style={G.btn} aria-label="Remove item"><Trash2 className="w-3.5 h-3.5 text-[#8b949e]" /></button>
              </div>
              {it.fromFile && <p className="text-meta flex items-center gap-2">{it.partNumber && <span className="text-[#8b949e]">Part no. {it.partNumber}</span>}{it.deviceId ? <span className="text-emerald-300 font-bold">In library</span> : <button onClick={() => setLibraryFor(libraryFor === n ? null : n)} className="text-blue-300 font-bold cursor-pointer">Not in library: add it</button>}</p>}
              {libraryFor === n && <AddToLibrary line={{ partNumber: it.partNumber ?? "", description: it.description }} onCancel={() => setLibraryFor(null)} onAdd={(d) => addToLibrary(n, d)} />}
            </div>
          ))}
        </div>
        {!itemsLocked && <button onClick={() => setItems((p) => [...p, { description: "", quantity: 1, unitCost: null }])} className="mt-2 flex items-center gap-1 h-8 px-3 rounded-lg text-[#c9d1d9] text-meta font-bold cursor-pointer" style={G.btn}><Plus className="w-3 h-3" /> Item</button>}
      </div>
      {readRes && <p className="text-[#c9d1d9] text-body">Total of the lines, shipping and other costs: <span className="text-white font-bold">US${lineTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>{readRes.read.total !== null && <span className={Math.abs(readRes.read.total - lineTotal) > 0.01 ? "text-amber-300" : "text-[#8b949e]"}> · the file's total: US${Number(readRes.read.total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>}</p>}
      <label className="block text-[#8b949e] text-meta font-bold">Notes<textarea value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} rows={2} className="mt-1 w-full rounded-lg px-3 py-2 text-body text-white" style={G.input} /></label>
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={saving || reading} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#3b82f6" }}>{order ? "Save" : "Add order"}</button>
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
