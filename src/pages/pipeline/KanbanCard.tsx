import { useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { Building2, Calendar, CalendarClock, Camera, Eye, Fingerprint, MoreHorizontal, Repeat, StickyNote, Trash2, Wrench } from "lucide-react";
import { clsx } from "clsx";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { leadSourceStyle, SUPPORT_TYPE_LABELS } from "../../lib/constants";
import { isTechRole, useCurrency, useRole } from "../../lib/contexts";
import { fmtDay, projectStageBadge } from "../../lib/utils";
import { daysUntil } from "../dashboard/shared";
import type { Column, Project, ProjectColumn } from "../../types";
import { DemoChip } from "../../components/DemoChip";
import { ClientLogo, useClientLogos } from "../../components/ClientLogo";
import { solidFill, themed } from "../../lib/contrast";

export function KanbanCard({ project, column, dragging, onDragStart, onDragEnd, onClick, onQuickView, onDelete, onMoveToProjects }: { project: Project; column: Column | ProjectColumn; dragging: string | null; onDragStart: (e: React.DragEvent<HTMLDivElement>, id: string) => void; onDragEnd: () => void; onClick: () => void; onQuickView: () => void; onDelete: (id: string) => void; onMoveToProjects?: (id: string) => void; }) {
  const { fmt } = useCurrency();
  const tech = isTechRole(useRole());
  const isDragging = dragging === project.id;
  const clientLogos = useClientLogos();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ls = project.leadSource ? leadSourceStyle(project.leadSource) : null;
  const isProjectPipeline = project.pipelineType === "project";
  const isOverdue = project.dueDate ? daysUntil(project.dueDate) < 0 && !["win","lose","complete"].includes(project.stage) && project.projectStage !== "complete" : false;
  const isDueSoon = project.dueDate && !isOverdue ? daysUntil(project.dueDate) < 7 && !["win","lose","complete"].includes(project.stage) && project.projectStage !== "complete" : false;
  const [showNotes, setShowNotes] = useState(false);
  const allCollaborators = project.collaborators || [];
  const psBadge = isProjectPipeline ? projectStageBadge(project.projectStage || "planning") : null;
  // Client SLA cards (sla stage) can't be dragged or deleted: they follow the client's SLA.
  const slaCard = isProjectPipeline && project.projectStage === "sla";

  return (
    <>
      {confirmDelete && <ConfirmDialog open={confirmDelete} title="Delete Project" message={`Are you sure you want to delete "${project.name}"? This action cannot be undone.`} onConfirm={() => { onDelete(project.id); setConfirmDelete(false); toast.success("Project deleted"); }} onCancel={() => setConfirmDelete(false)} />}
      <motion.div data-tour="db-kanban-card" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }} draggable={!slaCard} onDragStart={(e) => { e.stopPropagation(); onDragStart(e as unknown as React.DragEvent<HTMLDivElement>, project.id); }} onDragEnd={onDragEnd} onClick={onClick} className={clsx("group relative rounded-2xl cursor-pointer select-none transition-all duration-200", isDragging ? "opacity-25 scale-[0.96]" : "md:hover:-translate-y-1")} style={{ background: "rgba(var(--ink),0.055)", backdropFilter: "blur(24px)", border: isDragging ? "1px solid rgba(var(--ink),0.05)" : "1px solid rgba(var(--ink),0.11)", borderLeft: `3px solid ${isProjectPipeline ? (psBadge?.color || "#3b82f6") : column.color}`, boxShadow: isDragging ? "none" : "0 2px 16px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.09)" }}>
        <div className="p-3 md:p-4 md:pl-5">
          <div className="flex items-start justify-between gap-2 mb-2">
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
              {isOverdue && <span className="w-2 h-2 rounded-full bg-rose-500 flex-shrink-0" title="Overdue" />}
              {isDueSoon && !isOverdue && <span className="w-2 h-2 rounded-full bg-amber-500 flex-shrink-0" title="Due soon" />}
              <h3 className="text-ink text-[14px] md:text-[15px] font-bold leading-snug break-words">{project.name}</h3>
              <DemoChip show={!!project.isDemo} />
            </div>
            <div className="relative flex-shrink-0">
              <button onClick={(e) => { e.stopPropagation(); setMenuOpen(!menuOpen); }} className="opacity-0 group-hover:opacity-100 transition-opacity w-8 h-8 rounded-lg hover:bg-ink/10 flex items-center justify-center mt-0.5 cursor-pointer min-w-[44px] min-h-[44px] md:min-w-0 md:min-h-0"><MoreHorizontal className="w-3.5 h-3.5 text-muted" /></button>
              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={(e) => { e.stopPropagation(); setMenuOpen(false); }} />
                  <div className="absolute right-0 top-7 z-20 w-40 rounded-xl overflow-hidden py-1" style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.12)", boxShadow: "0 8px 32px rgba(0,0,0,calc(0.8*var(--shadow-k)))", backdropFilter: "blur(20px)" }}>
                    <button onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onQuickView(); }} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-fg text-[14px] font-bold hover:bg-ink/[0.06] transition-colors text-left cursor-pointer min-h-[44px]"><Eye className="w-3.5 h-3.5" /> Quick view</button>
                    {!tech && !slaCard && <button onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); setMenuOpen(false); }} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-rose-400 text-[14px] font-bold hover:bg-rose-500/10 transition-colors text-left cursor-pointer min-h-[44px]"><Trash2 className="w-3.5 h-3.5" /> Delete</button>}
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 mb-1">{project.clientId && clientLogos[project.clientId] ? <ClientLogo clientId={project.clientId} kind="icon" height={14} maxWidth={36} /> : <Building2 className="w-3 h-3 text-muted flex-shrink-0" />}<span className="text-muted text-meta md:text-body font-bold truncate">{project.client}</span></div>
          <div className="flex items-center flex-wrap gap-1.5 mb-2">
            {isProjectPipeline ? (
              <>
                {psBadge && <span className={clsx("text-meta font-extrabold px-1.5 py-0.5 rounded-full", psBadge.cls)}>{psBadge.label}</span>}
                {project.supportType && <span className="text-meta font-extrabold px-1.5 py-0.5 rounded-full" style={{ background: "rgba(139,92,246,0.15)", color: "var(--color-c-violet-400)" }}>{SUPPORT_TYPE_LABELS[project.supportType]}</span>}
              </>
            ) : (
              <>
                {ls && <span className="text-meta font-extrabold px-1.5 py-0.5 rounded-full" style={{ background: ls.bg, color: themed(ls.text) }}>{project.leadSource}</span>}
                <span className={clsx("text-label md:text-label font-bold px-1.5 py-0.5 rounded-full uppercase tracking-wide", project.risk === "high" ? "bg-rose-500/20 text-rose-400" : project.risk === "medium" ? "bg-amber-500/20 text-amber-400" : "bg-emerald-500/20 text-emerald-400")}>{project.risk}</span>
              </>
            )}
          </div>
          {slaCard && <SlaDetails sla={project.sla} />}
          {!slaCard && <>
          {!isProjectPipeline && project.value != null && <div className="flex items-center gap-2 mb-2.5"><span className="text-ink font-extrabold text-[16px] md:text-[17px] tracking-tight">{fmt(project.value, true)}</span></div>}
          <div className="flex items-center gap-3 mb-3">
            <span className="flex items-center gap-1 text-muted text-[14px] md:text-[15px] font-semibold"><Camera className="w-3 h-3" />{project.cameras} cams</span>
            <span className="flex items-center gap-1 text-muted text-[14px] md:text-[15px] font-semibold"><Fingerprint className="w-3 h-3" />{project.devices} devices</span>
          </div>
          {project.notes && (
            <div className="relative mb-2">
              <button onClick={(e) => { e.stopPropagation(); setShowNotes(!showNotes); }} className="text-body text-muted hover:text-fg font-extrabold cursor-pointer flex items-center gap-1"><StickyNote className="w-3 h-3" /> Notes</button>
              {showNotes && <div className="absolute top-full left-0 mt-1 w-48 rounded-xl p-2 z-30 text-body text-muted" style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.10)", boxShadow: "0 4px 16px rgba(0,0,0,calc(0.6*var(--shadow-k)))" }}>{project.notes}</div>}
            </div>
          )}
          <div className="flex items-center justify-between pt-2.5" style={{ borderTop: "1px solid rgba(var(--ink),0.06)" }}>
            <div className="flex items-center gap-1">
              <div className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-extrabold text-on-solid flex-shrink-0" style={{ background: solidFill(project.assignee.color), boxShadow: `0 0 8px color-mix(in srgb, ${project.assignee.color} 37.6%, transparent)` }}>{project.assignee.initials}</div>
              <span className="text-muted text-[14px] md:text-[15px] font-bold truncate max-w-[60px]">{project.assignee.name}</span>
              {allCollaborators.length > 0 && (
                <div className="flex items-center -space-x-1.5 ml-0.5">
                  {allCollaborators.slice(0, 3).map((c, i) => (
                    <div key={i} className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-extrabold text-on-solid ring-1 ring-black/30" style={{ background: solidFill(c.color) }} title={c.name}>{c.initials}</div>
                  ))}
                  {allCollaborators.length > 3 && <span className="text-muted text-meta ml-1">+{allCollaborators.length - 3}</span>}
                </div>
              )}
            </div>
            <span className={clsx("flex items-center gap-1 text-[14px] md:text-[15px] font-bold", isOverdue ? "text-rose-400" : isDueSoon ? "text-amber-400" : "text-muted")}><Calendar className="w-3 h-3" />{fmtDay(project.dueDate)}</span>
          </div>
          </>}
          {project.stage === "win" && !isProjectPipeline && onMoveToProjects && (
            <button onClick={(e) => { e.stopPropagation(); onMoveToProjects(project.id); }} className="mt-2 w-full h-7 rounded-lg text-meta font-extrabold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-violet)" }}>Move to Projects</button>
          )}
        </div>
      </motion.div>
    </>
  );
}

// What a Client SLA card shows: SLA dates, visits per year, the next maintenance visit due and the
// open maintenance visits. No money.
function SlaDetails({ sla }: { sla?: Project["sla"] }) {
  if (!sla) return null;
  const overdue = sla.nextVisit ? daysUntil(sla.nextVisit) < 0 : false;
  return (
    <div className="space-y-1.5 pt-2.5 text-[14px] md:text-[15px] font-semibold text-muted" style={{ borderTop: "1px solid rgba(var(--ink),0.06)" }}>
      <p className="flex items-center gap-1.5"><Calendar className="w-3 h-3 flex-shrink-0" />{sla.start ? fmtDay(sla.start, { year: true }) : "No start date"} – {sla.end ? fmtDay(sla.end, { year: true }) : "no end date"}</p>
      <p className="flex items-center gap-1.5"><Repeat className="w-3 h-3 flex-shrink-0" />{sla.visitsPerYear} visit{sla.visitsPerYear === 1 ? "" : "s"} a year</p>
      <p className={clsx("flex items-center gap-1.5", overdue && "text-rose-400")}><CalendarClock className="w-3 h-3 flex-shrink-0" />{sla.nextVisit ? `Next visit ${fmtDay(sla.nextVisit, { year: true })}${overdue ? " (overdue)" : ""}` : "No visit due"}</p>
      <p className="flex items-center gap-1.5"><Wrench className="w-3 h-3 flex-shrink-0" />{sla.openVisits} open maintenance task{sla.openVisits === 1 ? "" : "s"}</p>
    </div>
  );
}
