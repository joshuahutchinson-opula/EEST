import { motion } from "motion/react";
import { ChevronRight, RotateCcw, X } from "lucide-react";
import { G, TEAM } from "../../lib/constants";
import type { WorkbookAuditEntry } from "../../types";
import { solidFill } from "../../lib/contrast";

export function FieldAuditModal({ open, entries, onClose, onRevert }: { open: boolean; entries: WorkbookAuditEntry[]; onClose: () => void; onRevert: (entry: WorkbookAuditEntry) => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.93 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={e => e.stopPropagation()} className="relative z-10 w-full max-w-[500px] max-h-[70vh] overflow-y-auto rounded-2xl" style={G.liquidGlass}>
        <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}><h3 className="text-ink text-[16px] font-extrabold">Change History</h3><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button></div>
        <div className="p-4 space-y-2">{entries.length === 0 ? <p className="text-muted text-[14px] text-center py-4">No changes recorded</p> : entries.map(entry => (<div key={entry.id} className="flex items-start gap-3 p-3 rounded-xl" style={{ background: "rgba(var(--ink),0.03)" }}><div className="w-7 h-7 rounded-full flex items-center justify-center text-meta font-extrabold text-on-solid flex-shrink-0" style={{ background: solidFill(TEAM.find(t => t.name === entry.changedBy)?.color || "#3b82f6") }}>{TEAM.find(t => t.name === entry.changedBy)?.initials || "??"}</div><div className="flex-1 min-w-0"><p className="text-ink text-body font-bold">{entry.fieldPath}</p><div className="flex items-center gap-1.5 mt-1 text-meta"><span className="text-rose-400 line-through">{entry.oldValue}</span><ChevronRight className="w-3 h-3 text-muted" /><span className="text-emerald-400">{entry.newValue}</span></div><p className="text-muted text-meta mt-1">{new Date(entry.changedAt).toLocaleString()}</p></div>{entry.entityType && entry.entityId && entry.field && <button onClick={() => onRevert(entry)} className="flex items-center gap-1 h-7 px-2 rounded-lg text-meta font-extrabold text-muted hover:text-ink cursor-pointer flex-shrink-0" style={G.btn} title={`Set back to ${entry.oldValue}`}><RotateCcw className="w-3 h-3" /> Revert</button>}</div>))}</div>
      </motion.div>
    </div>
  );
}
