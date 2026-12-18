import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { Package, Search, X } from "lucide-react";
import { fileHref } from "../../api";
import { G } from "../../lib/constants";
import type { InventoryItem } from "../../types";
import { itemPhoto, itemTitle, UNIT_STATUS_META } from "../inventory/shared";

// Pick the inventory unit that was installed as a device. The server sends the units of the device's
// Device Library model (units) and every other available unit (others), all in storage or reserved
// for the project. EEST-046: a search box (focused on open) searches all of them by name, model,
// manufacturer, serial, MAC and storage location; units matching the device stay first. Arrows move,
// Enter picks, Esc closes.
const storageOf = (u: InventoryItem) => [u.locationName, u.storageSpot].filter(Boolean).join(" · ");
const haystack = (u: InventoryItem) => [u.name, u.model, u.manufacturer, u.serialNumber, u.macAddress, u.locationName, u.storageSpot].filter(Boolean).join(" ").toLowerCase();
const matchesQuery = (u: InventoryItem, q: string) => {
  const text = haystack(u);
  const bare = text.replace(/[:\-.]/g, "");
  // Every word must appear; MACs also match without their separators.
  return q.split(/\s+/).filter(Boolean).every((w) => text.includes(w) || bare.includes(w.replace(/[:\-.]/g, "")));
};

export function UnitPickerModal({ deviceName, units, others = [], matchedModel, busy, onPick, onClose }: { deviceName: string; units: InventoryItem[]; others?: InventoryItem[]; matchedModel: boolean; busy: boolean; onPick: (unit: InventoryItem) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const q = query.trim().toLowerCase();
  // With a model match: matching units first, then search results from every other unit. Without
  // one, every available unit is in units: one plain list, narrowed by the search.
  const matching = useMemo(() => (matchedModel ? units.filter((u) => !q || matchesQuery(u, q)) : []), [matchedModel, units, q]);
  const rest = useMemo(() => {
    if (!matchedModel) return units.filter((u) => !q || matchesQuery(u, q));
    return q ? others.filter((u) => matchesQuery(u, q)) : [];
  }, [matchedModel, others, units, q]);
  const shown = [...matching, ...rest];
  useEffect(() => { setActive(0); }, [q]);
  useEffect(() => { listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); const u = shown[active]; if (u && !busy) onPick(u); }
  };
  const clear = () => { setQuery(""); inputRef.current?.focus(); };

  const row = (u: InventoryItem, index: number) => {
    const photo = itemPhoto(u);
    const meta = u.status ? UNIT_STATUS_META[u.status] : null;
    const model = [u.manufacturer, u.model].filter(Boolean).join(" ");
    const where = storageOf(u);
    const on = index === active;
    return (
      <button key={u.id} data-index={index} disabled={busy} onClick={() => onPick(u)} onMouseEnter={() => setActive(index)}
        className="w-full flex items-center gap-3 p-2 rounded-xl text-left cursor-pointer disabled:opacity-50"
        style={on ? { ...G.subtle, background: "rgba(255,255,255,0.08)", outline: "1px solid rgba(59,130,246,0.55)" } : G.subtle}>
        <div className="w-9 h-9 rounded-lg overflow-hidden flex items-center justify-center flex-shrink-0" style={{ background: "rgba(255,255,255,0.04)" }}>{photo ? <img src={fileHref(photo)} alt="" className="w-full h-full object-cover" /> : <Package className="w-4 h-4 text-[#8b949e]" />}</div>
        <div className="flex-1 min-w-0">
          <p className="text-white text-body font-bold truncate">{itemTitle(u)}{model && model !== itemTitle(u) && <span className="text-[#8b949e] font-semibold"> · {model}</span>}</p>
          <p className="text-[#8b949e] text-meta truncate"><span className="font-mono">S/N {u.serialNumber || "—"}{u.macAddress ? ` · ${u.macAddress}` : ""}</span>{where ? ` · ${where}` : ""}</p>
        </div>
        {meta && <span className="px-2 py-0.5 rounded-lg text-meta font-extrabold whitespace-nowrap" style={{ background: meta.bg, color: meta.color }}>{meta.label}</span>}
      </button>
    );
  };
  const heading = (text: string) => <p className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest pt-1">{text}</p>;

  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose} onKeyDown={onKey}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[520px] max-h-[85vh] flex flex-col rounded-2xl p-6 gap-3" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-white text-[16px] font-extrabold">Which item did you install?</h3><p className="text-[#8b949e] text-meta">{deviceName}</p></div>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        <div className="flex items-center gap-2 h-10 px-3 rounded-xl flex-shrink-0" style={G.input}>
          <Search className="w-4 h-4 text-[#8b949e] flex-shrink-0" />
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, model, serial, MAC or location" className="flex-1 bg-transparent text-white text-body focus:outline-none" aria-label="Search units" />
          {query && <button onClick={clear} aria-label="Clear search" className="text-[#8b949e] hover:text-white cursor-pointer"><X className="w-3.5 h-3.5" /></button>}
        </div>
        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
          {matching.length > 0 && heading("Matches this device")}
          {matching.map((u, i) => row(u, i))}
          {matchedModel && rest.length > 0 && heading("Search results")}
          {rest.map((u, i) => row(u, matching.length + i))}
          {shown.length === 0 && (q
            ? <p className="text-[#8b949e] text-body py-2">No units match. <button onClick={clear} className="text-blue-400 font-bold cursor-pointer">Clear search</button></p>
            : <p className="text-[#8b949e] text-body py-2">{matchedModel ? "No units of this model in storage or reserved for this project. Search to find another unit." : "No units in storage or reserved for this project."}</p>)}
          {matchedModel && !q && matching.length > 0 && others.length > 0 && <p className="text-[#8b949e] text-meta pt-1">Search to find any other available unit.</p>}
        </div>
        <button onClick={onClose} className="w-full h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer flex-shrink-0" style={G.btn}>Skip</button>
      </motion.div>
    </div>
  );
}
