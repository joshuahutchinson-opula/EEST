import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { Activity, AlertTriangle, BarChart3, CheckCircle2, DollarSign, Layers, Plus, Search, Star, TrendingUp, Wrench } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { G, PROJECT_COLUMNS } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useCurrency, useRole, useWorkbookEnabled } from "../../lib/contexts";
import { NEW_PROJECT_PREFILL_KEY, PIPELINE_FILTER_KEY } from "../../lib/utils";
import { daysUntil } from "../dashboard/shared";
import { DealModal } from "./DealModal";
import { ForecastTab } from "./ForecastTab";
import { KanbanColumn } from "./KanbanColumn";
import { NewProjectModal } from "./NewProjectModal";
import { COLUMNS } from "./shared";
import type { NewProjectPrefill, Page, PipelineType, Project, ProjectStage, Stage, TutorialStep } from "../../types";
import { themed } from "../../lib/contrast";

export const dashboardSteps = (workbook: boolean): TutorialStep[] => [
  { target: "db-stats", title: "Pipeline Stats", description: "Track pipeline value, win rate, deals in negotiation, and average deal size at a glance — these switch to project-health stats (active projects, in installation, overdue, and support and SLA tasks closed in the last 30 days) when you're viewing the Project pipeline." },
  { target: "db-pipeline-toggle", title: "Sales vs. Project Pipeline", description: "Toggle between the Sales pipeline (Lead through Won) and the Project pipeline (Support Tasks, Client SLA, then Planning through Complete) — two different boards sharing this one screen. Support Tasks holds each client's service requests; Client SLA has one card per client on a running maintenance SLA, with its maintenance visits." },
  { target: "db-kanban-column", title: "Kanban Columns", description: "Each column is a stage. Drag any card from one column to another to move it through the pipeline — the move saves automatically and logs to the project's audit trail. Client SLA cards can't be dragged: a card appears when a client's SLA starts and moves to Complete once the SLA has ended and its visits are done." },
  { target: "db-kanban-card", title: "Card Details", description: "Every card shows the client, value (Sales only), risk, assignee and due date. Click a card to open its Project Detail; the quick-actions menu has a quick view for editing the deal, delete, and (once a sales deal is Won) moving it into the Project pipeline." },
  { target: "db-search", title: "Search the Board", description: "Type a name, client or location to narrow the board to matching cards. Links from the dashboard open the board showing just those deals or projects; click the chip's × to see everything again." },
  { target: "db-new-project", title: "New Project", description: "Add a new lead or project directly from here." },
  { target: "nav-clients", title: "More Sections", description: `Head to Clients, ${workbook ? "Workbook, " : ""}Procurement, Inventory, Installation, or Device Library from the nav bar to dig into a specific project.` },
];

export function Dashboard({ navigate }: { navigate: (p: Page) => void }) {
  const { fmt } = useCurrency();
  const role = useRole();
  const tech = isTechRole(role);
  const workbookEnabled = useWorkbookEnabled();
  useAutoTutorial("pipeline", dashboardSteps(workbookEnabled && !tech));
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [selectedDeal, setSelectedDeal] = useState<Project | null>(null);
  // The Clients page's New deal / New project buttons leave a prefill: open New Project with it.
  const [prefill, setPrefill] = useState<NewProjectPrefill | null>(() => {
    try { return JSON.parse(localStorage.getItem(NEW_PROJECT_PREFILL_KEY) || "null"); } catch { return null; }
  });
  useEffect(() => { localStorage.removeItem(NEW_PROJECT_PREFILL_KEY); }, []);
  const [showNewProject, setShowNewProject] = useState(() => !!prefill);
  const [progressAnim, setProgressAnim] = useState<{ id: string; stage: string } | null>(null);
  // The dashboard's Proposal & Negotiation cards (F33) leave a one-shot filter: a Sales stage, and
  // optionally the deals to show. The Board then shows only those cards (EEST-012).
  const [handoff] = useState<{ stage: string; ids?: string[]; label?: string; pipelineType?: PipelineType } | null>(() => { try { return JSON.parse(localStorage.getItem(PIPELINE_FILTER_KEY) || "null"); } catch { return null; } });
  useEffect(() => { localStorage.removeItem(PIPELINE_FILTER_KEY); }, []);
  const [pipelineType, setPipelineType] = useState<PipelineType>(() => prefill?.pipelineType || (handoff ? (handoff.pipelineType ?? "sales") : (localStorage.getItem("pipeline_type") as PipelineType)) || "sales");
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState<string>(() => handoff?.stage ?? "all");
  const [idFilter, setIdFilter] = useState<{ ids: Set<string>; label: string } | null>(() => (handoff?.ids ? { ids: new Set(handoff.ids), label: handoff.label ?? `${handoff.ids.length} deals` } : null));
  const lastType = useRef(pipelineType);
  const boardScrollRef = useRef<HTMLDivElement>(null);
  const scrollTrackRef = useRef<HTMLDivElement>(null);
  const scrollDragRef = useRef<{ startX: number; startScrollLeft: number } | null>(null);
  const [scrollThumb, setScrollThumb] = useState({ widthPct: 100, leftPct: 0 });
  const [scrollThumbActive, setScrollThumbActive] = useState(false);

  useEffect(() => {
    localStorage.setItem("pipeline_type", pipelineType);
    // Switching pipelines clears the filters (and only switching: not the first render).
    if (lastType.current === pipelineType) return;
    lastType.current = pipelineType;
    setStageFilter("all"); setIdFilter(null);
  }, [pipelineType]);
  // Sales and Projects show the Board only (EEST-012); the old Grid/List choice is forgotten.
  useEffect(() => { localStorage.removeItem("pipeline_view"); }, []);
  useEffect(() => { if (tech) setPipelineType("project"); }, [tech]);
  // F30: the Forecast sub-tab (admins only; the server refuses everyone else too).
  const [forecastOpen, setForecastOpen] = useState(() => localStorage.getItem("pipeline_forecast") === "1");
  const showForecast = forecastOpen && role === "admin";
  useEffect(() => { localStorage.setItem("pipeline_forecast", forecastOpen ? "1" : "0"); }, [forecastOpen]);

  const fetchProjects = useCallback(async () => { setLoading(true); try { const data = await API.projects.list(); setProjects(data); } catch { setProjects([]); } finally { setLoading(false); } }, []);
  useEffect(() => { fetchProjects(); }, [fetchProjects]);

  const salesProjects = projects.filter(p => !p.pipelineType || p.pipelineType === "sales");
  const projectProjects = projects.filter(p => p.pipelineType === "project");
  const pipelineProjects = pipelineType === "sales" ? salesProjects : projectProjects;
  const searchTerm = search.trim().toLowerCase();
  const idFiltered = idFilter ? pipelineProjects.filter((p) => idFilter.ids.has(p.id)) : pipelineProjects;
  const currentProjects = searchTerm ? idFiltered.filter((p) => p.name.toLowerCase().includes(searchTerm) || p.client.toLowerCase().includes(searchTerm) || (p.location || "").toLowerCase().includes(searchTerm)) : idFiltered;
  // A dashboard drill-down to one stage shows only that stage's cards on the Board.
  const boardProjects = stageFilter === "all" ? currentProjects : currentProjects.filter((p) => (pipelineType === "sales" ? p.stage : p.projectStage) === stageFilter);
  const openProject = (projectId: string) => { localStorage.setItem("active_project_id", projectId); navigate("project-detail"); };
  // Money is shown on the Sales pipeline only; the Project pipeline shows no values.

  const activeSales = salesProjects.filter((p) => !["win", "lose"].includes(p.stage));
  // Deals without a value add nothing (F32).
  const pipeline = activeSales.reduce((s, p) => s + (p.value ?? 0), 0);
  const won = salesProjects.filter((p) => p.stage === "win");
  const closed = salesProjects.filter((p) => ["win", "lose"].includes(p.stage));
  const winRate = closed.length ? Math.round((won.length / closed.length) * 100) : 0;
  const negotiation = salesProjects.filter((p) => p.stage === "negotiation");
  const negoValue = negotiation.reduce((s, p) => s + (p.value ?? 0), 0);
  const valued = activeSales.filter((p) => p.value != null);
  const avgDeal = valued.length ? Math.round(pipeline / valued.length) : null;

  const activeProjects = projectProjects.filter(p => p.projectStage !== "complete" && p.projectStage !== "sla").length;
  const inInstallation = projectProjects.filter(p => p.projectStage === "installation").length;
  const overdueProjects = projectProjects.filter(p => p.dueDate && daysUntil(p.dueDate) < 0 && p.projectStage !== "complete" && p.projectStage !== "sla").length;
  // Tasks on Support and Client SLA items completed in the last 30 days (computed on the server).
  const [supportTasksClosed, setSupportTasksClosed] = useState(0);
  useEffect(() => { API.dashboard.ops().then((d) => setSupportTasksClosed(d.supportTasksClosed30d)).catch(() => {}); }, []);

  const logAudit = async (projectId: string, event: string, details: string, change?: { field: string; oldValue: string; newValue: string }) => { try { await API.audit.log(projectId, event, details, change); } catch {} };

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, id: string) => { setDragging(id); e.dataTransfer.effectAllowed = "move"; };
  const handleDragEnd = () => { setDragging(null); setDragOverCol(null); };
  const handleDrop = async (colId: string) => {
    // The Client SLA column can't be dragged into or out of: its cards follow the client's SLA.
    const draggedFrom = projects.find((p) => p.id === dragging)?.projectStage;
    if (dragging && pipelineType === "project" && draggedFrom !== colId && (colId === "sla" || draggedFrom === "sla")) {
      toast.error("Client SLA cards move with the client's SLA");
    } else if (dragging) {
      const project = projects.find((p) => p.id === dragging);
      if (project) {
        const oldStage = pipelineType === "sales" ? project.stage : project.projectStage;
        if (oldStage !== colId && colId !== "lose") { setProgressAnim({ id: dragging, stage: colId }); setTimeout(() => setProgressAnim(null), 1500); }
        if (pipelineType === "sales") {
          const newStage = colId as Stage;
          const stageHistory = [...(project.stageHistory || []), { stage: newStage, date: new Date().toISOString().slice(0, 10) }];
          setProjects((prev) => prev.map((p) => p.id === dragging ? { ...p, stage: newStage, stageHistory } : p));
          try {
            await API.projects.update(dragging, { stage: newStage, stageHistory });
            await logAudit(dragging, "Stage Change", `Moved from ${oldStage} to ${newStage}`, { field: "stage", oldValue: String(oldStage), newValue: newStage });
          } catch { toast.error("Failed to move the project"); fetchProjects(); }
        } else {
          const newStage = colId as ProjectStage;
          const stageHistory = [...(project.stageHistory || []), { stage: newStage, date: new Date().toISOString().slice(0, 10) }];
          setProjects((prev) => prev.map((p) => p.id === dragging ? { ...p, projectStage: newStage, stageHistory } : p));
          try { await API.projects.update(dragging, { projectStage: newStage, stageHistory }); await logAudit(dragging, "Project Stage Change", `Moved from ${oldStage} to ${newStage}`, { field: "projectStage", oldValue: String(oldStage), newValue: newStage }); } catch { toast.error("Failed to move the project"); fetchProjects(); }
        }
      }
    }
    setDragging(null); setDragOverCol(null);
  };

  const handleMoveToProjects = async (projectId: string) => {
    const project = projects.find(p => p.id === projectId);
    if (!project) return;
    const stageHistory = [...(project.stageHistory || []), { stage: "planning" as ProjectStage, date: new Date().toISOString().slice(0, 10) }];
    const updated: Project = { ...project, pipelineType: "project", projectStage: "planning", leadSource: undefined, stageHistory, updatedAt: new Date().toISOString() };
    setProjects(prev => prev.map(p => p.id === projectId ? updated : p));
    try {
      await API.projects.update(projectId, { pipelineType: "project", projectStage: "planning", leadSource: undefined, stageHistory });
      await API.audit.log(projectId, "Moved to Projects", "Moved from Sales Win to Projects Planning", { field: "pipelineType", oldValue: "sales", newValue: "project" });
      toast.success("Moved to Projects Pipeline");
    } catch { toast.error("Failed to move to Projects"); fetchProjects(); }
  };

  const handleDelete = async (id: string) => { setProjects((prev) => prev.filter((p) => p.id !== id)); try { await API.projects.delete(id); toast.success("Project deleted"); } catch { toast.error("Failed to delete project"); fetchProjects(); } };
  const handleUpdate = async (updated: Project, changes: Partial<Project>) => { setProjects((prev) => prev.map((p) => p.id === updated.id ? updated : p)); setSelectedDeal(updated); if (Object.keys(changes).length === 0) return; try { await API.projects.update(updated.id, changes); toast.success("Updated"); } catch { toast.error("Failed to save project"); fetchProjects(); } };

  const selectedColumn = selectedDeal ? [...COLUMNS, ...PROJECT_COLUMNS].find((c) => (pipelineType === "sales" ? c.id === selectedDeal.stage : c.id === selectedDeal.projectStage))! : null;
  const STAT_COLORS = ["#3b82f6", "#10b981", "#f97316", "#8b5cf6"];

  // Custom draggable scrollbar synced to the board's real horizontal scroll
  const updateScrollThumb = useCallback(() => {
    const el = boardScrollRef.current;
    if (!el) return;
    const { scrollWidth, clientWidth, scrollLeft } = el;
    if (scrollWidth <= clientWidth) { setScrollThumb({ widthPct: 100, leftPct: 0 }); return; }
    const widthPct = Math.max((clientWidth / scrollWidth) * 100, 10);
    const maxLeftPct = 100 - widthPct;
    const leftPct = (scrollLeft / (scrollWidth - clientWidth)) * maxLeftPct;
    setScrollThumb({ widthPct, leftPct });
  }, []);
  useEffect(() => { updateScrollThumb(); }, [boardProjects.length, pipelineType, updateScrollThumb]);
  useEffect(() => {
    window.addEventListener("resize", updateScrollThumb);
    return () => window.removeEventListener("resize", updateScrollThumb);
  }, [updateScrollThumb]);
  const scrollToPct = (leftPct: number) => {
    const el = boardScrollRef.current;
    if (!el) return;
    const maxLeftPct = 100 - scrollThumb.widthPct;
    const clamped = Math.min(Math.max(leftPct, 0), maxLeftPct);
    el.scrollLeft = maxLeftPct > 0 ? (clamped / maxLeftPct) * (el.scrollWidth - el.clientWidth) : 0;
  };
  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const el = boardScrollRef.current;
    if (!el) return;
    scrollDragRef.current = { startX: e.clientX, startScrollLeft: el.scrollLeft };
    setScrollThumbActive(true);
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };
  const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = scrollDragRef.current;
    const el = boardScrollRef.current;
    const track = scrollTrackRef.current;
    if (!drag || !el || !track) return;
    const trackWidth = track.clientWidth;
    const scrollableWidth = el.scrollWidth - el.clientWidth;
    const thumbWidthPx = (scrollThumb.widthPct / 100) * trackWidth;
    const draggableTrackPx = trackWidth - thumbWidthPx;
    if (draggableTrackPx <= 0) return;
    const deltaX = e.clientX - drag.startX;
    el.scrollLeft = drag.startScrollLeft + deltaX * (scrollableWidth / draggableTrackPx);
  };
  const handleThumbPointerUp = () => { scrollDragRef.current = null; setScrollThumbActive(false); };
  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = scrollTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const clickPct = ((e.clientX - rect.left) / rect.width) * 100;
    scrollToPct(clickPct - scrollThumb.widthPct / 2);
  };

  if (loading) return (
    <div className="px-3 md:px-5 py-4 md:py-6 space-y-4">
      <Skeleton className="h-10 w-48" />
      <div className="flex gap-2 mb-4"><Skeleton className="h-8 w-32 rounded-full" /><Skeleton className="h-8 w-32 rounded-full" /></div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">{[1,2,3,4].map(i => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
      <div className="flex gap-2 md:gap-3 overflow-hidden">{[1,2,3,4,5,6,7].map(i => <Skeleton key={i} className="w-[272px] h-[400px] rounded-2xl flex-shrink-0" />)}</div>
    </div>
  );

  const columns = pipelineType === "sales" ? COLUMNS : PROJECT_COLUMNS;

  return (
    <div>
      {selectedDeal && selectedColumn && <DealModal project={selectedDeal} column={selectedColumn} onClose={() => setSelectedDeal(null)} navigate={navigate} onUpdate={handleUpdate} onDelete={handleDelete} pipelineType={pipelineType} />}
      {showNewProject && <NewProjectModal prefill={prefill} onClose={() => { setShowNewProject(false); setPrefill(null); }} onAdd={async (p) => { setProjects((prev) => [p, ...prev]); try { await API.projects.create(p); } catch { toast.error("Failed to create project"); fetchProjects(); } }} pipelineType={pipelineType} />}
      {progressAnim && (
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[250] px-5 py-3 rounded-2xl flex items-center gap-3" style={{ background: "rgba(16,185,129,0.95)", backdropFilter: "blur(20px)", boxShadow: "0 8px 32px rgba(16,185,129,0.4)" }}>
          <CheckCircle2 className="w-5 h-5 text-ink" />
          <span className="text-ink text-[15px] font-extrabold">Project advanced to {columns.find((c) => c.id === progressAnim.stage)?.label}</span>
        </motion.div>
      )}
      <div className="px-3 md:px-5 pt-4 md:pt-6 pb-4 md:pb-5 flex-shrink-0" style={{ borderBottom: "1px solid rgba(var(--ink),0.06)" }}>
        <div className="flex items-center justify-between mb-4 md:mb-5">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">{showForecast ? "Sales Forecast" : pipelineType === "sales" ? "Sales Pipeline" : "Project Pipeline"}</h1>
              {!tech && (
                <div data-tour="db-pipeline-toggle" className="flex items-center h-7 rounded-xl overflow-hidden" style={{ background: "rgba(var(--ink),0.05)", border: "1px solid rgba(var(--ink),0.10)" }}>
                  <button onClick={() => { setPipelineType("sales"); setForecastOpen(false); }} className={clsx("h-full px-3 text-meta font-extrabold cursor-pointer", !showForecast && pipelineType === "sales" ? "text-on-solid" : "text-muted")} style={!showForecast && pipelineType === "sales" ? { background: "var(--color-solid-blue)" } : undefined}>Sales</button>
                  {role === "admin" && <button onClick={() => setForecastOpen(true)} className={clsx("h-full px-3 text-meta font-extrabold cursor-pointer", showForecast ? "text-on-solid" : "text-muted")} style={showForecast ? { background: "#0069B8" } : undefined}>Forecast</button>}
                  <button onClick={() => { setPipelineType("project"); setForecastOpen(false); }} className={clsx("h-full px-3 text-meta font-extrabold cursor-pointer", !showForecast && pipelineType === "project" ? "text-on-solid" : "text-muted")} style={!showForecast && pipelineType === "project" ? { background: "var(--color-solid-violet)" } : undefined}>Projects</button>
                </div>
              )}
            </div>
            <p className="text-muted text-body md:text-[15px] mt-0.5">{showForecast ? "The Lead Data sheet, kept in step with the Sales pipeline" : `${pipelineProjects.length} projects`}</p>
          </div>
          {!showForecast && <div className="flex items-center gap-2">
          <button data-tour="db-new-project" onClick={() => setShowNewProject(true)} className="flex items-center gap-1.5 h-8 px-3 md:px-4 rounded-xl text-on-solid text-body md:text-[14px] font-extrabold cursor-pointer min-h-[44px]" style={{ background: "var(--color-solid-blue)", boxShadow: "0 4px 16px rgba(59,130,246,0.35)" }}><Plus className="w-3.5 h-3.5" /> {pipelineType === "sales" ? "New Deal" : "New Project"}</button>
          </div>}
        </div>
        {showForecast ? null : pipelineType === "sales" ? (
          <div data-tour="db-stats" className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
            {[{ label: "Active Pipeline", value: pipeline, icon: TrendingUp },{ label: "Win Rate", value: winRate, icon: Star, isPct: true },{ label: "In Negotiation", value: negoValue, icon: BarChart3 },{ label: "Avg Deal Size", value: avgDeal, icon: DollarSign }].map((stat, i) => (
              <div key={stat.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
                <div className="flex items-center justify-between mb-2"><span className="text-muted text-label md:text-[14px] font-black uppercase tracking-[0.08em]">{stat.label}</span><div className="w-7 h-7 md:w-8 md:h-8 rounded-xl flex items-center justify-center" style={{ background: `color-mix(in srgb, ${STAT_COLORS[i]} 9.4%, transparent)` }}><stat.icon className="w-3 h-3 md:w-3.5 md:h-3.5" style={{ color: themed(STAT_COLORS[i]) }} /></div></div>
                <p className="text-ink text-[1.6rem] md:text-[2.2rem] font-black tracking-tight leading-none">{stat.isPct ? `${stat.value}%` : fmt(stat.value as number | null, true)}</p>
              </div>
            ))}
          </div>
        ) : (
          <div data-tour="db-stats" className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
            {[{ label: "Active Projects", value: activeProjects, icon: Activity },{ label: "In Installation", value: inInstallation, icon: Wrench },{ label: "Overdue", value: overdueProjects, icon: AlertTriangle },{ label: "Support & SLA tasks closed (30 days)", value: supportTasksClosed, icon: CheckCircle2 }].map((stat, i) => (
              <div key={stat.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
                <div className="flex items-center justify-between mb-2"><span className="text-muted text-label md:text-[14px] font-black uppercase tracking-[0.08em]">{stat.label}</span><div className="w-7 h-7 md:w-8 md:h-8 rounded-xl flex items-center justify-center" style={{ background: `color-mix(in srgb, ${STAT_COLORS[i]} 9.4%, transparent)` }}><stat.icon className="w-3 h-3 md:w-3.5 md:h-3.5" style={{ color: themed(STAT_COLORS[i]) }} /></div></div>
                <p className="text-ink text-[1.6rem] md:text-[2.2rem] font-black tracking-tight leading-none">{stat.value}</p>
              </div>
            ))}
          </div>
        )}
      </div>
      {showForecast ? <ForecastTab /> : <>
      <div className="px-3 md:px-5 pt-4 flex items-center gap-2 flex-wrap">
        <div data-tour="db-search" className="relative"><Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, client, location…" className="h-8 rounded-xl pl-7 pr-3 text-body text-fg focus:outline-none w-48 md:w-60" style={G.input} /></div>
        {stageFilter !== "all" && <button onClick={() => setStageFilter("all")} className="h-7 px-3 rounded-full text-meta font-bold text-amber-300 cursor-pointer" style={{ background: "rgba(245,158,11,0.14)" }} title="Show every stage">{(pipelineType === "sales" ? COLUMNS : PROJECT_COLUMNS).find((c) => c.id === stageFilter)?.label ?? stageFilter} ×</button>}
        {idFilter && <button onClick={() => setIdFilter(null)} className="h-7 px-3 rounded-full text-meta font-bold text-amber-300 cursor-pointer" style={{ background: "rgba(245,158,11,0.14)" }} title="Show every deal">{idFilter.label} ×</button>}
        {(searchTerm || idFilter || stageFilter !== "all") && <span className="text-muted text-body">{boardProjects.length} match</span>}
      </div>
      {pipelineProjects.length === 0 ? (
        <EmptyState icon={Layers} title="No projects yet" description={`Create your first ${pipelineType === "sales" ? "sales" : "project"} pipeline item.`} action={{ label: pipelineType === "sales" ? "New Deal" : "New Project", onClick: () => setShowNewProject(true) }} />
      ) : (
        <div className="px-3 md:px-5 py-4 md:py-5">
          {scrollThumb.widthPct < 100 && (
            <div ref={scrollTrackRef} onPointerDown={handleTrackPointerDown} className="relative h-2.5 mb-3 rounded-full" style={{ background: "rgba(var(--ink),0.04)", backdropFilter: "blur(12px)", border: "1px solid rgba(var(--ink),0.08)" }}>
              <div
                onPointerDown={handleThumbPointerDown}
                onPointerMove={handleThumbPointerMove}
                onPointerUp={handleThumbPointerUp}
                onPointerCancel={handleThumbPointerUp}
                className={clsx("absolute top-0 bottom-0 rounded-full transition-colors", scrollThumbActive ? "cursor-grabbing" : "cursor-grab")}
                style={{
                  width: `${scrollThumb.widthPct}%`,
                  left: `${scrollThumb.leftPct}%`,
                  background: scrollThumbActive ? "rgba(var(--ink),0.35)" : "rgba(var(--ink),0.22)",
                  backdropFilter: "blur(12px) saturate(180%)",
                  border: "1px solid rgba(var(--ink),0.30)",
                  boxShadow: scrollThumbActive ? "0 4px 16px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.35)" : "inset 0 1px 0 rgba(255,255,255,0.25)",
                }}
              />
            </div>
          )}
          <div ref={boardScrollRef} onScroll={updateScrollThumb} className="overflow-x-auto" style={{ scrollbarWidth: "none", scrollBehavior: scrollThumbActive ? "auto" : "smooth" }}>
            <div className="flex gap-2 md:gap-3 min-w-max pb-3">
              {columns.map((col) => {
                const colProjects = boardProjects.filter((p) => pipelineType === "sales" ? p.stage === col.id : p.projectStage === col.id);
                const totalValue = pipelineType === "sales" && colProjects.some((p) => p.value != null) ? colProjects.reduce((s, p) => s + (p.value ?? 0), 0) : null;
                return <KanbanColumn key={col.id} column={col} projects={colProjects} totalValue={totalValue} dragging={dragging} isOver={dragOverCol === col.id} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragOver={(e) => { if (pipelineType === "project" && (col.id === "sla" || projects.find((p) => p.id === dragging)?.projectStage === "sla")) return; e.preventDefault(); setDragOverCol(col.id); }} onDragLeave={() => setDragOverCol(null)} onDrop={() => handleDrop(col.id)} onCardClick={(p) => openProject(p.id)} onQuickView={(p) => setSelectedDeal(p)} onDelete={handleDelete} onMoveToProjects={handleMoveToProjects} />;
              })}
            </div>
          </div>
        </div>
      )}
      </>}
    </div>
  );
}
