import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { G } from "../../lib/constants";
import { useCurrency, useRole } from "../../lib/contexts";
import type { CatalogDevice } from "../../types";
import { DeviceImage } from "./DeviceImage";
import { SourceLinks } from "./Suppliers";
import { CAT_COLOR_DS } from "./shared";
import { compareRows } from "./compare";

// EEST-066: up to four devices of one type side by side, one row per spec. Differing rows say
// "Differs" in words as well as being tinted. Prices only for admins (the server sends none to
// anyone else), and only for devices the library already prices.
export function DeviceCompare({ devices, onRemove, onClose }: { devices: CatalogDevice[]; onRemove: (id: string) => void; onClose: () => void }) {
  const admin = useRole() === "admin";
  const { fmt } = useCurrency();
  const [diffOnly, setDiffOnly] = useState(false);
  const rows = useMemo(() => {
    const specs = compareRows(devices);
    const prices = devices.map((d) => (admin && d.price ? fmt(d.price) : null));
    const priced = prices.some(Boolean) ? [{ key: "price", label: "Price", values: prices, differs: new Set(prices).size > 1 }] : [];
    return [...priced, ...specs];
  }, [devices, admin, fmt]);
  const shown = diffOnly ? rows.filter((r) => r.differs) : rows;
  const differing = rows.filter((r) => r.differs).length;
  const cc = CAT_COLOR_DS[devices[0]?.category] ?? CAT_COLOR_DS.other;
  const cell = "px-3 py-2 align-top text-meta break-words";
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-2 md:p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.7)", backdropFilter: "blur(10px)" }} />
      <motion.div role="dialog" aria-label="Compare devices" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()}
        className="relative z-10 w-full max-w-[1100px] max-h-[92vh] min-w-0 flex flex-col rounded-3xl overflow-hidden"
        style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "0 40px 100px rgba(0,0,0,calc(0.95*var(--shadow-k)))" }}>
        <div className="px-4 md:px-6 py-4 flex items-center gap-3 flex-wrap flex-shrink-0" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
          <div className="flex-1 min-w-0">
            <h2 className="text-ink text-[1.15rem] font-extrabold">Compare {cc.label.toLowerCase()} devices</h2>
            <p className="text-muted text-meta">{devices.length} devices · {differing} of {rows.length} specs differ</p>
          </div>
          <button type="button" role="switch" aria-checked={diffOnly} onClick={() => setDiffOnly(!diffOnly)} className="flex items-center gap-2 cursor-pointer">
            <span className="w-9 h-5 rounded-full relative transition-colors" style={{ background: diffOnly ? "var(--color-solid-blue)" : "rgba(var(--ink),0.15)" }}>
              <span className="absolute top-0.5 w-4 h-4 rounded-full transition-all" style={{ left: diffOnly ? 18 : 2, background: "var(--color-on-solid)" }} />
            </span>
            <span className="text-ink text-meta font-bold">Show differences only</span>
          </button>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer min-w-[44px] min-h-[44px]" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-4 h-4 text-muted" /></button>
        </div>
        {/* The table scrolls inside itself on a narrow screen; the page never scrolls sideways. */}
        <div className="flex-1 min-h-0 overflow-auto">
          <table className="w-full table-fixed border-separate border-spacing-0" style={{ minWidth: `${140 + devices.length * 170}px` }}>
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 w-[140px]" style={{ background: "rgb(var(--panel))" }}><span className="sr-only">Spec</span></th>
                {devices.map((d) => (
                  <th key={d.id} scope="col" className="sticky top-0 z-10 px-3 py-3 text-left align-top font-normal" style={{ background: "rgb(var(--panel))", borderBottom: "1px solid rgba(var(--ink),0.08)" }}>
                    <div className="flex items-start gap-2">
                      <div className="w-16 h-16 flex-shrink-0 rounded-xl overflow-hidden" style={G.subtle}><DeviceImage device={d} className="w-full h-full object-contain p-1" iconClassName="w-6 h-6 text-muted" /></div>
                      <button onClick={() => onRemove(d.id)} aria-label={`Remove ${d.model} from comparison`} title="Remove" className="ml-auto w-7 h-7 rounded-lg flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-3.5 h-3.5 text-muted" /></button>
                    </div>
                    <p className="text-ink text-body font-extrabold mt-2 break-words">{d.model}</p>
                    <p className="text-muted text-meta font-bold">{d.manufacturer}</p>
                    {d.sourceSupplier && <p className="text-muted text-meta">From {d.sourceSupplier}</p>}
                    <SourceLinks sourceUrl={d.sourceUrl} datasheetUrl={d.datasheetUrl} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={devices.length + 1} className="px-4 py-6 text-muted text-body text-center">{diffOnly ? "These devices match on every spec listed." : "No specs listed for these devices."}</td></tr>}
              {shown.map((r) => {
                const tint = r.differs ? { background: "rgba(245,158,11,0.08)" } : undefined;
                return (
                  <tr key={r.key}>
                    <th scope="row" className="sticky left-0 z-10 px-3 py-2 text-left align-top" style={{ background: "rgb(var(--panel))", borderTop: "1px solid rgba(var(--ink),0.06)" }}>
                      <div style={tint} className="-mx-3 -my-2 px-3 py-2 h-full">
                        <span className="block text-muted text-meta font-bold break-words">{r.label}</span>
                        {r.differs && <span className="inline-block mt-0.5 px-1.5 rounded text-label font-extrabold uppercase" style={{ color: "var(--color-c-amber-400)", border: "1px solid rgba(245,158,11,0.35)" }}>Differs</span>}
                      </div>
                    </th>
                    {r.values.map((v, i) => <td key={i} className={`${cell} ${v === null ? "text-muted" : "text-ink"}`} style={{ ...tint, borderTop: "1px solid rgba(var(--ink),0.06)" }}>{v ?? <span aria-label="Not listed">—</span>}</td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </motion.div>
    </div>
  );
}

// A Compare tick for a device card or the device detail.
export function CompareTick({ checked, disabledReason, onToggle, label }: { checked: boolean; disabledReason?: string; onToggle: () => void; label: string }) {
  const off = !checked && !!disabledReason;
  return (
    <label onClick={(e) => e.stopPropagation()} title={off ? disabledReason : undefined}
      className={`inline-flex items-center gap-1.5 text-meta font-bold select-none ${off ? "text-muted opacity-60 cursor-not-allowed" : "text-fg cursor-pointer"}`}>
      <input type="checkbox" checked={checked} disabled={off} onChange={onToggle} aria-label={`Compare ${label}`} className="w-3.5 h-3.5 cursor-pointer disabled:cursor-not-allowed" style={{ accentColor: "var(--color-solid-blue)" }} />
      {off ? disabledReason : "Compare"}
    </label>
  );
}
