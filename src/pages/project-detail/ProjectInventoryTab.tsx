import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { Loader2, Search, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { itemTitle } from "../inventory/shared";
import type { InventoryItem } from "../../types";

// Assigning stock to a project from storage (was the project Inventory tab, EEST-009); used by the
// Equipment list (EEST-040).
// Admin: pick items in storage (counted stock with quantities) to assign to the project.
export function ReserveModal({ projectId, onClose, onDone }: { projectId: string; onClose: () => void; onDone: () => void }) {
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
      toast.success(`Assigned ${ids.length} item${ids.length === 1 ? "" : "s"}`);
      onDone();
    } catch (err) { toast.error((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || "Failed to assign"); setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[600px] max-h-[90vh] flex flex-col rounded-2xl p-5 gap-3" style={{ ...G.liquidGlass, background: "rgba(7,12,26,0.94)" }}>
        <div className="flex items-center justify-between"><h3 className="text-white text-[17px] font-extrabold">Assign to this project</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
        <div className="relative"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8b949e]" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search items in storage" className="h-9 rounded-xl pl-9 w-full text-[14px] text-white focus:outline-none" style={G.input} autoFocus /></div>
        <div className="flex-1 overflow-y-auto rounded-xl min-h-[200px]" style={G.subtle}>
          {!items ? <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 text-blue-400 animate-spin" /></div> : shown.length === 0 ? <p className="text-[#8b949e] text-body p-3">Nothing in storage matches.</p> : shown.map((i) => (
            <label key={i.id} className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-white/[0.04]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <input type="checkbox" checked={picked[i.id] !== undefined} onChange={() => toggle(i)} className="w-4 h-4 accent-violet-500" />
              <span className="min-w-0 flex-1"><span className="block text-white text-body font-bold truncate">{itemTitle(i)}</span><span className="block text-[#8b949e] text-meta font-mono truncate">{i.kind === "unit" ? i.serialNumber || "No serial number" : `${i.quantityOnHand} available`}</span></span>
              {i.kind === "bulk" && picked[i.id] !== undefined && <input type="number" min={1} max={i.quantityOnHand} value={picked[i.id]} onChange={(e) => setPicked({ ...picked, [i.id]: e.target.value })} className="w-20 h-8 rounded-lg px-2 text-body text-white text-right" style={G.input} aria-label={`Quantity of ${itemTitle(i)}`} />}
            </label>
          ))}
        </div>
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button onClick={reserve} disabled={busy || ids.length === 0} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#8b5cf6" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Assign {ids.length || ""}</button>
        </div>
      </motion.div>
    </div>
  );
}
