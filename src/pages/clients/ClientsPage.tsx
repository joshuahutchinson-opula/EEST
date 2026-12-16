import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setUrl } from "../../lib/router";
import { toast } from "sonner";
import { Activity, AlertTriangle, Archive, ArchiveRestore, Briefcase, Building2, CheckCircle2, ChevronRight, Cpu, DollarSign, FlaskConical, FolderKanban, GitMerge, History, LifeBuoy, Link2, MoreHorizontal, Pencil, Plus, Search, TrendingUp, Trash2, Users } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { ContactLinks } from "../../components/ContactLinks";
import { EmptyState } from "../../components/EmptyState";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { DemoChip } from "../../components/DemoChip";
import { ClientLogo } from "../../components/ClientLogo";
import { Skeleton } from "../../components/Skeleton";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ContractorCompaniesPanel } from "./PortalAccess";
import { CamsRequestsPanel } from "./CamsRequests";
import { ClientPortalUsers } from "./PortalUsers";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useCurrency, useRole } from "../../lib/contexts";
import { clientLabel, clientMatches, fmtDateFull, NEW_PROJECT_PREFILL_KEY, projectStageBadge, stageBadge } from "../../lib/utils";
import type { ClientDetail, ClientSummary, NewProjectPrefill, Page, PipelineType, TutorialStep } from "../../types";
import { apiErrorText, ClientFormModal, MergeClientModal, SlaModal } from "./ClientModals";
import { ClientSites } from "./ClientSites";

type SortKey = "name" | "activity" | "value";
type DetailTab = "overview" | "projects" | "activity" | "users";
const SORT_KEY = "clients_sort";
const ACTIVE_ONLY_KEY = "clients_active_only";

export const CLIENTS_STEPS: TutorialStep[] = [
  { target: "clients-list", title: "Your Clients", description: "Search by name or code, keep Active only on to see clients with live projects or open deals, and sort by name, last activity or open value. Each row shows whether the client is linked to CAMS and on a Maintenance SLA. Archived clients are under More." },
  { target: "client-header", title: "A Client's Page", description: "The header shows the CAMS link and the Maintenance SLA: click it to set whether there's an SLA, its start and end dates and visits per year, which CAMS uses for the client's service dates. Edit changes the name, code, contacts (tick who receives approval requests for change orders) and the SLA. Merge a duplicate and Archive are under More, with Add demo projects (3 demo projects for showing the client's CAMS portal, never emailed or sent anywhere) and Remove demo projects." },
  { target: "client-tabs", title: "Overview, Projects, Activity, Portal users", description: "Overview has the contacts and sites (with each site's CAMS zone), Projects lists every project and deal for the client, and Activity shows what happened recently. Clients follow their work in CAMS, their portal: Portal users (admins) is where you invite the client's people to CAMS, pick a client user's zones, disable, reset or remove them." },
];

// Client records (EEST-010): the list (sortable, "Active only" by default) and a client's page with
// summary numbers and three tabs: Overview (contacts, sites), Projects and Activity. Admins add,
// edit, archive and merge clients. Clients use CAMS as their portal, so there's no portal access
// here. Tech sees clients they have a project with, without values or contacts.
export function ClientsPage({ navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  const { fmt } = useCurrency();
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>(() => { const s = localStorage.getItem(SORT_KEY); return s === "activity" || s === "value" ? s : "name"; });
  const [activeOnly, setActiveOnly] = useState(() => localStorage.getItem(ACTIVE_ONLY_KEY) !== "false");
  const [showArchived, setShowArchived] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem("active_client_id"));
  const [detail, setDetail] = useState<ClientDetail | null>(null);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  // A link from CAMS (/clients/<id>?tab=users) opens Portal users (INT-8).
  const [tab, setTab] = useState<DetailTab>(() => { const t = localStorage.getItem("client_tab"); localStorage.removeItem("client_tab"); return t === "users" && !tech ? "users" : "overview"; });
  const [form, setForm] = useState<"add" | "edit" | null>(null);
  const [showMerge, setShowMerge] = useState(false);
  const [listMenu, setListMenu] = useState(false);
  const [clientMenu, setClientMenu] = useState(false);
  const [unmatched, setUnmatched] = useState(0);
  const [slaFor, setSlaFor] = useState<ClientSummary | null>(null);
  // Demo projects for the client's CAMS portal (EEST-016).
  const [demoConfirm, setDemoConfirm] = useState<"add" | "remove" | null>(null);
  // One-time list (EEST-015): linked clients nobody has answered the SLA question for yet.
  const [slaListHidden, setSlaListHidden] = useState(() => localStorage.getItem("clients_sla_list_hidden") === "1");
  const [slaListOpen, setSlaListOpen] = useState(false);
  // Clients, the contractor companies (admins, F25), or everything CAMS (admins, F26/INT-1).
  // The details column (scrolls on its own on desktop): back to the top for each client picked.
  const detailScroll = useRef<HTMLDivElement>(null);
  useEffect(() => { detailScroll.current?.scrollTo({ top: 0 }); }, [selectedId]);
  const [view, setView] = useState<"clients" | "contractors" | "cams">(() => { const v = localStorage.getItem("clients_view"); return v === "contractors" || v === "cams" ? v : "clients"; });
  useEffect(() => { localStorage.setItem("clients_view", view); }, [view]);
  useAutoTutorial("clients", CLIENTS_STEPS, view === "clients" && !!detail);

  useEffect(() => { localStorage.setItem(SORT_KEY, sort); }, [sort]);
  useEffect(() => { localStorage.setItem(ACTIVE_ONLY_KEY, String(activeOnly)); }, [activeOnly]);
  useEffect(() => {
    const onChange = () => setSelectedId(localStorage.getItem("active_client_id"));
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  useEffect(() => { if (!tech) API.cams.unmatched().then((r) => setUnmatched(r.length)).catch(() => setUnmatched(0)); }, [tech, view]);
  const loadList = useCallback(() => API.clients.list({ archived: showArchived }).then(setClients).catch(() => toast.error("Failed to load clients")).finally(() => setLoading(false)), [showArchived]);
  useEffect(() => { loadList(); }, [loadList]);
  const loadDetail = useCallback((id: string) => API.clients.get(id).then(setDetail).catch(() => { setDetail(null); setSelectedId(null); localStorage.removeItem("active_client_id"); }), []);
  useEffect(() => {
    // Each client has its own address, /clients/<id> (EEST-004).
    if (!selectedId) { setDetail(null); localStorage.removeItem("active_client_id"); setUrl("/clients"); return; }
    localStorage.setItem("active_client_id", selectedId);
    setUrl(`/clients/${selectedId}`);
    setSelectedSiteId(null); setClientMenu(false);
    loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const shown = useMemo(() => {
    const list = clients.filter((c) => clientMatches(c, search) && (!activeOnly || c.activeProjects > 0 || c.openDeals > 0));
    const byName = (a: ClientSummary, b: ClientSummary) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (sort === "activity") return [...list].sort((a, b) => (b.lastActivity || "").localeCompare(a.lastActivity || "") || byName(a, b));
    if (sort === "value" && !tech) return [...list].sort((a, b) => (b.openDealValue || 0) - (a.openDealValue || 0) || byName(a, b));
    return [...list].sort(byName);
  }, [clients, search, activeOnly, sort, tech]);

  const openProject = (id: string) => { localStorage.setItem("active_project_id", id); navigate("project-detail"); };
  const newProject = (pipelineType: PipelineType) => {
    if (!detail) return;
    const prefill: NewProjectPrefill = { pipelineType, clientId: detail.id, clientName: detail.name, siteId: selectedSiteId ?? undefined };
    localStorage.setItem(NEW_PROJECT_PREFILL_KEY, JSON.stringify(prefill));
    if (!tech) localStorage.setItem("pipeline_type", pipelineType);
    navigate("pipeline");
  };
  const refresh = () => { loadList(); if (detail) loadDetail(detail.id); };

  const unanswered = useMemo(() => (tech ? [] : clients.filter((c) => c.camsLinked && !c.archived && !c.isDemo && c.sla && !c.sla.answered)), [clients, tech]);
  const dayText = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const slaSummary = (c: ClientSummary) => {
    const sla = c.sla;
    if (!sla?.on) return sla?.answered === false ? "Maintenance SLA: not answered" : "No maintenance SLA";
    if (!sla.running) return sla.end ? `Maintenance SLA ended ${dayText(sla.end)}` : "Maintenance SLA";
    const every = 12 / sla.visitsPerYear;
    return `Maintenance SLA${sla.end ? ` until ${dayText(sla.end)}` : ""} · every ${every === 1 ? "month" : `${every} months`}`;
  };
  const setArchived = async (archived: boolean) => {
    if (!detail) return;
    try { await API.clients.update(detail.id, { archived }); refresh(); toast.success(archived ? "Client archived" : "Client restored"); }
    catch (err) { toast.error(apiErrorText(err, "Failed to update client")); }
  };

  const changeDemo = async (action: "add" | "remove") => {
    setDemoConfirm(null);
    if (!detail) return;
    try {
      if (action === "add") { const r = await API.clients.addDemo(detail.id); toast.success(`${r.projects} demo projects added`); }
      else { const r = await API.clients.removeDemo(detail.id); toast.success(`${r.projects} demo project${r.projects === 1 ? "" : "s"} removed`); }
      refresh();
    } catch (err) { toast.error(apiErrorText(err, "Failed to update demo projects")); }
  };

  const btn = "flex items-center gap-1.5 h-8 px-3 rounded-lg text-body font-bold cursor-pointer";
  const menuBox = "absolute right-0 top-full mt-1 z-50 w-56 rounded-xl overflow-hidden py-1";
  const menuStyle = { background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)" };
  const menuItem = (label: React.ReactNode, onClick: () => void, close: () => void) => (
    <button onClick={() => { close(); onClick(); }} className="w-full flex items-center gap-2 text-left px-3 py-2 text-body text-[#c9d1d9] hover:bg-white/[0.06] cursor-pointer">{label}</button>
  );
  const s = detail?.summary;
  const cards = s ? [
    { label: "Active projects", value: String(s.activeProjects), icon: FolderKanban, color: "#8b5cf6" },
    ...(!tech ? [
      { label: "Won value", value: fmt(s.wonValue ?? 0, true), icon: DollarSign, color: "#10b981" },
      { label: "Open pipeline", value: fmt(s.openPipeline ?? 0, true), icon: TrendingUp, color: "#3b82f6" },
    ] : []),
    { label: "Open support tasks", value: String(s.openSupportTasks), icon: LifeBuoy, color: "#f59e0b" },
    { label: "Installed devices", value: String(s.installedDevices), icon: Cpu, color: "#06b6d4" },
  ] : [];

  const viewToggle = !tech && (
    <div className="flex h-8 rounded-xl overflow-hidden w-fit" style={G.btn}>
      {(["clients", "contractors", "cams"] as const).map((v) => (
        <button key={v} onClick={() => setView(v)} className={clsx("px-3 text-body font-bold cursor-pointer flex items-center gap-1.5", view === v ? "text-white bg-white/[0.10]" : "text-[#8b949e]")}>
          {v === "clients" ? "Clients" : v === "contractors" ? "Contractors" : "CAMS"}
          {v === "cams" && unmatched > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500/25 text-amber-300 text-meta font-extrabold flex items-center justify-center" title="Unmatched CAMS requests">{unmatched}</span>}
        </button>
      ))}
    </div>
  );
  if (!tech && view === "contractors") return <div><div className="px-3 md:px-5 pt-4">{viewToggle}</div><ContractorCompaniesPanel /></div>;
  if (!tech && view === "cams") return <div><div className="px-3 md:px-5 pt-4">{viewToggle}</div><CamsRequestsPanel /></div>;

  const TABS: { id: DetailTab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "projects", label: `Projects (${detail?.projects.length ?? 0})` },
    { id: "activity", label: "Activity" },
    ...(!tech ? [{ id: "users" as const, label: "Portal users" }] : []),
  ];

  return (
    // Desktop (lg+, EEST-022): the page fills the window under the top bar and doesn't scroll itself;
    // the client list and the client's details each scroll on their own. Below lg: one page, as before.
    <div className="px-3 md:px-5 py-4 md:py-6 grid grid-cols-1 lg:grid-cols-[380px_1fr] lg:grid-rows-1 lg:h-[calc(100vh-3.5rem)] lg:overflow-hidden gap-4">
      {form === "add" && <ClientFormModal onClose={() => setForm(null)} onSaved={(c) => { setForm(null); loadList(); setSelectedId(c.id); }} />}
      {form === "edit" && detail && <ClientFormModal client={detail} onClose={() => setForm(null)} onSaved={() => { setForm(null); refresh(); }} />}
      {slaFor && <SlaModal client={slaFor} onClose={() => setSlaFor(null)} onSaved={() => { setSlaFor(null); refresh(); }} />}
      <ConfirmDialog open={demoConfirm === "add"} title="Add demo projects?" danger={false} confirmLabel="Add demo projects"
        message={`Adds 3 demo projects for ${detail?.name ?? "this client"} (installation, procurement with a change order, and one completed), so its CAMS portal has something to show while its demo switch is on in CAMS. Nothing is emailed or sent for them.`}
        onConfirm={() => changeDemo("add")} onCancel={() => setDemoConfirm(null)} />
      <ConfirmDialog open={demoConfirm === "remove"} title="Remove demo projects?" confirmLabel="Remove"
        message={`Deletes ${detail?.name ?? "this client"}'s ${detail?.demoProjects ?? ""} demo project${detail?.demoProjects === 1 ? "" : "s"} and everything attached (tasks, orders, change orders, documents). Real projects are untouched.`}
        onConfirm={() => changeDemo("remove")} onCancel={() => setDemoConfirm(null)} />
      {showMerge && detail && <MergeClientModal client={detail} onClose={() => setShowMerge(false)} onMerged={() => { setShowMerge(false); refresh(); }} />}
      <div className="space-y-3 lg:flex lg:flex-col lg:min-h-0" data-tour="clients-list">
        {viewToggle}
        <div className="flex items-center justify-between">
          <h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Clients</h1>
          <div className="flex items-center gap-2">
            {!tech && <button onClick={() => setForm("add")} className="flex items-center gap-1 h-8 px-3 rounded-xl text-white text-body font-bold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Add client</button>}
            {!tech && (
              <div className="relative">
                <button onClick={() => setListMenu((o) => !o)} className="flex items-center h-8 px-2 rounded-xl text-[#c9d1d9] hover:text-white cursor-pointer" style={G.btn} aria-label="More"><MoreHorizontal className="w-4 h-4" /></button>
                {listMenu && (<>
                  <div className="fixed inset-0 z-40" onClick={() => setListMenu(false)} />
                  <div className={menuBox} style={menuStyle}>
                    {menuItem(<><Archive className="w-3.5 h-3.5" /> {showArchived ? "Hide archived" : "Show archived"}</>, () => setShowArchived(!showArchived), () => setListMenu(false))}
                  </div>
                </>)}
              </div>
            )}
          </div>
        </div>
        {!slaListHidden && unanswered.length > 0 && (
          <div className="rounded-xl text-body" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.25)" }}>
            <div className="flex items-center gap-2 px-3 h-9">
              <button onClick={() => setSlaListOpen(!slaListOpen)} className="flex-1 text-left text-amber-200 font-bold cursor-pointer truncate">SLA: not answered for {unanswered.length} linked client{unanswered.length === 1 ? "" : "s"}</button>
              <button onClick={() => { localStorage.setItem("clients_sla_list_hidden", "1"); setSlaListHidden(true); }} className="text-[#8b949e] text-meta cursor-pointer hover:text-white">Hide</button>
            </div>
            {slaListOpen && <div className="px-2 pb-2">{unanswered.map((c) => (
              <button key={c.id} onClick={() => { setSelectedId(c.id); setSlaFor(c); }} className="w-full text-left px-2 py-1 rounded-lg text-meta text-white hover:bg-white/[0.06] cursor-pointer">{clientLabel(c)} <span className="text-[#8b949e]">· set SLA</span></button>
            ))}</div>}
          </div>
        )}
        <div className="flex items-center gap-2 h-9 px-3 rounded-xl" style={G.input}><Search className="w-3.5 h-3.5 text-[#8b949e]" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or code" className="flex-1 bg-transparent text-white text-body focus:outline-none" /></div>
        <div className="flex items-center gap-3 flex-wrap text-meta">
          <label className="flex items-center gap-1.5 text-[#c9d1d9] cursor-pointer"><input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Active only</label>
          <label className="flex items-center gap-1.5 text-[#8b949e]">Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-7 rounded-lg px-1.5 text-white text-meta cursor-pointer" style={{ ...G.input, background: "#0d1117" }}>
              <option value="name">Name</option>
              <option value="activity">Last activity</option>
              {!tech && <option value="value">Open value</option>}
            </select>
          </label>
          {showArchived && <span className="text-[#8b949e]">Showing archived</span>}
        </div>
        <div className="rounded-2xl overflow-hidden lg:flex-1 lg:min-h-0 lg:overflow-y-auto" style={G.card}>
          {loading ? <div className="p-3 space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
            : shown.length === 0 ? <p className="text-[#8b949e] text-body p-4 text-center">{activeOnly ? "No active clients. Untick Active only to see all." : "No clients"}</p>
            : shown.map((c) => (
              <button key={c.id} onClick={() => setSelectedId(c.id)} className={clsx("w-full px-4 py-2.5 text-left cursor-pointer hover:bg-white/[0.04]", selectedId === c.id && "bg-white/[0.06]")} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className={clsx("text-[14px] font-bold truncate flex items-center gap-2 min-w-0", c.archived ? "text-[#8b949e]" : "text-white")}><ClientLogo clientId={c.id} kind="icon" height={20} maxWidth={40} /><span className="truncate">{clientLabel(c)}{c.archived && <span className="font-normal"> · archived</span>}</span></span>
                  <span className="flex items-center gap-1.5 flex-shrink-0">
                    <DemoChip show={!!c.isDemo} />
                    {c.camsLinked && <span className="text-meta font-bold px-1.5 rounded-full bg-cyan-500/15 text-cyan-300" title="Linked to CAMS">CAMS</span>}
                    {c.maintenanceSla && <span className="text-meta font-bold px-1.5 rounded-full bg-emerald-500/15 text-emerald-300" title="On a maintenance SLA">SLA</span>}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[#8b949e] text-meta min-w-0">
                  <span className="flex-shrink-0">{c.activeProjects} active</span>
                  <span>·</span>
                  <span className="flex-shrink-0">{c.lastActivity ? fmtDateFull(c.lastActivity) : "No activity"}</span>
                  {!tech && (c.openDealValue ?? 0) > 0 && <><span>·</span><span className="text-emerald-400 font-bold flex-shrink-0">{fmt(c.openDealValue ?? 0, true)} open</span></>}
                </div>
              </button>
            ))}
        </div>
      </div>

      <div ref={detailScroll} className="lg:min-h-0 lg:overflow-y-auto">
        {!detail ? (
          <div className="rounded-2xl p-8" style={G.card}><EmptyState icon={Building2} title="Select a client" description="Pick a client to see its numbers, contacts, sites and every project." /></div>
        ) : (
          <div className="space-y-4">
            <div data-tour="client-header" className="flex flex-col md:flex-row md:items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-white text-[1.5rem] font-extrabold flex items-center gap-2 flex-wrap"><ClientLogo clientId={detail.id} kind="full" height={32} maxWidth={180} />{clientLabel(detail)}<DemoChip show={!!detail.isDemo} />{detail.archived && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full bg-white/[0.08] text-[#8b949e]">ARCHIVED</span>}</h2>
                {!tech && (
                  <div className="flex items-center gap-3 flex-wrap mt-1 text-meta">
                    {detail.camsLinked
                      ? <span className="flex items-center gap-1 text-cyan-300 font-bold"><Link2 className="w-3.5 h-3.5" /> Linked to CAMS</span>
                      : <span className="flex items-center gap-1 text-[#8b949e]"><Link2 className="w-3.5 h-3.5" /> Not linked: <button onClick={() => setView("cams")} className="text-blue-400 font-bold cursor-pointer">Link</button></span>}
                    {/* INT-9: created in CAMS with only its code; or linked with no code (CAMS keeps its old name). */}
                    {detail.fullNameNeeded && <button onClick={() => setForm("edit")} className="flex items-center gap-1 text-amber-300 font-bold cursor-pointer hover:underline"><AlertTriangle className="w-3.5 h-3.5" /> Add the full name</button>}
                    {detail.camsLinked && !detail.code && <button onClick={() => setForm("edit")} className="flex items-center gap-1 text-amber-300 font-bold cursor-pointer hover:underline"><AlertTriangle className="w-3.5 h-3.5" /> Needs a code for CAMS</button>}
                    <button onClick={() => setSlaFor(detail)} className={clsx("flex items-center gap-1.5 font-bold cursor-pointer hover:underline", detail.sla?.running ? "text-emerald-300" : detail.sla?.answered === false ? "text-amber-300" : "text-[#c9d1d9]")} title="On a running maintenance SLA, CAMS Service Due books maintenance visits for this client at its visits per year. Otherwise it makes a sales lead.">
                      <span className={clsx("w-7 h-4 rounded-full relative flex-shrink-0", detail.sla?.running ? "bg-emerald-500/70" : "bg-white/15")}><span className={clsx("absolute top-0.5 w-3 h-3 rounded-full bg-white", detail.sla?.running ? "left-3.5" : "left-0.5")} /></span>
                      {slaSummary(detail)}
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {!tech && <button onClick={() => newProject("sales")} className={clsx(btn, "text-white")} style={{ background: "#3b82f6" }}><Briefcase className="w-3.5 h-3.5" /> New deal</button>}
                <button onClick={() => newProject("project")} className={clsx(btn, "text-white")} style={tech ? { background: "#3b82f6" } : G.btn}><Plus className="w-3.5 h-3.5" /> New project</button>
                {!tech && <button onClick={() => setForm("edit")} className={clsx(btn, "text-white")} style={G.btn}><Pencil className="w-3.5 h-3.5" /> Edit</button>}
                {!tech && (
                  <div className="relative">
                    <button onClick={() => setClientMenu((o) => !o)} className={clsx(btn, "text-[#c9d1d9]")} style={G.btn}><MoreHorizontal className="w-4 h-4" /> More</button>
                    {clientMenu && (<>
                      <div className="fixed inset-0 z-40" onClick={() => setClientMenu(false)} />
                      <div className={menuBox} style={menuStyle}>
                        {menuItem(<><GitMerge className="w-3.5 h-3.5" /> Merge a duplicate</>, () => setShowMerge(true), () => setClientMenu(false))}
                        {menuItem(detail.archived ? <><ArchiveRestore className="w-3.5 h-3.5" /> Restore</> : <><Archive className="w-3.5 h-3.5" /> Archive</>, () => setArchived(!detail.archived), () => setClientMenu(false))}
                        {!detail.isDemo && !detail.archived && (detail.demoProjects
                          ? menuItem(<><Trash2 className="w-3.5 h-3.5" /> Remove demo projects</>, () => setDemoConfirm("remove"), () => setClientMenu(false))
                          : menuItem(<><FlaskConical className="w-3.5 h-3.5" /> Add demo projects</>, () => setDemoConfirm("add"), () => setClientMenu(false)))}
                      </div>
                    </>)}
                  </div>
                )}
              </div>
            </div>
            {selectedSiteId && <p className="text-[#8b949e] text-meta -mt-2">New deal / New project will use the site <b className="text-white">{detail.siteRecords.find((x) => x.id === selectedSiteId)?.name}</b>.</p>}

            <div className={clsx("grid grid-cols-2 gap-2 md:gap-3", tech ? "md:grid-cols-3" : "md:grid-cols-5")}>
              {cards.map((c) => (
                <div key={c.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
                  <div className="flex items-center justify-between mb-2"><span className="text-[#8b949e] text-label font-extrabold uppercase">{c.label}</span><div className="w-6 h-6 rounded-lg flex items-center justify-center" style={{ background: `${c.color}18` }}><c.icon className="w-3 h-3" style={{ color: c.color }} /></div></div>
                  <p className="text-white text-xl md:text-2xl font-extrabold">{c.value}</p>
                </div>
              ))}
            </div>

            <div data-tour="client-tabs" className="flex gap-1" style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
              {TABS.map((t) => (
                <button key={t.id} onClick={() => setTab(t.id)} className={clsx("px-3 h-9 text-body font-bold cursor-pointer -mb-px", tab === t.id ? "text-white border-b-2 border-blue-500" : "text-[#8b949e] hover:text-white")}>{t.label}</button>
              ))}
            </div>

            {tab === "overview" && (
              <div className={clsx("grid gap-4", !tech && "md:grid-cols-2")}>
                {!tech && (
                  <div className="rounded-2xl p-4 md:p-5" style={G.card}>
                    <p className="text-white text-[15px] font-extrabold mb-3 flex items-center gap-1.5"><Users className="w-4 h-4 text-[#8b949e]" /> Contacts</p>
                    {detail.contacts.length === 0 ? <p className="text-[#8b949e] text-body">No contacts. Use Edit to add one.</p> : detail.contacts.map((c, i) => (
                      <div key={i} className="mb-2">
                        <p className="text-white text-body font-bold flex items-center gap-2 flex-wrap">{c.name}{c.title ? <span className="text-[#8b949e] font-normal"> · {c.title}</span> : null}{c.approver && <span className="text-meta font-bold px-1.5 rounded-full bg-blue-500/15 text-blue-300">Receives approval requests</span>}</p>
                        <ContactLinks email={c.email} phone={c.phone} />
                      </div>
                    ))}
                  </div>
                )}
                <ClientSites detail={detail} tech={tech} selectedId={selectedSiteId} onSelect={setSelectedSiteId} onChanged={refresh} openProject={openProject} />
              </div>
            )}

            {tab === "projects" && (
              <div className="rounded-2xl overflow-hidden" style={G.card}>
                {detail.projects.length === 0 ? <p className="text-[#8b949e] text-body p-5">No projects yet.</p> : detail.projects.map((p) => {
                  const badge = p.pipelineType === "project" ? projectStageBadge(p.projectStage || "planning") : stageBadge(p.stage);
                  const site = detail.siteRecords.find((x) => x.id === p.siteId);
                  return (
                    <button key={p.id} onClick={() => openProject(p.id)} className="w-full flex items-center justify-between gap-3 px-5 py-3 text-left cursor-pointer hover:bg-white/[0.04]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                      <div className="min-w-0">
                        <p className="text-white text-[14px] font-bold truncate flex items-center gap-2">{p.name}<DemoChip show={!!p.isDemo} /></p>
                        <p className="text-[#8b949e] text-meta truncate">{p.pipelineType === "project" ? "Projects" : "Sales"}{site ? ` · ${site.name}` : p.location ? ` · ${p.location}` : ""}{p.assigneeName ? ` · ${p.assigneeName}` : ""}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {!tech && p.value != null && p.value > 0 && <span className="text-[#8b949e] text-meta font-bold">{fmt(p.value)}</span>}
                        <span className={clsx("text-meta font-extrabold px-2 py-0.5 rounded-full", badge.cls)}>{badge.label}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-[#8b949e]" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {tab === "users" && !tech && <ClientPortalUsers key={detail.id} clientId={detail.id} clientName={detail.name} linked={!!detail.camsLinked} onLink={() => setView("cams")} />}

            {tab === "activity" && (
              <div className="rounded-2xl overflow-hidden" style={G.card}>
                <p className="px-5 py-3 text-white text-[15px] font-extrabold flex items-center gap-1.5" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}><Activity className="w-4 h-4 text-[#8b949e]" /> Recent activity</p>
                {detail.activity.length === 0 ? <p className="text-[#8b949e] text-body p-5">No activity yet.</p> : detail.activity.map((a) => (
                  <button key={`${a.kind}-${a.id}`} onClick={() => openProject(a.projectId)} className="w-full flex items-start gap-3 px-5 py-2.5 text-left cursor-pointer hover:bg-white/[0.04]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                    {a.kind === "task" ? <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" /> : <History className="w-4 h-4 text-blue-400 flex-shrink-0 mt-0.5" />}
                    <div className="min-w-0 flex-1">
                      <p className="text-white text-body font-bold truncate">{a.title}{a.details && <span className="text-[#8b949e] font-normal"> · {a.details}</span>}</p>
                      <p className="text-[#8b949e] text-meta truncate"><span className="text-blue-300">{a.projectName}</span>{a.user ? ` · ${a.user}` : ""}</p>
                    </div>
                    <span className="text-[#8b949e] text-meta flex-shrink-0">{fmtDateFull(a.at)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
