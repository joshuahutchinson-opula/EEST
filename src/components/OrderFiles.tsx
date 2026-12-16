import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, BookPlus, FileText, Loader2, ScanText, Trash2, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../api";
import { G } from "../lib/constants";
import { fmtDay } from "../lib/utils";
import { CARRIERS } from "../../server/src/lib/procurementMath";
import { Overlay, ReceiveInto } from "./Procurement";
import type { CatalogDevice, FileTable, ImportColumnField, ImportColumns, OrderDocType, OrderDocument, OrderFileDiff, OrderFileRead, Project, PurchaseOrder } from "../types";

// Order files (EEST-017), admin only: attach files to an order by type, create an order from a
// QuickBooks PO or supplier file, and update an order from a confirmation, invoice, shipping document
// or packing list. Every value read is shown for checking first; nothing changes until accepted.

export const DOC_TYPE_LABELS: Record<OrderDocType, string> = {
  qb_po: "QuickBooks PO", supplier_quote: "Supplier quote", order_confirmation: "Order confirmation", invoice: "Invoice",
  packing_list: "Packing list / delivery note", shipping: "Shipping document", other: "Other",
};
const DOC_TYPES = Object.keys(DOC_TYPE_LABELS) as OrderDocType[];
const READABLE: OrderDocType[] = ["qb_po", "supplier_quote", "order_confirmation", "invoice", "shipping", "packing_list"];
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.xlsx,.xls,.doc,.docx";
const selectStyle = { ...G.input, background: "#0d1117", color: "#e6edf3" };
const fieldCls = "mt-1 w-full h-9 rounded-lg px-3 text-body text-white";
const h = "text-[#a3acb9] text-label font-extrabold uppercase";
const errText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;
const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `US$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
// A value the file didn't give: highlighted until filled in.
const missing = (v: unknown) => v === null || v === undefined || v === "";
const warnRing = { boxShadow: "0 0 0 1px rgba(245,158,11,0.7)" };

// ---- Documents on an order ----
export function OrderDocuments({ order, onChanged, readDocId, onReadDone }: { order: PurchaseOrder; onChanged: (o: PurchaseOrder) => void; readDocId?: string | null; onReadDone?: () => void }) {
  const [docs, setDocs] = useState<OrderDocument[] | null>(null);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [reading, setReading] = useState<OrderDocument | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => API.procurement.documents(order.id).then((d) => { setDocs(d); return d; }).catch(() => { setDocs([]); return [] as OrderDocument[]; }), [order.id]);
  useEffect(() => { load(); }, [load]);
  // Opened from "New order from file" → "Update that order instead": read the file just attached.
  useEffect(() => {
    if (!readDocId) return;
    load().then((d) => { const doc = d.find((x) => x.id === readDocId); if (doc) setReading(doc); onReadDone?.(); });
  }, [readDocId, load, onReadDone]);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    try {
      const added = await API.procurement.uploadDocuments(order.id, files);
      await load();
      toast.success(added.length === 1 ? `${added[0].filename} attached as ${DOC_TYPE_LABELS[added[0].docType]}` : `${added.length} files attached`);
    } catch (err) { toast.error(errText(err, "Couldn't attach the files")); }
    finally { setUploading(false); }
  };
  const setType = async (d: OrderDocument, t: OrderDocType) => {
    try { const u = await API.procurement.setDocumentType(order.id, d.id, t); setDocs((p) => (p ?? []).map((x) => (x.id === d.id ? u : x))); }
    catch { toast.error("Couldn't change the file type"); }
  };
  const groups = DOC_TYPES.map((t) => ({ t, list: (docs ?? []).filter((d) => d.docType === t) })).filter((g) => g.list.length);
  return (
    <div className={clsx("rounded-xl p-3.5 space-y-2 transition-colors", drag && "ring-2 ring-blue-500/60")} style={G.subtle}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); upload(Array.from(e.dataTransfer.files)); }}>
      {reading && <UpdateFromFileModal order={order} doc={reading} onClose={() => setReading(null)} onApplied={(o) => { setReading(null); onChanged(o); }} />}
      <div className="flex items-center justify-between"><p className={h}>Documents</p><button onClick={() => fileRef.current?.click()} className="h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer flex items-center gap-1" style={G.btn}>{uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />} Attach</button></div>
      <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { upload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      {docs === null ? <p className="text-[#a3acb9] text-body">Loading…</p> : docs.length === 0 ? <p className="text-[#a3acb9] text-body">Drop files here or use Attach: the QuickBooks PO, supplier quote, confirmation, invoice, packing list and shipping papers. They're kept in the project's Procurement folder.</p> : (
        <div className="space-y-2">
          {groups.map((g) => (
            <div key={g.t}>
              <p className="text-[#8b949e] text-meta font-bold mb-0.5">{DOC_TYPE_LABELS[g.t]}</p>
              {g.list.map((d) => (
                <div key={d.id} className="flex items-center gap-2 text-body py-0.5">
                  <FileText className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <a href={d.fileUrl} target="_blank" rel="noreferrer" className="block truncate text-[#c9d1d9] hover:text-white hover:underline">{d.filename}</a>
                    <p className="text-[#8b949e] text-meta">{d.uploadedBy ? `${d.uploadedBy} · ` : ""}{fmtDay(d.createdAt)}</p>
                  </div>
                  <select value={d.docType} onChange={(e) => setType(d, e.target.value as OrderDocType)} className="h-7 rounded-lg px-1 text-meta cursor-pointer max-w-[130px]" style={selectStyle} aria-label="File type">{DOC_TYPES.map((t) => <option key={t} value={t}>{DOC_TYPE_LABELS[t]}</option>)}</select>
                  {READABLE.includes(d.docType) && <button onClick={() => setReading(d)} className="h-7 px-2 rounded-lg text-meta font-bold text-blue-300 cursor-pointer flex items-center gap-1" style={G.btn} title="Read this file and update the order from it"><ScanText className="w-3 h-3" /> Read</button>}
                  <button onClick={async () => { try { await API.procurement.deleteDocument(order.id, d.id); setDocs((p) => (p ?? []).filter((x) => x.id !== d.id)); } catch { toast.error("Couldn't remove it"); } }} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer" aria-label="Remove document"><Trash2 className="w-3 h-3 text-rose-400" /></button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Column mapping for CSV/Excel files (remembered per layout once an order is created) ----
const COLUMN_LABELS: Record<ImportColumnField, string> = { supplier: "Supplier", poNumber: "PO number", orderedDate: "Order date", expectedArrival: "Expected date", partNumber: "Part number", description: "Description", quantity: "Quantity", unitCost: "Unit cost", amount: "Line amount" };
function ColumnMapper({ table, busy, onRead }: { table: FileTable; busy: boolean; onRead: (c: ImportColumns) => void }) {
  const [cols, setCols] = useState<ImportColumns>(table.columns);
  useEffect(() => setCols(table.columns), [table]);
  return (
    <details className="rounded-lg p-2.5" style={G.subtle} open={!Object.keys(table.columns).length}>
      <summary className="text-[#c9d1d9] text-meta font-bold cursor-pointer">Columns{table.remembered ? " (as last time)" : ""}: check which column is which</summary>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
        {(Object.keys(COLUMN_LABELS) as ImportColumnField[]).map((f) => (
          <label key={f} className="block text-[#8b949e] text-meta font-bold">{COLUMN_LABELS[f]}
            <select value={cols[f] ?? ""} onChange={(e) => setCols((p) => { const n = { ...p }; if (e.target.value === "") delete n[f]; else n[f] = Number(e.target.value); return n; })} className="mt-1 w-full h-8 rounded-lg px-1 text-meta" style={selectStyle}>
              <option value="">—</option>{table.headers.map((hd, i) => <option key={i} value={i}>{hd || `Column ${i + 1}`}</option>)}
            </select>
          </label>
        ))}
      </div>
      <button disabled={busy} onClick={() => onRead(cols)} className="mt-2 h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-50" style={G.btn}>Read again with these columns</button>
    </details>
  );
}

// ---- Update an order from one of its files ----
const FIELD_LABELS: Record<string, string> = { poNumber: "PO number", expectedArrival: "Expected arrival", shippingCost: "Shipping", otherCosts: "Duties and other costs", carrier: "Carrier", trackingNumber: "Tracking number" };
const MONEY_FIELDS = ["shippingCost", "otherCosts"];
function UpdateFromFileModal({ order, doc, onClose, onApplied }: { order: PurchaseOrder; doc: OrderDocument; onClose: () => void; onApplied: (o: PurchaseOrder) => void }) {
  const [diff, setDiff] = useState<OrderFileDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, boolean>>({});
  const [cost, setCost] = useState<Record<string, boolean>>({});
  const [adds, setAdds] = useState<Record<number, boolean>>({});
  const [shipped, setShipped] = useState(false);
  const [receive, setReceive] = useState<Record<string, boolean>>({});
  const [location, setLocation] = useState("");
  const read = useCallback(async (columns?: ImportColumns) => {
    setBusy(true);
    try {
      const d = await API.procurement.readDocument(order.id, doc.id, columns);
      setDiff(d);
      setFields(Object.fromEntries(Object.keys(d.fields).map((k) => [k, true])));
      setQty(Object.fromEntries(d.changes.filter((c) => c.quantity && !c.received).map((c) => [c.itemId, true])));
      setCost(Object.fromEntries(d.changes.filter((c) => c.unitCost).map((c) => [c.itemId, true])));
      setAdds({});
      setShipped(!!d.offerShipped);
      setReceive(Object.fromEntries(d.packing.filter((p) => !p.received && p.listed !== null && p.listed >= p.ordered).map((p) => [p.itemId, true])));
    } catch (err) { toast.error(errText(err, "Couldn't read the file")); onClose(); }
    finally { setBusy(false); }
  }, [order.id, doc.id, onClose]);
  useEffect(() => { read(); }, [read]);
  const nothing = diff && !Object.keys(diff.fields).length && !diff.changes.length && !diff.newLines.length && !diff.packing.some((p) => !p.received) && !diff.offerShipped;
  const apply = async () => {
    if (!diff) return;
    const f: Record<string, unknown> = {};
    for (const [k, on] of Object.entries(fields)) if (on) f[k] = diff.fields[k].to;
    const changes = diff.changes.filter((c) => (qty[c.itemId] && c.quantity) || (cost[c.itemId] && c.unitCost)).map((c) => ({ itemId: c.itemId, ...(qty[c.itemId] && c.quantity ? { quantity: c.quantity.to } : {}), ...(cost[c.itemId] && c.unitCost ? { unitCost: c.unitCost.to } : {}) }));
    const add = diff.newLines.filter((_, i) => adds[i]).map((l) => ({ description: l.description || l.partNumber || "Item", partNumber: l.partNumber, quantity: l.quantity || 1, unitCost: l.unitCost, deviceId: l.deviceId || undefined }));
    const rec = Object.entries(receive).filter(([, on]) => on).map(([id]) => id);
    if (!Object.keys(f).length && !changes.length && !add.length && !shipped && !rec.length) { onClose(); return; }
    setBusy(true);
    try {
      const o = await API.procurement.applyFile(order.id, { docId: doc.id, fields: f, changes, add, ...(shipped ? { stage: "shipped" as const } : {}), receive: rec, locationId: location || undefined });
      toast.success("Order updated from the file");
      onApplied(o);
    } catch (err) { toast.error(errText(err, "Couldn't update the order")); setBusy(false); }
  };
  const tick = (on: boolean, set: (v: boolean) => void, disabled = false) => <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} className="mt-0.5" />;
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">Update from {DOC_TYPE_LABELS[doc.docType].toLowerCase()}</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      <p className="text-[#8b949e] text-meta truncate">{doc.filename} · tick what to change. Nothing changes until you click Update order.</p>
      {!diff ? <p className="text-[#a3acb9] text-body flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Reading the file…</p> : <>
        {diff.unreadable && <p className="text-amber-300 text-meta flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{diff.unreadable}</p>}
        {diff.table && <ColumnMapper table={diff.table} busy={busy} onRead={read} />}
        {nothing && !diff.unreadable && <p className="text-[#a3acb9] text-body">The file matches the order: nothing to change.</p>}
        {Object.keys(diff.fields).length > 0 && (
          <div className="space-y-1"><p className={h}>Order details</p>
            {Object.entries(diff.fields).map(([k, v]) => (
              <label key={k} className="flex items-start gap-2 text-body text-[#c9d1d9] cursor-pointer">{tick(!!fields[k], (on) => setFields((p) => ({ ...p, [k]: on })))}
                <span>{FIELD_LABELS[k] ?? k}: <span className="text-[#8b949e] line-through">{MONEY_FIELDS.includes(k) ? money(v.from as number | null) : v.from ?? "none"}</span> → <span className="text-white font-bold">{MONEY_FIELDS.includes(k) ? money(v.to as number) : v.to}</span></span>
              </label>
            ))}
          </div>
        )}
        {diff.offerShipped && <label className="flex items-center gap-2 text-body text-white cursor-pointer">{tick(shipped, setShipped)} Move the order to Shipped</label>}
        {diff.changes.length > 0 && (
          <div className="space-y-1"><p className={h}>Changed lines</p>
            {diff.changes.map((c) => (
              <div key={c.itemId} className="rounded-lg p-2 text-body" style={G.subtle}>
                <p className="text-white font-bold truncate">{c.description}</p>
                {c.quantity && <label className="flex items-start gap-2 text-[#c9d1d9] cursor-pointer">{tick(!!qty[c.itemId], (on) => setQty((p) => ({ ...p, [c.itemId]: on })), c.received)}<span>Quantity {c.quantity.from} → <span className="text-white font-bold">{c.quantity.to}</span>{c.received && <span className="text-[#8b949e]"> (already in inventory, can't change)</span>}</span></label>}
                {c.unitCost && <label className="flex items-start gap-2 text-[#c9d1d9] cursor-pointer">{tick(!!cost[c.itemId], (on) => setCost((p) => ({ ...p, [c.itemId]: on })))}<span>Unit cost {money(c.unitCost.from)} → <span className="text-white font-bold">{money(c.unitCost.to)}</span></span></label>}
              </div>
            ))}
          </div>
        )}
        {diff.newLines.length > 0 && (
          <div className="space-y-1"><p className={h}>Lines not on the order</p>
            {diff.newLines.map((l, i) => (
              <label key={i} className="flex items-start gap-2 text-body text-[#c9d1d9] cursor-pointer">{tick(!!adds[i], (on) => setAdds((p) => ({ ...p, [i]: on })))}
                <span>Add {l.quantity ?? 1} × {l.description || l.partNumber}{l.partNumber && l.description ? <span className="text-[#8b949e]"> ({l.partNumber})</span> : null}{l.unitCost !== null ? ` at ${money(l.unitCost)}` : ""}{l.deviceName ? <span className="text-emerald-300"> · {l.deviceName}</span> : <span className="text-[#8b949e]"> · not in library</span>}</span>
              </label>
            ))}
          </div>
        )}
        {diff.packing.length > 0 && (
          <div className="space-y-1"><p className={h}>Received (puts them into inventory)</p>
            {diff.packing.map((p) => (
              <label key={p.itemId} className="flex items-start gap-2 text-body text-[#c9d1d9] cursor-pointer">{tick(!!receive[p.itemId], (on) => setReceive((r) => ({ ...r, [p.itemId]: on })), p.received)}
                <span>{p.ordered} × {p.description}{p.received ? <span className="text-emerald-300"> · already received</span> : p.listed === null ? <span className="text-amber-300"> · quantity not shown on the list</span> : p.listed < p.ordered ? <span className="text-amber-300"> · only {p.listed} of {p.ordered} listed (ticking receives the whole line)</span> : <span className="text-[#8b949e]"> · {p.listed} listed</span>}</span>
              </label>
            ))}
            {Object.values(receive).some(Boolean) && <ReceiveInto orderId={order.id} onLocation={setLocation} />}
          </div>
        )}
        {diff.notOnOrder.length > 0 && <p className="text-[#8b949e] text-meta">Also on the list but not on this order: {diff.notOnOrder.map((n) => `${n.quantity ?? "?"} × ${n.description}`).join(", ")}</p>}
      </>}
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button disabled={busy || !diff || !!nothing} onClick={apply} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#3b82f6" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Update order</button>
      </div>
    </Overlay>
  );
}

// ---- New order from a file ----
type DraftLine = { partNumber: string; description: string; quantity: string; unitCost: string; deviceId: string; deviceName: string; keepText: boolean; read: { quantity: boolean; unitCost: boolean } };
const NEW_FROM: OrderDocType[] = ["qb_po", "supplier_quote", "order_confirmation"];
const DEVICE_CATEGORIES: CatalogDevice["category"][] = ["camera", "access-control", "nvr", "analytics", "intercom", "switch", "poe-injector", "patch-panel", "rack", "ups", "server", "other"];
export function NewOrderFromFileModal({ onClose, onCreated, onUpdateExisting }: { onClose: () => void; onCreated: (o: PurchaseOrder) => void; onUpdateExisting: (orderId: string, docId: string) => void }) {
  const [docType, setDocType] = useState<OrderDocType>("qb_po");
  const [res, setRes] = useState<OrderFileRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [devices, setDevices] = useState<CatalogDevice[]>([]);
  const [projectId, setProjectId] = useState("");
  const [f, setF] = useState({ supplier: "", poNumber: "", orderedDate: "", expectedArrival: "", carrier: "", trackingNumber: "", shippingCost: "", otherCosts: "" });
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [adding, setAdding] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project" && p.projectStage !== "complete").sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setProjects([]));
    API.devices.list().then(setDevices).catch(() => setDevices([]));
  }, []);
  const take = (r: OrderFileRead) => {
    setRes(r);
    const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
    setF({ supplier: s(r.read.supplier), poNumber: s(r.read.poNumber), orderedDate: s(r.read.orderedDate), expectedArrival: s(r.read.expectedArrival), carrier: s(r.read.carrier), trackingNumber: s(r.read.trackingNumber), shippingCost: s(r.read.shippingCost), otherCosts: s(r.read.otherCosts) });
    setLines(r.read.lines.map((l) => ({ partNumber: s(l.partNumber), description: s(l.description || l.partNumber), quantity: s(l.quantity), unitCost: s(l.unitCost), deviceId: l.deviceId ?? "", deviceName: l.deviceName ?? "", keepText: false, read: { quantity: l.quantity !== null, unitCost: l.unitCost !== null } })));
  };
  const readFile = async (file: File) => {
    setBusy(true);
    try { take(await API.procurement.readFile({ file }, docType)); }
    catch (err) { toast.error(errText(err, "Couldn't read the file")); }
    finally { setBusy(false); }
  };
  const reread = async (columns: ImportColumns) => {
    if (!res) return;
    setBusy(true);
    try { take(await API.procurement.readFile({ fileToken: res.fileToken, filename: res.filename }, res.docType, columns)); }
    catch (err) { toast.error(errText(err, "Couldn't read the file")); }
    finally { setBusy(false); }
  };
  const setLine = (i: number, patch: Partial<DraftLine>) => setLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const create = async () => {
    if (!res) return;
    const items = lines.filter((l) => l.description.trim()).map((l) => ({ description: l.description.trim(), partNumber: l.partNumber.trim() || null, quantity: Number(l.quantity) || 1, unitCost: l.unitCost.trim() === "" ? null : Number(l.unitCost), deviceId: l.deviceId || undefined }));
    if (!items.length) { toast.error("Add at least one item"); return; }
    if (lines.some((l) => l.description.trim() && (!Number.isInteger(Number(l.quantity)) || Number(l.quantity) < 1))) { toast.error("Each line needs a quantity of 1 or more"); return; }
    setBusy(true);
    try {
      const { order } = await API.procurement.createFromFile({
        fileToken: res.fileToken, filename: res.filename, docType: res.docType, projectId: projectId || null,
        supplier: f.supplier, poNumber: f.poNumber, orderedDate: f.orderedDate || undefined, expectedArrival: f.expectedArrival || undefined,
        carrier: f.carrier || undefined, trackingNumber: f.trackingNumber, shippingCost: f.shippingCost === "" ? null : Number(f.shippingCost), otherCosts: f.otherCosts === "" ? null : Number(f.otherCosts),
        items, ...(res.table ? { columns: res.table.columns, headers: res.table.headers } : {}),
      });
      toast.success("Order created with the file attached");
      onCreated(order);
    } catch (err) {
      const dup = err instanceof ApiError ? (err.body as { duplicate?: OrderFileRead["duplicate"] } | null)?.duplicate : null;
      if (dup) setRes({ ...res, duplicate: dup });
      toast.error(errText(err, "Couldn't create the order"));
      setBusy(false);
    }
  };
  const updateExisting = async () => {
    if (!res?.duplicate) return;
    setBusy(true);
    try { const { document } = await API.procurement.attachStagedFile(res.duplicate.id, { fileToken: res.fileToken, filename: res.filename, docType: res.docType }); onUpdateExisting(res.duplicate.id, document.id); }
    catch (err) { toast.error(errText(err, "Couldn't attach the file to that order")); setBusy(false); }
  };
  const addToLibrary = async (i: number, d: { manufacturer: string; model: string; category: CatalogDevice["category"] }) => {
    try {
      const dev = await API.devices.create({ manufacturer: d.manufacturer.trim(), model: d.model.trim(), category: d.category, sku: lines[i].partNumber.trim() || undefined });
      setDevices((p) => [...p, dev]);
      setLine(i, { deviceId: dev.id, deviceName: [dev.manufacturer, dev.model].filter(Boolean).join(" "), keepText: false });
      setAdding(null);
      toast.success("Added to the Device Library");
    } catch (err) { toast.error(errText(err, "Couldn't add it to the library")); }
  };
  const input = (k: keyof typeof f, label: string, type = "text") => (
    <label className="block text-[#8b949e] text-meta font-bold">{label}
      <input type={type} value={f[k]} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} className={fieldCls} style={{ ...G.input, colorScheme: "dark", ...(missing(f[k]) && k !== "carrier" && k !== "trackingNumber" && k !== "otherCosts" ? warnRing : {}) }} {...(type === "number" ? { min: 0, step: "0.01" } : {})} />
    </label>
  );
  const subtotal = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0) + (Number(f.shippingCost) || 0) + (Number(f.otherCosts) || 0);
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center justify-between"><h3 className="text-white text-[16px] font-extrabold">New order from file</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      {!res ? (
        <div className="space-y-3">
          <label className="block text-[#a3acb9] text-meta font-bold">What is it?
            <select value={docType} onChange={(e) => setDocType(e.target.value as OrderDocType)} className={fieldCls} style={selectStyle}>{NEW_FROM.map((t) => <option key={t} value={t}>{DOC_TYPE_LABELS[t]}</option>)}</select>
          </label>
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) readFile(file); }} onClick={() => !busy && fileRef.current?.click()} className="rounded-xl p-6 text-center cursor-pointer border border-dashed border-white/20 hover:border-blue-400/60">
            {busy ? <p className="text-[#c9d1d9] text-body flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Reading the file…</p> : <>
              <Upload className="w-5 h-5 text-[#8b949e] mx-auto mb-1" />
              <p className="text-white text-body font-bold">Drop the file here, or click to choose</p>
              <p className="text-[#8b949e] text-meta">QuickBooks CSV or Excel export, or a PDF or photo of the PO, quote or order confirmation</p>
            </>}
          </div>
          <input ref={fileRef} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) readFile(file); e.target.value = ""; }} />
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[#8b949e] text-meta truncate">{res.filename} · {DOC_TYPE_LABELS[res.docType]}. Check everything below; anything the file didn't show is outlined.</p>
          {res.unreadable && <p className="text-amber-300 text-meta flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{res.unreadable}</p>}
          {res.duplicate && (
            <div className="rounded-lg p-2.5 flex items-center gap-2 flex-wrap" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)" }}>
              <p className="text-amber-200 text-body flex-1 min-w-[200px]">{res.duplicate.supplier} {/^p\.?o\b/i.test(res.duplicate.poNumber) ? res.duplicate.poNumber : `PO ${res.duplicate.poNumber}`} is already an order{res.duplicate.projectName ? ` on ${res.duplicate.projectName}` : " (stock)"}.</p>
              <button disabled={busy} onClick={updateExisting} className="h-8 px-3 rounded-lg text-white text-meta font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#d97706" }}>Update that order instead</button>
            </div>
          )}
          {res.table && <ColumnMapper table={res.table} busy={busy} onRead={reread} />}
          <label className="block text-[#a3acb9] text-meta font-bold">Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={fieldCls} style={selectStyle}>
              <option value="">Stock, no project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {input("supplier", "Supplier")}
            {input("poNumber", "PO number")}
            {input("orderedDate", "Order date", "date")}
            {input("expectedArrival", "Expected delivery", "date")}
            <label className="block text-[#8b949e] text-meta font-bold">Carrier
              <select value={f.carrier} onChange={(e) => setF((p) => ({ ...p, carrier: e.target.value }))} className={fieldCls} style={selectStyle}><option value="">—</option>{CARRIERS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            </label>
            {input("trackingNumber", "Tracking number")}
            {input("shippingCost", "Shipping (US$)", "number")}
            {input("otherCosts", "Other costs (US$)", "number")}
          </div>
          <div>
            <p className="text-[#8b949e] text-meta font-bold mb-1">Items</p>
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="rounded-lg p-2 space-y-1.5" style={G.subtle}>
                  <div className="grid grid-cols-[110px_1fr_64px_96px_28px] gap-1.5">
                    <input value={l.partNumber} onChange={(e) => setLine(i, { partNumber: e.target.value })} placeholder="Part no." className="h-8 rounded-lg px-2 text-meta text-white" style={G.input} />
                    <input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Description" className="h-8 rounded-lg px-2 text-meta text-white" style={{ ...G.input, ...(missing(l.description) ? warnRing : {}) }} />
                    <input type="number" min={1} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} placeholder="Qty" title="Quantity" className="h-8 rounded-lg px-2 text-meta text-white" style={{ ...G.input, ...(missing(l.quantity) ? warnRing : {}) }} />
                    <input type="number" min={0} step="0.01" value={l.unitCost} onChange={(e) => setLine(i, { unitCost: e.target.value })} placeholder="Unit US$" title="Unit cost (US$)" className="h-8 rounded-lg px-2 text-meta text-white" style={{ ...G.input, ...(missing(l.unitCost) ? warnRing : {}) }} />
                    <button onClick={() => setLines((p) => p.filter((_, j) => j !== i))} className="h-8 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn} aria-label="Remove line"><Trash2 className="w-3 h-3 text-[#8b949e]" /></button>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap text-meta">
                    <select value={l.deviceId} onChange={(e) => { const d = devices.find((x) => x.id === e.target.value); setLine(i, { deviceId: e.target.value, deviceName: d ? `${d.manufacturer} ${d.model}` : "", keepText: false }); }} className="h-7 rounded-lg px-1 text-meta max-w-[260px]" style={selectStyle}>
                      <option value="">{l.keepText ? "Kept as text" : "Not in library"}</option>
                      {devices.map((d) => <option key={d.id} value={d.id}>{d.manufacturer} {d.model}{d.sku ? ` (${d.sku})` : ""}</option>)}
                    </select>
                    {l.deviceId ? <span className="text-emerald-300 font-bold">In library</span> : !l.keepText && <>
                      <button onClick={() => setAdding(adding === i ? null : i)} className="text-blue-300 font-bold cursor-pointer flex items-center gap-1"><BookPlus className="w-3 h-3" /> Add to library</button>
                      <button onClick={() => setLine(i, { keepText: true })} className="text-[#a3acb9] font-bold cursor-pointer">Keep as text</button>
                    </>}
                  </div>
                  {adding === i && <AddToLibrary line={l} onCancel={() => setAdding(null)} onAdd={(d) => addToLibrary(i, d)} />}
                </div>
              ))}
              <button onClick={() => setLines((p) => [...p, { partNumber: "", description: "", quantity: "1", unitCost: "", deviceId: "", deviceName: "", keepText: false, read: { quantity: true, unitCost: true } }])} className="h-8 px-3 rounded-lg text-[#c9d1d9] text-meta font-bold cursor-pointer" style={G.btn}>+ Item</button>
            </div>
          </div>
          <p className="text-[#c9d1d9] text-body">Total of the lines, shipping and other costs: <span className="text-white font-bold">{money(subtotal)}</span>{res.read.total !== null && <span className={Math.abs(res.read.total - subtotal) > 0.01 ? "text-amber-300" : "text-[#8b949e]"}> · the file's total: {money(res.read.total)}</span>}</p>
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        {res && <button disabled={busy} onClick={create} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#3b82f6" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Create order</button>}
      </div>
    </Overlay>
  );
}

function AddToLibrary({ line, onCancel, onAdd }: { line: DraftLine; onCancel: () => void; onAdd: (d: { manufacturer: string; model: string; category: CatalogDevice["category"] }) => void }) {
  const [d, setD] = useState({ manufacturer: "", model: line.partNumber || line.description, category: "other" as CatalogDevice["category"] });
  return (
    <div className="grid grid-cols-[1fr_1fr_130px_auto_auto] gap-1.5 items-end">
      <input value={d.manufacturer} onChange={(e) => setD({ ...d, manufacturer: e.target.value })} placeholder="Make" className="h-8 rounded-lg px-2 text-meta text-white" style={G.input} />
      <input value={d.model} onChange={(e) => setD({ ...d, model: e.target.value })} placeholder="Model" className="h-8 rounded-lg px-2 text-meta text-white" style={G.input} />
      <select value={d.category} onChange={(e) => setD({ ...d, category: e.target.value as CatalogDevice["category"] })} className="h-8 rounded-lg px-1 text-meta" style={selectStyle}>{DEVICE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
      <button disabled={!d.model.trim()} onClick={() => onAdd(d)} className="h-8 px-2 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }}>Add</button>
      <button onClick={onCancel} className="h-8 px-2 rounded-lg text-[#8b949e] text-meta font-bold cursor-pointer" style={G.btn}>Cancel</button>
    </div>
  );
}
