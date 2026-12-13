import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { Boxes, Loader2, Package, PackageOpen, Plus, Search, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { G } from "../../lib/constants";
import { actionLabel, itemTitle, UNIT_STATUS_META } from "../inventory/shared";
import type { InventoryItem, InventoryTransaction, ProjectInventory } from "../../types";

const when = (d: string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const latestText = (t?: InventoryTransaction) => (t ? `${actionLabel(t)} ${when(t.createdAt)} by ${t.userName}${t.holderName && t.holderName !== t.userName ? ` (to ${t.holderName})` : ""}` : "");

// Everything in inventory linked to the project: units reserved for it, checked out for it or
// installed there, and bulk stock reserved, checked out or installed for it, each with its latest
// log entry. Admins reserve more from what's in storage.
export function ProjectInventoryTab({ projectId, tech }: { projectId: string; tech: boolean }) {
  const [data, setData] = useState<ProjectInventory | null>(null);
  const [reserving, setReserving] = useState(false);
  const load = useCallback(() => API.inventory.forProject(projectId).then(setData).catch(() => { setData({ units: [], bulk: [] }); toast.error("Failed to load inventory"); }), [projectId]);
  useEffect(() => { load(); }, [load]);

  if (!data) return <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 text-blue-400 animate-spin" /></div>;
  const empty = data.units.length === 0 && data.bulk.length === 0;
  return (
    <div className="space-y-3">
      {reserving && <ReserveModal projectId={projectId} onClose={() => setReserving(false)} onDone={() => { setReserving(false); load(); }} />}
      <div className="flex items-center justify-between">
        <p className="text-[#8b949e] text-[13px]">{data.units.length} unit{data.units.length === 1 ? "" : "s"} · {data.bulk.length} bulk item{data.bulk.length === 1 ? "" : "s"}</p>
        {!tech && <button onClick={() => setReserving(true)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#8b5cf6" }}><Plus className="w-3 h-3" /> Reserve</button>}
      </div>
      {empty ? <EmptyState icon={PackageOpen} title="Nothing linked yet" description={tech ? "Units reserved, checked out or installed for this project show here." : "Reserve units or stock from storage, or check items out for this project from Inventory."} /> : (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          {data.units.map((u) => {
            const meta = u.status ? UNIT_STATUS_META[u.status] : null;
            return (
              <div key={u.id} className="flex items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <Package className="w-4 h-4 text-[#8b949e] flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-white text-[13px] font-bold truncate">{itemTitle(u)} <span className="text-[#8b949e] font-mono font-normal">{u.serialNumber}</span></p>
                  <p className="text-[#8b949e] text-[12px] truncate">{latestText(u.latest)}{u.status === "checked_out" && u.holderName ? ` · with ${u.holderName}` : ""}</p>
                  {u.assetLabel && <p className="text-blue-300 text-[12px] truncate">For asset: {u.assetLabel}</p>}
                </div>
                {meta && <span className="px-2 py-0.5 rounded-lg text-[11px] font-extrabold whitespace-nowrap" style={{ background: meta.bg, color: meta.color }}>{meta.label}</span>}
              </div>
            );
          })}
          {data.bulk.map((b) => (
            <div key={b.id} className="flex items-center gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <Boxes className="w-4 h-4 text-[#8b949e] flex-shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-white text-[13px] font-bold truncate">{b.name}</p>
                <p className="text-[#8b949e] text-[12px] truncate">{latestText(b.latest)}</p>
                {b.assetLabel && <p className="text-blue-300 text-[12px] truncate">For asset: {b.assetLabel}</p>}
              </div>
              <span className="text-[#c9d1d9] text-[12px] font-bold whitespace-nowrap">{[b.reserved && `${b.reserved} reserved`, b.checkedOut && `${b.checkedOut} checked out`, b.installed && `${b.installed} installed`].filter(Boolean).join(" · ")}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Admin: pick in-storage units and bulk items (with quantities) to reserve for the project.
function ReserveModal({ projectId, onClose, onDone }: { projectId: string; onClose: () => void; onDone: () => void }) {
  const [items, setItems] = useState<InventoryItem[] | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { API.inventory.items().then((all) => setItems(all.filter((i) => (i.kind === "unit" ? i.status === "in_storage" : i.quantityOnHand > 0)))).catch(() => setItems([])); }, []);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (items ?? []).filter((i) => !t || [itemTitle(i), i.serialNumber, i.partNumber, i.manufacturer, i.model].some((v) => v?.toLowerCase().includes(t))).slice(0, 200);
  }, [items, q]);
  const ids = Object.keys(picked);
  const toggle = (i: InventoryItem) => setPicked((p) => { const n = { ...p }; if (n[i.id] !== undefined) delete n[i.id]; else n[i.id] = i.kind === "bulk" ? "1" : ""; return n; });

  const reserve = async () => {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await API.inventory.batchAction({ action: "reserve", projectId, items: ids.map((id) => { const it = items!.find((i) => i.id === id)!; return it.kind === "bulk" ? { id, quantity: Number(picked[id]) || 0 } : { id }; }) });
      toast.success(`Reserved ${ids.length} item${ids.length === 1 ? "" : "s"}`);
      onDone();
    } catch (err) { toast.error((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || "Failed to reserve"); setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[600px] max-h-[90vh] flex flex-col rounded-2xl p-5 gap-3" style={{ ...G.liquidGlass, background: "rgba(7,12,26,0.94)" }}>
        <div className="flex items-center justify-between"><h3 className="text-white text-[17px] font-extrabold">Reserve for this project</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
        <div className="relative"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8b949e]" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search in-storage units and stock" className="h-9 rounded-xl pl-9 w-full text-[14px] text-white focus:outline-none" style={G.input} autoFocus /></div>
        <div className="flex-1 overflow-y-auto rounded-xl min-h-[200px]" style={G.subtle}>
          {!items ? <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 text-blue-400 animate-spin" /></div> : shown.length === 0 ? <p className="text-[#8b949e] text-[13px] p-3">Nothing in storage matches.</p> : shown.map((i) => (
            <label key={i.id} className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-white/[0.04]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <input type="checkbox" checked={picked[i.id] !== undefined} onChange={() => toggle(i)} className="w-4 h-4 accent-violet-500" />
              <span className="min-w-0 flex-1"><span className="block text-white text-[13px] font-bold truncate">{itemTitle(i)}</span><span className="block text-[#8b949e] text-[11px] font-mono truncate">{i.kind === "unit" ? i.serialNumber || "No serial" : `${i.quantityOnHand} on hand`}</span></span>
              {i.kind === "bulk" && picked[i.id] !== undefined && <input type="number" min={1} max={i.quantityOnHand} value={picked[i.id]} onChange={(e) => setPicked({ ...picked, [i.id]: e.target.value })} className="w-20 h-8 rounded-lg px-2 text-[13px] text-white text-right" style={G.input} aria-label={`Quantity of ${itemTitle(i)}`} />}
            </label>
          ))}
        </div>
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button onClick={reserve} disabled={busy || ids.length === 0} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#8b5cf6" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Reserve {ids.length || ""}</button>
        </div>
      </motion.div>
    </div>
  );
}
