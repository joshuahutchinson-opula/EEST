import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { Activity, AlertTriangle, Building2, Calendar, Camera, CheckCircle2, CheckSquare, ChevronRight, Clock, CloudUpload, Copy, DollarSign, FileDown, Fingerprint, FolderOpen, History, MapPin, Package, Plus, FileText, ExternalLink } from "lucide-react";
import { clsx } from "clsx";
import { API, downloadBlob } from "../../api";
import { DocumentList } from "../../components/DocumentList";
import { HandoverPackCard } from "../../components/HandoverPackCard";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { DemoChip } from "../../components/DemoChip";
import { ClientLogo } from "../../components/ClientLogo";
import { TaskPlanner } from "../../components/tasks/TaskPlanner";
import { G, leadSourceStyle, SUPPORT_TYPE_LABELS, TEAM } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useCurrency, useRole } from "../../lib/contexts";
import { computeSynthesisTotal, contractValue, fmtDateFull, fmtDay, getDeduplicatedTeam, projectStageBadge, stageBadge, latestQuoteFor } from "../../lib/utils";
import { ExportsTab } from "./ExportsTab";
import { CamsSendModal } from "../install/CamsSendModal";
import { INSTALL_EXPAND_PROJECT_KEY } from "../install/InstallTracker";
import { ProjectAssetsTab } from "./ProjectAssetsTab";
import { OrderFormModal } from "../../components/Procurement";
import { ChangeOrderExtras } from "./ChangeOrderExtras";
import { ProjectTeamCard } from "./ProjectTeamCard";
import { SubcontractorTab } from "./SubcontractorTab";
import { ConstraintsPanel } from "../../components/Constraints";
import type { AuditLogEntry, ChangeOrder, InstallZone, Page, Project, ProjectAsset, Quote, SynthesisOverride, TutorialStep } from "../../types";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { ItemGone, NoAccess } from "../../components/NoAccess";
import { copyLink, groupOfTab, PROJECT_TAB_GROUPS, projectPath, queryParam, setUrl, tabFromSegment } from "../../lib/router";
import { Link2 } from "lucide-react";
import { solidFill, themed } from "../../lib/contrast";

export const PD_OVERVIEW_STEPS: TutorialStep[] = [
  { target: "pd-stats", title: "Key Stats", description: "Value, live camera and device counts (pulled straight from the Equipment list), due date, and install progress." },
  { target: "pd-tabs", title: "Everything About This Project", description: "Five tabs: Overview; Work (Tasks; commissioning is done on the Installation page, device by device); Equipment (one list: what's needed, in stock, on order and installed); Documents (Files, Change orders, Exports); and People & history (Subcontractors, Audit log). Tasks works like Microsoft Planner: buckets on a Board (drag tasks between them and within them, + Add task at the top of each, or group by progress, due date, person or priority), a Grid and a Schedule calendar (drag to reschedule), each with filters. Open a task for several assignees, start and due dates, repeat, notes, a checklist, attachments, comments with @mentions and its activity; tick several to move, assign, date, complete or delete them at once. On Subcontractors, open a company's paperclip to ask a portal contractor for paperwork: it shows under Needs you in their portal until they upload it. Counts show open tasks, change orders waiting on the client and late orders. Each change order card holds its documents (drop in the revised quote, drawings or photos; admins choose which the client sees in CAMS and mark files with prices as admins only), a Show cost to client switch (off by default: the client sees no amount), and once approved a Create order button that links the order back to the change order. Send a change order to the client from its card: while any is undecided the header shows Waiting on client, and the client is reminded by email after 3 and 7 days (admins can turn reminders off in Change orders). A maintenance visit booked from CAMS Service Due shows its devices under the task: tick each one as it's serviced and CAMS resets its next service date. A CAMS service request task shows the request's messages with the client (reply in CAMS), and Waiting on client or On hold while CAMS has it that way. The client confirms maintenance visits (or suggests another date) in CAMS, and the answer shows under the visit. Set Installation starts when editing the project: 7 days before, the client is asked in CAMS to confirm site access, and the project lead is emailed their answer." },
  { target: "pd-scope", title: "Project Scope", description: "A written summary of what this project covers." },
  { target: "pd-team", title: "Team", description: "Everyone assigned to this project and their role." },
  { target: "pd-timeline", title: "Stage Timeline", description: "The full history of stage changes this project has gone through, with dates." },
  { target: "pd-quick-actions", title: "Quick Actions", description: "Jump straight to the Equipment list or the Installation page for this project, or copy a link to the tab you're on to share it. Clients follow progress on the E-Tech portal." },
];

export function ProjectDetail({ navigate }: { navigate: (p: Page) => void }) {
  const { fmt } = useCurrency();
  const tech = isTechRole(useRole());
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  // The address named a project this person can't see (or that was removed): EEST-004.
  const [unavailable, setUnavailable] = useState(false);
  const [activeTab, setActiveTab] = useState(() => tabFromSegment(localStorage.getItem("pd_tab")));
  // Count badges on the tabs (EEST-005): open tasks, change orders waiting on the client, late orders.
  const [openTasks, setOpenTasks] = useState(0);
  const [lateOrders, setLateOrders] = useState(0);
  useAutoTutorial("project-detail", PD_OVERVIEW_STEPS, activeTab === "overview");
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [changeOrders, setChangeOrders] = useState<ChangeOrder[]>([]);
  // Client reminders for change orders waiting on the client (EEST-007), admins only.
  const [remindersOff, setRemindersOff] = useState<boolean | null>(null);
  const [showNewCO, setShowNewCO] = useState(false);
  // A change-order link (?co=<id>, EEST-008) highlights that change order once they load.
  const [linkedCO] = useState(() => queryParam("co"));
  const [coLoaded, setCoLoaded] = useState(false);
  // Create order from an approved change order (EEST-020); ?action=order on its link opens it.
  const [orderForCO, setOrderForCO] = useState<ChangeOrder | null>(null);
  const [goneCO, setGoneCO] = useState(false);
  const [newCOTitle, setNewCOTitle] = useState("");
  const [newCODesc, setNewCODesc] = useState("");
  const [newCOCost, setNewCOCost] = useState("");
  const [projectAssets, setProjectAssets] = useState<ProjectAsset[]>([]);
  const [installZones, setInstallZones] = useState<InstallZone[]>([]);
  const [projectQuote, setProjectQuote] = useState<Quote | null>(null);
  const [synthOverrides, setSynthOverrides] = useState<SynthesisOverride[]>([]);
  // Send to CAMS is offered only when the server has CAMS credentials.
  const [camsConfigured, setCamsConfigured] = useState(false);
  const [showCamsSend, setShowCamsSend] = useState(false);
  useEffect(() => { API.cams.status().then((s) => setCamsConfigured(s.configured)).catch(() => {}); }, []);
  // "Open in SharePoint" (F28): shown when files go to SharePoint.
  const [sharePoint, setSharePoint] = useState(false);
  useEffect(() => { API.projects.sharePointStatus().then((s) => setSharePoint(s.configured)).catch(() => {}); }, []);
  const openSharePoint = async (projectId: string) => {
    const tab = window.open("", "_blank");
    try { const { url } = await API.projects.sharePointFolder(projectId); if (url && tab) tab.location.href = url; else tab?.close(); }
    catch { tab?.close(); toast.error("Couldn't open the SharePoint folder"); }
  };

  useEffect(() => { localStorage.setItem("pd_tab", activeTab); const g = groupOfTab(activeTab); if (g.id !== "overview") localStorage.setItem(`pd_sub:${g.id}`, activeTab); }, [activeTab]);
  // Each tab has its own address (/projects/<id>/<tab>); a tab change is a Back step.
  useEffect(() => { if (project) setUrl(projectPath(project.id, activeTab), "push", { keepQuery: true }); }, [activeTab, project]);
  useEffect(() => {
    if (!linkedCO || !coLoaded) return;
    const hit = changeOrders.find((co) => co.id === linkedCO);
    if (hit) { setTimeout(() => document.getElementById(`co-${linkedCO}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 80); if (!tech && hit.status === "approved" && queryParam("action") === "order") setOrderForCO(hit); }
    else setGoneCO(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coLoaded]);

  const fetchProject = useCallback(async () => {
    setLoading(true);
    try {
      const data = await API.projects.list();
      const activeProjectId = localStorage.getItem("active_project_id");
      const proj = activeProjectId ? data.find(p => p.id === activeProjectId) : data[0];
      setUnavailable(!!activeProjectId && !proj);
      setProject(proj || null);
    } catch { setProject(null); } finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchProject(); }, [fetchProject]);
  useEffect(() => { window.addEventListener(SELECTION_CHANGED, fetchProject); return () => window.removeEventListener(SELECTION_CHANGED, fetchProject); }, [fetchProject]);

  useEffect(() => {
    if (project) {
      API.audit.list(project.id).then(setAuditLog).catch(() => setAuditLog([]));
      API.changeOrders.list(project.id).then((cos) => { setChangeOrders(cos); setCoLoaded(true); }).catch(() => setChangeOrders([]));
      if (!tech) API.changeOrders.clientReminders(project.id).then((r) => setRemindersOff(r.off)).catch(() => setRemindersOff(null));
      API.tasks.list(project.id).then((ts) => setOpenTasks(ts.filter((t) => t.status !== "complete").length)).catch(() => setOpenTasks(0));
      API.procurement.forProject(project.id).then((os) => setLateOrders(os.filter((o) => o.late).length)).catch(() => setLateOrders(0));
      API.projectAssets.list(project.id).then(setProjectAssets).catch(() => setProjectAssets([]));
      API.install.zones().then(zones => setInstallZones(zones.filter(z => z.projectId === project.id))).catch(() => setInstallZones([]));
      // Quotes are sales information: admins only (the server refuses Tech).
      if (project.pipelineType === "project" && !tech) {
        API.quotes.list().then(qs => setProjectQuote(latestQuoteFor(qs, project.id) || null)).catch(() => setProjectQuote(null));
        if (!tech) API.quotes.overrides(project.id).then(setSynthOverrides).catch(() => setSynthOverrides([]));
      }
    }
  }, [project]);

  const sendCOToClient = async (co: ChangeOrder) => {
    if (!project) return;
    try { const updated = await API.changeOrders.update(project.id, co.id, { status: "submitted" }); setChangeOrders((prev) => prev.map((c) => (c.id === co.id ? updated : c))); toast.success("Sent to the client for approval"); } catch { toast.error("Failed to send the change order"); }
  };
  const toggleReminders = async (off: boolean) => {
    if (!project) return;
    try { const r = await API.changeOrders.setClientReminders(project.id, off); setRemindersOff(r.off); toast.success(r.off ? "Client reminders turned off" : "Client reminders turned on"); } catch { toast.error("Failed to save the reminder setting"); }
  };
  const daysSince = (iso?: string) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 864e5)) : 0);

  const handleCreateCO = async () => {
    if (!project || !newCOTitle.trim()) return;
    const co: Partial<ChangeOrder> = { projectId: project.id, title: newCOTitle.trim(), description: newCODesc.trim(), costImpact: parseFloat(newCOCost) || 0, status: "draft" };
    try { const created = await API.changeOrders.create(project.id, co); setChangeOrders((prev) => [...prev, created]); setShowNewCO(false); setNewCOTitle(""); setNewCODesc(""); setNewCOCost(""); toast.success("Change order created"); } catch { toast.error("Failed to create change order"); }
  };



  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4"><Skeleton className="h-8 w-64" /><div className="grid grid-cols-2 md:grid-cols-5 gap-2 md:gap-3">{[1,2,3,4,5].map(i => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div><Skeleton className="h-64 rounded-2xl" /></div>);
  if (unavailable) return <NoAccess navigate={navigate} title="You don't have access to this project" message="It may be in a pipeline you can't see, or it may have been removed." back={{ label: "Go to the Pipeline", page: "pipeline" }} />;
  if (!project) return <EmptyState icon={Building2} title="No project selected" description="Select a project from the Pipeline." />;

  const p = project!;
  const isProjPipe = p.pipelineType === "project";
  const badge = isProjPipe ? projectStageBadge(p.projectStage || "planning") : stageBadge(p.stage);
  const ls = p.leadSource ? leadSourceStyle(p.leadSource) : null;
  const team = getDeduplicatedTeam(p);
  // Five tabs with sub-tabs (EEST-005); every tab is visible to techs, as before (money stays hidden inside).
  const activeGroup = groupOfTab(activeTab);
  const waitingCOs = changeOrders.filter((co) => co.status === "submitted").length;
  const subBadge: Record<string, { n: number; warn?: boolean }> = { tasks: { n: openTasks }, "change-orders": { n: waitingCOs, warn: true }, equipment: { n: lateOrders, warn: true } };
  const groupBadge = (gid: string) => { const g = PROJECT_TAB_GROUPS.find((x) => x.id === gid)!; return g.subs.reduce((acc, sub) => { const b = subBadge[sub.id]; return b && b.n ? { n: acc.n + b.n, warn: acc.warn || !!b.warn } : acc; }, { n: 0, warn: false }); };
  const openGroup = (gid: string) => setActiveTab(tabFromSegment(gid));
  const Badge = ({ b }: { b: { n: number; warn?: boolean } }) => b.n ? <span className="ml-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-extrabold inline-flex items-center justify-center" style={b.warn ? { background: "rgba(244,63,94,0.18)", color: "var(--color-c-rose-400)" } : { background: "rgba(59,130,246,0.18)", color: "var(--color-c-blue-300)" }}>{b.n}</span> : null;
  const stageHistory = p.stageHistory || [{ stage: isProjPipe ? (p.projectStage || "planning") : p.stage, date: p.createdAt?.slice(0,10) || new Date().toISOString().slice(0,10) }];
  const PROJECT_STAGE_VALUES = new Set<string>(["support", "sla", "planning", "procurement", "installation", "commissioning", "complete"]);
  const currentPipelineHistory = stageHistory.filter((e) => typeof e.stage !== "string" || (isProjPipe ? PROJECT_STAGE_VALUES.has(e.stage) : !PROJECT_STAGE_VALUES.has(e.stage)));
  const priorPipelineHistory = stageHistory.filter((e) => typeof e.stage === "string" && (isProjPipe ? !PROJECT_STAGE_VALUES.has(e.stage) : PROJECT_STAGE_VALUES.has(e.stage)));
  const liveCameraCount = projectAssets.filter(a => a.category === "camera").reduce((s, a) => s + a.quantity, 0);
  const liveDeviceCount = projectAssets.filter(a => a.category !== "cable-wire").reduce((s, a) => s + a.quantity, 0);
  const installDevices = installZones.flatMap(z => z.devices);
  const liveProgress = installDevices.length > 0 ? Math.round((installDevices.filter(d => d.status === "complete").length / installDevices.length) * 100) : 0;
  const liveValue = isProjPipe ? computeSynthesisTotal(projectQuote, synthOverrides) : null;
  // Contract value: the newest quote plus approved change orders (USD), with the quote alongside when they differ.
  const approvedCOs = changeOrders.filter((co) => co.status === "approved").reduce((s, co) => s + (Number(co.costImpact) || 0), 0);
  const contract = isProjPipe ? contractValue(liveValue, approvedCOs) : null;
  const valueCard: { label: string; value: string; icon: typeof DollarSign; color: string; sub?: string }[] = tech ? [] : (isProjPipe
    ? (contract != null ? [{ label: "Contract value", value: fmt(contract, true), icon: DollarSign, color: "var(--color-c-blue-500)", sub: liveValue != null && Math.abs(liveValue - contract) >= 0.5 ? `Quote ${fmt(liveValue, true)}` : undefined }] : [])
    : (p.value == null ? [] : [{ label: "Value", value: fmt(p.value, true), icon: DollarSign, color: "var(--color-c-blue-500)" }]));

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full">
      {goneCO && <ItemGone what="change order" actionLabel="Open the project" onAction={() => { setGoneCO(false); setUrl(projectPath(p.id, activeTab), "replace"); }} />}
      {showCamsSend && <CamsSendModal projectId={p.id} projectName={p.name} onClose={() => setShowCamsSend(false)} onSent={() => { API.install.zones().then(zones => setInstallZones(zones.filter(z => z.projectId === p.id))).catch(() => {}); }} />}
      <div className="flex flex-col md:flex-row md:items-start justify-between mb-4 md:mb-6 gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <span className={clsx("text-meta font-extrabold px-2 py-0.5 rounded-full", badge.cls)}>{badge.label}</span>
            {!isProjPipe && ls && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full" style={{ background: ls.bg, color: themed(ls.text) }}>{p.leadSource}</span>}
            {!isProjPipe && <span className="text-rose-400 text-meta font-extrabold px-2 py-0.5 rounded-full bg-rose-500/12">{p.risk.toUpperCase()} RISK</span>}
            {isProjPipe && p.supportType && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full" style={{ background: "rgba(139,92,246,0.15)", color: "var(--color-c-violet-400)" }}>{SUPPORT_TYPE_LABELS[p.supportType]}</span>}
            {waitingCOs > 0 && <button onClick={() => setActiveTab("change-orders")} className="text-meta font-extrabold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 hover:brightness-125 cursor-pointer" title="Change orders sent to the client and not yet approved or declined">Waiting on client · {waitingCOs}</button>}
          </div>
          <h1 className="text-ink font-extrabold text-3xl md:text-4xl tracking-tight mb-1 flex items-center gap-3 flex-wrap"><ClientLogo clientId={p.clientId} kind="full" height={36} maxWidth={200} />{p.name}<DemoChip show={!!p.isDemo} /></h1>
          <p className="text-muted text-[14px] md:text-[15px] flex items-center gap-1.5"><Building2 className="w-3.5 h-3.5" /> {p.clientId && !tech ? <button onClick={() => { localStorage.setItem("active_client_id", p.clientId!); navigate("clients"); }} className="hover:text-ink underline-offset-2 hover:underline cursor-pointer">{p.client}</button> : p.client}{!tech && p.cams?.client && <a href={p.cams.url} target="_blank" rel="noopener noreferrer" className="text-c-link text-meta font-bold hover:underline inline-flex items-center gap-0.5" title={`Open ${p.client} in CAMS`}>Open in CAMS <ExternalLink className="w-2.5 h-2.5" /></a>} · <MapPin className="w-3.5 h-3.5 ml-1" /> {p.location}{!tech && p.cams?.site && <a href={p.cams.url} target="_blank" rel="noopener noreferrer" className="text-c-link text-meta font-bold hover:underline inline-flex items-center gap-0.5" title={`Open ${p.location} in CAMS`}>Open in CAMS <ExternalLink className="w-2.5 h-2.5" /></a>}</p>
        </div>
        <div data-tour="pd-quick-actions" className="flex items-center gap-2 flex-shrink-0 flex-wrap">
          {[{ label: "Equipment", icon: Package, action: () => setActiveTab("equipment") },{ label: "Installation", icon: CheckSquare, action: () => { localStorage.setItem(INSTALL_EXPAND_PROJECT_KEY, p.id); navigate("install-tracker"); } }].map(({ label, icon: Icon, action }) => (
            <button key={label} onClick={action} className="flex items-center gap-1.5 h-9 px-3 md:px-4 rounded-xl text-ink text-body md:text-[14px] font-bold hover:bg-ink/[0.10] cursor-pointer min-h-[44px]" style={G.btn}><Icon className="w-3.5 h-3.5" /> {label}</button>
          ))}
          <button onClick={() => copyLink(projectPath(p.id, activeTab))} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-ink text-body font-bold cursor-pointer" style={G.btn} title="Copy a link to this project tab"><Link2 className="w-3.5 h-3.5" /> Copy link</button>
          {sharePoint && <button onClick={() => openSharePoint(p.id)} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-ink text-body font-bold cursor-pointer" style={G.btn} title="The project's folder in SharePoint"><FolderOpen className="w-3.5 h-3.5" /> Open in SharePoint</button>}
          {camsConfigured && isProjPipe && (p.projectStage === "installation" || p.projectStage === "commissioning" || p.projectStage === "complete") && <button onClick={() => setShowCamsSend(true)} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-ink text-body font-bold cursor-pointer" style={G.btn} title="Send this project's completed devices to CAMS"><CloudUpload className="w-3.5 h-3.5" /> Send to CAMS</button>}
          {!tech && isProjPipe && (p.projectStage === "commissioning" || p.projectStage === "complete") && <button onClick={async () => { try { const { blob, filename } = await API.projects.closeoutReport(p.id); downloadBlob(blob, filename); toast.success("Close-out report generated"); } catch { toast.error("Failed to generate close-out report"); } }} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-ink text-body font-bold cursor-pointer" style={G.btn} title="Internal close-out report (Word)"><FileText className="w-3.5 h-3.5" /> Close-out report</button>}
        </div>
      </div>
      <div data-tour="pd-stats" className="grid grid-cols-2 md:grid-cols-5 gap-2 md:gap-3 mb-4 md:mb-6">
        {[
          ...valueCard,
          { label: "Cameras", value: String(liveCameraCount), icon: Camera, color: "var(--color-c-violet-500)" },
          { label: "Devices", value: String(liveDeviceCount), icon: Fingerprint, color: "var(--color-c-cyan-500)" },
          { label: "Due Date", value: fmtDay(p.dueDate), icon: Calendar, color: "var(--color-c-amber-500)" },
          { label: "Progress", value: `${liveProgress}%`, icon: Activity, color: "var(--color-c-emerald-500)" },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
            <div className="flex items-center justify-between mb-2 md:mb-3"><span className="text-muted text-label md:text-label font-extrabold uppercase">{s.label}</span><div className="w-6 h-6 md:w-7 md:h-7 rounded-xl flex items-center justify-center" style={{ background: `color-mix(in srgb, ${s.color} 9.4%, transparent)` }}><s.icon className="w-3 h-3" style={{ color: themed(s.color) }} /></div></div>
            <p className="text-ink text-2xl md:text-3xl font-extrabold">{s.value}</p>
            {"sub" in s && s.sub && <p className="text-muted text-meta font-bold mt-0.5">{s.sub}</p>}
          </div>
        ))}
      </div>
      <div data-tour="pd-tabs" className="flex items-center gap-0.5 mb-4 md:mb-5 overflow-x-auto" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)", scrollbarWidth: "none" }}>
        {PROJECT_TAB_GROUPS.map((g) => (
          <button key={g.id} data-tour={`pd-tab-${g.id}`} onClick={() => openGroup(g.id)} className={clsx("h-10 px-2.5 md:px-4 text-[14px] md:text-[15px] font-bold border-b-2 transition-all -mb-px whitespace-nowrap cursor-pointer min-h-[44px] flex items-center", activeGroup.id === g.id ? "border-blue-500 text-ink" : "border-transparent text-muted")}>{g.label}<Badge b={groupBadge(g.id)} /></button>
        ))}
      </div>
      {activeGroup.subs.length > 1 && (
        <div data-tour="pd-subtabs" className="inline-flex items-center gap-0.5 p-0.5 rounded-xl mb-4 max-w-full overflow-x-auto" style={{ background: "rgba(var(--ink),0.04)", border: "1px solid rgba(var(--ink),0.07)", scrollbarWidth: "none" }}>
          {activeGroup.subs.map((sub) => (
            <button key={sub.id} onClick={() => setActiveTab(sub.id)} className={clsx("h-8 px-3 rounded-lg text-body font-bold whitespace-nowrap cursor-pointer flex items-center", activeTab === sub.id ? "text-ink bg-ink/[0.10]" : "text-fg-3 hover:text-ink")}>{sub.label}{subBadge[sub.id] && <Badge b={subBadge[sub.id]} />}</button>
          ))}
        </div>
      )}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2 space-y-4">
            <div data-tour="pd-scope" className="rounded-2xl p-4 md:p-5" style={G.card}><h3 className="text-ink text-[15px] md:text-[16px] font-extrabold mb-3">Project Scope</h3><p className="text-muted text-[14px] leading-relaxed">{p.summary ?? "No scope defined yet."}</p></div>
            {/* INT-13: what the project is waiting on. */}
            {isProjPipe && <ConstraintsPanel key={`c-${p.id}`} projectId={p.id} />}
            <ProjectTeamCard key={p.id} project={p} tech={tech} onSaved={(updated) => { setProject(updated); API.audit.list(updated.id).then(setAuditLog).catch(() => {}); }} />
          </div>
          <div className="space-y-4">
            <div data-tour="pd-timeline" className="rounded-2xl p-4 md:p-5" style={G.card}>
              <h3 className="text-ink text-[15px] md:text-[16px] font-extrabold mb-4">{isProjPipe ? "Project History" : "Timeline"}</h3>
              <div className="space-y-2">
                {currentPipelineHistory.map((entry, i) => {
                  const isLast = i === currentPipelineHistory.length - 1;
                  return (
                    <div key={i} className="flex items-center gap-3">
                      <div className={clsx("w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0", isLast ? "bg-blue-500/20 ring-2 ring-blue-500/40" : "bg-emerald-500/20")}>{isLast ? <Clock className="w-3 h-3 text-blue-400" /> : <CheckCircle2 className="w-3 h-3 text-emerald-400" />}</div>
                      <div className="flex-1 flex items-center justify-between"><span className={clsx("text-body font-bold", isLast ? "text-ink" : "text-muted")}>{typeof entry.stage === "string" ? entry.stage.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : entry.stage}</span><span className="text-muted text-meta">{fmtDay(entry.date, { year: true })}</span></div>
                    </div>
                  );
                })}
              </div>
              {priorPipelineHistory.length > 0 && (
                <div className="mt-4 pt-4" style={{ borderTop: "1px solid rgba(var(--ink),0.07)" }}>
                  <p className="text-muted text-label font-extrabold uppercase tracking-widest mb-2">Sales History</p>
                  <div className="space-y-2">
                    {priorPipelineHistory.map((entry, i) => (
                      <div key={i} className="flex items-center gap-3">
                        <div className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 bg-ink/[0.06]"><CheckCircle2 className="w-3 h-3 text-muted" /></div>
                        <div className="flex-1 flex items-center justify-between"><span className="text-body font-bold text-muted">{typeof entry.stage === "string" ? entry.stage.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : entry.stage}</span><span className="text-muted text-meta">{fmtDay(entry.date, { year: true })}</span></div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {activeTab === "tasks" && <TaskPlanner projectId={p.id} />}
      {activeTab === "documents" && <>{isProjPipe && !tech && <HandoverPackCard projectId={p.id} />}<DocumentList projectId={p.id} /></>}
      {activeTab === "change-orders" && (
        <div>
          <div className="flex items-center justify-between mb-3"><div className="flex items-center gap-3 flex-wrap"><p className="text-muted text-body">{changeOrders.length} change orders</p>{!tech && remindersOff !== null && <label className="flex items-center gap-1.5 text-meta text-fg-2 cursor-pointer" title="Emails the client after 3 and 7 days while a change order waits for their decision"><input type="checkbox" checked={!remindersOff} onChange={(e) => toggleReminders(!e.target.checked)} className="accent-blue-500 cursor-pointer" /> Remind the client after 3 and 7 days</label>}</div><button onClick={() => setShowNewCO(true)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3 h-3" /> New Change Order</button></div>
          {showNewCO && (
            <div className="rounded-2xl p-4 mb-3" style={G.card}>
              <div className="space-y-2">
                <input value={newCOTitle} onChange={(e) => setNewCOTitle(e.target.value)} placeholder="Title" className="w-full h-9 rounded-xl px-3 text-[14px] text-fg focus:outline-none" style={G.input} />
                <textarea value={newCODesc} onChange={(e) => setNewCODesc(e.target.value)} placeholder="Description" rows={2} className="w-full rounded-xl px-3 py-2 text-[14px] text-fg focus:outline-none resize-none" style={G.input} />
                {!tech && <input type="number" value={newCOCost} onChange={(e) => setNewCOCost(e.target.value)} placeholder="Cost impact (USD)" className="w-full h-9 rounded-xl px-3 text-[14px] text-fg focus:outline-none" style={G.input} />}
                <div className="flex gap-2"><button onClick={handleCreateCO} className="flex-1 h-9 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}>Create</button><button onClick={() => setShowNewCO(false)} className="flex-1 h-9 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button></div>
              </div>
            </div>
          )}
          {changeOrders.length === 0 && !showNewCO ? <EmptyState icon={AlertTriangle} title="No change orders" description="Create one to track scope changes." /> : (
            <div className="space-y-2">{changeOrders.map((co) => (<div key={co.id} id={`co-${co.id}`} className="rounded-2xl p-4" style={{ ...G.card, ...(co.id === linkedCO ? { border: "1px solid rgba(59,130,246,0.7)" } : {}) }}><div className="flex items-center justify-between"><div><p className="text-ink text-[15px] font-bold">{co.title}</p>{co.description && <p className="text-muted text-body mt-0.5">{co.description}</p>}</div><span className={clsx("text-meta font-extrabold px-2 py-0.5 rounded-full", co.status === "approved" ? "bg-emerald-500/12 text-emerald-400" : co.status === "submitted" ? "bg-blue-500/12 text-blue-400" : co.status === "rejected" ? "bg-rose-500/12 text-rose-400" : "bg-amber-500/12 text-amber-400")}>{co.status}</span></div><div className="flex items-center justify-between mt-2"><span className="text-muted text-meta">{co.createdBy} · {fmtDateFull(co.createdAt)}{co.status === "submitted" && co.submittedAt && <> · <span className={daysSince(co.submittedAt) >= 7 ? "text-rose-300" : daysSince(co.submittedAt) >= 3 ? "text-amber-300" : undefined}>sent {fmtDateFull(co.submittedAt)}, waiting {daysSince(co.submittedAt)} day{daysSince(co.submittedAt) === 1 ? "" : "s"}</span></>}</span><div className="flex items-center gap-2">{!tech && co.status === "draft" && <button onClick={() => sendCOToClient(co)} className="h-7 px-2.5 rounded-lg text-on-solid text-meta font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }} title="The client can approve or decline it on the E-Tech portal">Send to client</button>}{!tech && co.costImpact !== 0 && <span className="text-ink text-[14px] font-extrabold">{fmt(co.costImpact)}</span>}{!tech && <button onClick={async () => { try { const { blob, filename } = await API.changeOrders.generateDocx(p.id, co.id); downloadBlob(blob, filename); } catch { toast.error("Failed to generate document"); } }} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" title="Download Change Order document"><FileDown className="w-3.5 h-3.5 text-muted" /></button>}</div></div><ChangeOrderExtras co={co} projectId={p.id} tech={tech} onChanged={(u) => setChangeOrders((prev) => prev.map((c) => (c.id === u.id ? u : c)))} onCreateOrder={setOrderForCO} /></div>))}
            {orderForCO && <OrderFormModal projectId={p.id} changeOrder={{ id: orderForCO.id, title: orderForCO.title }} onClose={() => setOrderForCO(null)} onSaved={(o) => { setChangeOrders((prev) => prev.map((c) => (c.id === orderForCO.id ? { ...c, orders: [...(c.orders ?? []), { id: o.id, poNumber: o.poNumber ?? null, supplier: o.supplier ?? null }] } : c))); setOrderForCO(null); }} />}</div>
          )}
        </div>
      )}
      {activeTab === "audit-log" && (
        <div>
          {auditLog.length === 0 ? <EmptyState icon={History} title="No audit entries" description="Activity will appear here automatically." /> : (
            <div className="space-y-1">{auditLog.map((entry) => (<div key={entry.id} className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-ink/[0.02]" style={{ borderBottom: "1px solid rgba(var(--ink),0.03)" }}><div className="w-7 h-7 rounded-full flex items-center justify-center text-meta font-extrabold text-on-solid flex-shrink-0" style={{ background: solidFill(TEAM.find(t => t.name === entry.user)?.color || "#3b82f6") }}>{(TEAM.find(t => t.name === entry.user)?.initials || "??")}</div><div className="flex-1 min-w-0"><p className="text-ink text-body font-bold">{entry.event}<span className="text-muted text-meta font-semibold ml-1.5">{entry.user}</span></p>{entry.field && entry.oldValue !== undefined && entry.newValue !== undefined ? (<div className="flex items-center gap-1.5 mt-0.5 text-meta"><span className="text-muted font-mono">{entry.field}:</span><span className="text-rose-400 line-through">{entry.oldValue}</span><ChevronRight className="w-3 h-3 text-muted" /><span className="text-emerald-400">{entry.newValue}</span></div>) : (<p className="text-muted text-meta">{entry.details}</p>)}</div><span className="text-muted text-meta flex-shrink-0">{new Date(entry.timestamp).toLocaleString()}</span></div>))}</div>
          )}
        </div>
      )}
      {activeTab === "equipment" && <ProjectAssetsTab key={p.id} projectId={p.id} projectName={p.name} clientName={p.client} />}
      {activeTab === "subcontractors" && <SubcontractorTab projectId={p.id} />}
      {activeTab === "exports" && <ExportsTab projectId={p.id} closeoutReady={!tech && isProjPipe && (p.projectStage === "commissioning" || p.projectStage === "complete")} />}
    </div>
  );
}
