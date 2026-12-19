import { useCallback, useEffect, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { Boxes, Loader2, Package, Trash2, X } from "lucide-react";
import { API, ApiError, fileHref } from "../../api";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { G } from "../../lib/constants";
import { isTechRole, useCurrency, useRole } from "../../lib/contexts";
import { fmtDay } from "../../lib/utils";
import { goTo } from "../../lib/router";
import type { InventoryAction, InventoryCategory, InventoryItemDetail, InventoryLocation, Project } from "../../types";
import { ItemFormModal } from "./ItemFormModal";
import {
  ACTION_BUTTON_LABELS, actionLabel, BULK_ACTIONS, isLowStock, itemPhoto, itemTitle, MAIN_ACTIONS, TECH_ACTIONS, TECH_RETURN_FROM, UNIT_ACTIONS_FROM, UNIT_STATUS_META, whereLabel,
} from "./shared";
import { themed } from "../../lib/contrast";

const errMsg = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;
const when = (d: string) => new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

// An item's details, the actions available to the viewer (EEST-009: Assign to project, Return to
// storage and Report a problem; the rest under More for admins), and its full history.
export function ItemDetailModal({ itemId, locations, categories, onClose, onChanged }: { itemId: string; locations: InventoryLocation[]; categories: InventoryCategory[]; onClose: () => void; onChanged: () => void }) {
  const tech = isTechRole(useRole());
  const { fmtCents } = useCurrency();
  const [item, setItem] = useState<InventoryItemDetail | null>(null);
  const [action, setAction] = useState<InventoryAction | null>(null);
  const [form, setForm] = useState({ quantity: "", purpose: "", projectId: "", locationId: "", destination: "", notes: "" });
  const [projects, setProjects] = useState<Project[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const load = useCallback(() => API.inventory.get(itemId).then(setItem).catch(() => { toast.error("Failed to load item"); onClose(); }), [itemId, onClose]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project"))).catch(() => {}); }, []);

  if (!item) return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center"><div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)" }} /><Loader2 className="relative w-6 h-6 text-blue-400 animate-spin" /></div>
  );

  const unit = item.kind === "unit";
  const available: InventoryAction[] = unit
    ? (Object.keys(UNIT_ACTIONS_FROM) as InventoryAction[]).filter((a) => item.status && UNIT_ACTIONS_FROM[a]!.includes(item.status))
        .filter((a) => !tech || (TECH_ACTIONS.includes(a) && (a !== "check_in" || TECH_RETURN_FROM.includes(item.status!))))
    : BULK_ACTIONS.filter((a) => !tech || TECH_ACTIONS.includes(a));
  const mainActions = available.filter((a) => MAIN_ACTIONS.includes(a));
  const moreActions = tech ? [] : available.filter((a) => !MAIN_ACTIONS.includes(a));
  const fromProjects = (item.projects ?? []).filter((p) => p.reserved > 0);
  const activeLocations = locations.filter((l) => !l.archived);

  const startAction = (a: InventoryAction) => {
    setAction(a);
    setMoreOpen(false);
    setForm({ quantity: a === "adjust" ? String(item.quantityOnHand) : "", purpose: "", projectId: "", locationId: "", destination: "", notes: "" });
  };

  const submitAction = async () => {
    if (!action) return;
    setBusy(true);
    try {
      await API.inventory.act(item.id, {
        action,
        quantity: unit ? undefined : Number(form.quantity),
        purpose: form.purpose || undefined,
        projectId: form.projectId || undefined,
        locationId: form.locationId || undefined,
        destination: form.destination || undefined,
        notes: form.notes || undefined,
      });
      toast.success(ACTION_BUTTON_LABELS[action] + " — logged");
      setAction(null);
      await load();
      onChanged();
    } catch (err) { toast.error(errMsg(err, "Failed to log that")); }
    finally { setBusy(false); }
  };

  const deleteItem = async () => {
    setConfirmDelete(false);
    try { await API.inventory.deleteItem(item.id); toast.success("Item deleted"); onChanged(); onClose(); }
    catch (err) { toast.error(errMsg(err, "Failed to delete item")); }
  };

  const photos = item.photos.length ? item.photos : item.deviceImageUrl ? [item.deviceImageUrl] : [];
  const meta = item.status ? UNIT_STATUS_META[item.status] : null;
  const details: [string, string | undefined][] = unit
    ? [["Category", item.category], ["Make / model", [item.manufacturer, item.model].filter(Boolean).join(" ") || undefined], ["Serial", item.serialNumber], ["MAC", item.macAddress], ["Purchase date", item.purchaseDate && fmtDay(item.purchaseDate, { year: true })],
       ["Warranty expiry", item.warrantyExpiry && fmtDay(item.warrantyExpiry, { year: true })], ["Supplier", item.supplier], ...(!tech ? [["Purchase cost", item.purchaseCost !== undefined ? fmtCents(item.purchaseCost) : undefined] as [string, string | undefined]] : []),
       ["Location", whereLabel(item)]]
    : [["Category", item.category], ["Part number", item.partNumber], ["Size / spec", item.sizeSpec], ["Compatible with", item.compatibleWith], ["Supplier", item.supplier],
       ["Low-stock level", item.lowStockLevel?.toString()], ["Location", whereLabel(item)],
       ...(item.projects ?? []).map((p) => [p.projectName, [p.reserved && `${p.reserved} reserved`, p.installed && `${p.installed} installed`].filter(Boolean).join(" · ")] as [string, string | undefined])];
  const needsQty = !unit;
  const inputCls = "mt-1 w-full h-9 rounded-lg px-3 text-body text-ink";

  return (
    <>
    {editing && <ItemFormModal item={item} locations={locations} categories={categories} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(); onChanged(); }} />}
    <ConfirmDialog open={confirmDelete} title="Delete this item?" message="This removes the item and its whole history. Use Retire instead to keep the history." onConfirm={deleteItem} onCancel={() => setConfirmDelete(false)} />
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[760px] max-h-[90vh] overflow-y-auto rounded-2xl p-5 md:p-6 space-y-5" style={G.liquidGlass}>
        <div className="flex items-start gap-4">
          <div className="w-20 h-20 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center" style={{ background: "rgba(var(--ink),0.05)" }}>
            {itemPhoto(item) ? <img src={fileHref(itemPhoto(item)!)} alt="" className="w-full h-full object-cover" /> : unit ? <Package className="w-7 h-7 text-muted" /> : <Boxes className="w-7 h-7 text-muted" />}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-muted text-label font-extrabold uppercase tracking-widest">{unit ? `S/N ${item.serialNumber || "not recorded"}` : "Counted stock"}</p>
            <h3 className="text-ink text-[18px] font-extrabold truncate">{itemTitle(item)}</h3>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              {meta && <span className="inline-block px-2 py-0.5 rounded-lg text-meta font-extrabold" style={{ background: meta.bg, color: themed(meta.color) }}>{meta.label}</span>}
              {!unit && <span className="text-ink text-[14px] font-extrabold">{item.quantityOnHand} available</span>}
              {isLowStock(item) && <span className="px-1.5 py-0.5 rounded-md text-label font-extrabold uppercase" style={{ background: "rgba(245,158,11,0.15)", color: "var(--color-c-amber-400)" }}>Low stock</span>}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
          {details.map(([k, v]) => (
            <div key={k}><p className="text-muted text-meta font-bold">{k}</p><p className="text-fg text-body break-words">{v || "—"}</p></div>
          ))}
        </div>
        {(() => { const r = item.transactions.find((t) => t.purchaseOrderId); return r ? <button onClick={() => { onClose(); goTo(`/procurement/${r.purchaseOrderId}`); }} className="text-body font-bold text-blue-400 hover:underline cursor-pointer">Received on {r.purchaseOrderLabel} →</button> : null; })()}
        {item.notes && <p className="text-fg-2 text-body whitespace-pre-wrap rounded-xl p-3" style={G.subtle}>{item.notes}</p>}
        {photos.length > 1 && (
          <div className="flex gap-2 flex-wrap">{photos.map((p, i) => <a key={p + i} href={fileHref(p)} target="_blank" rel="noreferrer"><img src={fileHref(p)} alt="" className="w-16 h-16 rounded-lg object-cover" style={{ border: "1px solid rgba(var(--ink),0.12)" }} /></a>)}</div>
        )}

        {(mainActions.length > 0 || !tech) && (
          <div className="space-y-3">
            <div className="flex gap-2 flex-wrap items-center">
              {mainActions.map((a) => (
                <button key={a} onClick={() => (action === a ? setAction(null) : startAction(a))} className="h-8 px-3 rounded-xl text-meta font-extrabold cursor-pointer" style={action === a ? { background: "var(--color-solid-blue)", color: "var(--color-on-solid)" } : { ...G.btn, color: a === "mark_defective" ? "var(--color-c-rose-400)" : "var(--color-fg)" }}>{ACTION_BUTTON_LABELS[a]}</button>
              ))}
              {!tech && (
                <div className="relative">
                  <button onClick={() => setMoreOpen((o) => !o)} className="h-8 px-3 rounded-xl text-meta font-extrabold cursor-pointer text-fg-2" style={G.btn}>More ▾</button>
                  {moreOpen && (
                    <div className="absolute left-0 top-full mt-1 z-20 w-56 rounded-xl overflow-hidden py-1" style={{ background: "var(--color-canvas)", border: "1px solid rgba(var(--ink),0.12)" }}>
                      {moreActions.map((a) => <button key={a} onClick={() => startAction(a)} className="w-full text-left px-3 py-2 text-body text-fg hover:bg-ink/[0.06] cursor-pointer">{ACTION_BUTTON_LABELS[a]}</button>)}
                      <button onClick={() => { setMoreOpen(false); setEditing(true); }} className="w-full text-left px-3 py-2 text-body text-fg hover:bg-ink/[0.06] cursor-pointer">Edit</button>
                      <button onClick={() => { setMoreOpen(false); setConfirmDelete(true); }} className="w-full text-left px-3 py-2 text-body text-rose-400 hover:bg-rose-500/10 cursor-pointer flex items-center gap-1.5"><Trash2 className="w-3.5 h-3.5" /> Delete</button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {action && (
              <div className="rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-3" style={G.subtle}>
                {needsQty && (
                  <label className="block text-muted text-meta font-bold">{action === "adjust" ? "New count on the shelf" : "Quantity"}
                    <input type="number" min={0} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className={inputCls} style={G.input} />
                  </label>
                )}
                {action === "reserve" && (
                  <label className="block text-muted text-meta font-bold">Project
                    <select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })} className={`${inputCls} cursor-pointer`} style={{ ...G.input, background: "var(--color-canvas)" }}>
                      <option value="">Pick a project…</option>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                )}
                {action === "check_in" && !unit && fromProjects.length > 0 && (
                  <label className="block text-muted text-meta font-bold">Comes back from
                    <select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })} className={`${inputCls} cursor-pointer`} style={{ ...G.input, background: "var(--color-canvas)" }}>
                      <option value="">No project (extra stock)</option>
                      {fromProjects.map((p) => <option key={p.projectId} value={p.projectId}>{p.projectName} ({p.reserved})</option>)}
                    </select>
                  </label>
                )}
                {(action === "check_in" || action === "received") && (
                  <label className="block text-muted text-meta font-bold">Location
                    <select value={form.locationId} onChange={(e) => setForm({ ...form, locationId: e.target.value })} className={`${inputCls} cursor-pointer`} style={{ ...G.input, background: "var(--color-canvas)" }}>
                      <option value="">{item.locationName ? `Keep (${item.locationName})` : locations.find((l) => l.isDefault)?.name ?? "Storage Unit"}</option>
                      {activeLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </label>
                )}
                {(action === "send_for_repair" || action === "send_to_supplier") && (
                  <label className="block text-muted text-meta font-bold">Destination
                    <input value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} placeholder="e.g. supplier or repair shop" className={inputCls} style={G.input} />
                  </label>
                )}
                <label className="block text-muted text-meta font-bold sm:col-span-2">{action === "mark_defective" ? "What's wrong?" : "Note (optional)"}
                  <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={inputCls} style={G.input} />
                </label>
                <div className="sm:col-span-2 flex justify-end gap-2">
                  <button onClick={() => setAction(null)} className="h-9 px-4 rounded-xl text-muted text-body font-bold cursor-pointer" style={G.btn}>Cancel</button>
                  <button onClick={submitAction} disabled={busy || (action === "reserve" && !form.projectId) || (action === "mark_defective" && !form.notes.trim()) || (needsQty && form.quantity === "")} className="h-9 px-4 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "var(--color-solid-emerald)" }}>{busy ? "Saving…" : ACTION_BUTTON_LABELS[action]}</button>
                </div>
              </div>
            )}
          </div>
        )}

        <div>
          <h4 className="text-ink text-[14px] font-extrabold mb-3">History</h4>
          {item.transactions.length === 0 ? <p className="text-muted text-body">No activity yet.</p> : (
            <ol className="relative ml-2 space-y-3" style={{ borderLeft: "1px solid rgba(var(--ink),0.10)" }}>
              {[...item.transactions].reverse().map((tx) => {
                const s = tx.statusAfter ? UNIT_STATUS_META[tx.statusAfter] : null;
                const extras = [
                  tx.projectName && (tx.action === "install" || tx.action === "remove_from_site" ? `at ${tx.projectName}` : `for ${tx.projectName}`),
                  tx.destination && (tx.action === "install" ? `as ${tx.destination}` : `to ${tx.destination}`),
                  tx.locationName && (tx.action === "check_in" || tx.action === "received") && `into ${tx.locationName}`,
                ].filter(Boolean).join(" ");
                return (
                  <li key={tx.id} className="pl-4 relative">
                    <span className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full" style={{ background: s?.color ?? "var(--color-muted)" }} />
                    <p className="text-fg text-body">
                      <span className="font-extrabold">{actionLabel(tx)}</span>
                      {!unit && tx.quantity !== 0 && <span className="text-muted"> {tx.quantity > 0 ? "+" : ""}{tx.quantity}{tx.quantityAfter !== undefined ? ` → ${tx.quantityAfter}` : ""}</span>}
                      {extras && <span className="text-fg-2"> {extras}</span>}
                    </p>
                    <p className="text-muted text-meta">{when(tx.createdAt)} · {tx.userName}{tx.holderName && tx.holderName !== tx.userName ? ` (${tx.action === "check_in" ? "returned by" : "to"} ${tx.holderName})` : ""}{tx.purpose ? ` · ${tx.purpose}` : ""}</p>
                    {tx.batchItems && tx.batchItems.length > 0 && <p className="text-muted text-meta">Same batch: {tx.batchItems.map((b) => (b.serialNumber ? `${b.name} (${b.serialNumber})` : `${b.name} ×${b.quantity}`)).join(", ")}</p>}
                    {tx.notes && <p className="text-muted text-meta italic">{tx.notes}</p>}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </motion.div>
    </div>
    </>
  );
}
