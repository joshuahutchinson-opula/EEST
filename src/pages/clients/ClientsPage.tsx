import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setUrl } from "../../lib/router";
import { toast } from "sonner";
import { Activity, AlertTriangle, Archive, ArchiveRestore, Briefcase, Building2, CheckCircle2, ChevronRight, Cpu, DollarSign, FolderKanban, History, LifeBuoy, Link2, MoreHorizontal, Pencil, Plus, Search, TrendingUp, Users } from "lucide-react";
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
import type { CamsClientDevices, ClientDetail, ClientSummary, NewProjectPrefill, Page, PipelineType, TutorialStep } from "../../types";
import { apiErrorText, ClientFormModal } from "./ClientModals";
import { ClientSites } from "./ClientSites";
import { themed } from "../../lib/contrast";

type SortKey = "name" | "activity" | "value";
type DetailTab = "overview" | "projects" | "activity" | "users";
const SORT_KEY = "clients_sort";

export const CLIENTS_STEPS: TutorialStep[] = [
  { target: "clients-list", title: "Your Clients", description: "Only businesses linked to CAMS are clients (others are leads on their deals). Search by name or code and sort by name, last activity or open value. Each row shows whether the client is linked to CAMS and on a Maintenance SLA. Archived clients are under More." },
  { target: "client-header", title: "A Client's Page", description: "The header shows the CAMS link and, when the client has one, its Maintenance SLA. Edit changes the name, code, contacts (tick who receives approval requests for change orders) and the Maintenance SLA (start and end dates and visits per year, which CAMS uses for the client's service dates). Archive is under More." },
  { target: "client-tabs", title: "Overview, Projects, Activity, Portal users", description: "Overview has the contacts and sites (each shows whether it's in CAMS), Projects lists every project and deal for the client, and Activity shows what happened recently. Clients follow their work in CAMS, their portal: Portal users (admins) is where you invite the client's people to CAMS, pick a client user's sites, disable, reset or remove them." },
];

// Client records (EEST-010): the list (sortable; CAMS-linked clients only) and a client's page with
// summary numbers and three tabs: Overview (contacts, sites), Projects and Activity. Admins add,
// edit and archive clients. Clients use CAMS as their portal, so there's no portal access
// here. Tech sees clients they have a project with, without values or contacts.
export function ClientsPage({ navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  const { fmt } = useCurrency();
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>(() => { const s = localStorage.getItem(SORT_KEY); return s === "activity" || s === "value" ? s : "name"; });
  const [showArchived, setShowArchived] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem("active_client_id"));
  const [detail, setDetail] = useState<ClientDetail | null>(null);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  // A link from CAMS (/clients/<id>?tab=users) opens Portal users (INT-8).
  const [tab, setTab] = useState<DetailTab>(() => { const t = localStorage.getItem("client_tab"); localStorage.removeItem("client_tab"); return t === "users" && !tech ? "users" : "overview"; });
  const [form, setForm] = useState<"add" | "edit" | null>(null);
  const [listMenu, setListMenu] = useState(false);
  const [clientMenu, setClientMenu] = useState(false);
  const [unmatched, setUnmatched] = useState(0);
  // Clients, the contractor companies (admins, F25), or everything CAMS (admins, F26/INT-1).
  // The details column (scrolls on its own on desktop): back to the top for each client picked.
  const detailScroll = useRef<HTMLDivElement>(null);
  useEffect(() => { detailScroll.current?.scrollTo({ top: 0 }); }, [selectedId]);
  const [view, setView] = useState<"clients" | "contractors" | "cams">(() => { const v = localStorage.getItem("clients_view"); return v === "contractors" || v === "cams" ? v : "clients"; });
  useEffect(() => { localStorage.setItem("clients_view", view); }, [view]);
  useAutoTutorial("clients", CLIENTS_STEPS, view === "clients" && !!detail);

  useEffect(() => { localStorage.setItem(SORT_KEY, sort); }, [sort]);
  useEffect(() => {
    const onChange = () => setSelectedId(localStorage.getItem("active_client_id"));
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  useEffect(() => { if (!tech) API.cams.unmatched().then((r) => setUnmatched(r.length)).catch(() => setUnmatched(0)); }, [tech, view]);
  const loadList = useCallback(() => API.clients.list({ archived: showArchived }).then(setClients).catch(() => toast.error("Failed to load clients")).finally(() => setLoading(false)), [showArchived]);
  useEffect(() => { loadList(); }, [loadList]);
  const loadDetail = useCallback((id: string) => API.clients.get(id).then(setDetail).catch(() => { setDetail(null); setSelectedId(null); localStorage.removeItem("active_client_id"); }), []);
  // INT-27: the client's devices in CAMS (the Installed devices tile and Sites), read on each load.
  const [camsDevices, setCamsDevices] = useState<CamsClientDevices>({ state: "loading", sites: {}, unsited: [], total: null });
  useEffect(() => {
    if (!detail || tech) return;
    let live = true;
    setCamsDevices({ state: "loading", sites: {}, unsited: [], total: null });
    API.clients.camsDevices(detail.id)
      .then((r) => { if (live) setCamsDevices(r.linked ? { state: "ok", camsUrl: r.camsUrl, sites: r.sites, unsited: r.unsited, total: r.total, offline: r.offline } : { state: "unlinked", sites: {}, unsited: [], total: null }); })
      .catch(() => { if (live) setCamsDevices({ state: "error", sites: {}, unsited: [], total: null }); });
    return () => { live = false; };
  }, [detail, tech]);
  useEffect(() => {
    // Each client has its own address, /clients/<id> (EEST-004).
    if (!selectedId) { setDetail(null); localStorage.removeItem("active_client_id"); setUrl("/clients"); return; }
    localStorage.setItem("active_client_id", selectedId);
    setUrl(`/clients/${selectedId}`);
    setSelectedSiteId(null); setClientMenu(false);
    loadDetail(selectedId);
    // INT-27: the client's sites are brought in step with CAMS in the background; the page doesn't
    // wait, and reloads when anything changed.
    if (!tech) { const id = selectedId; API.clients.syncSites(id).then((r) => { if (r.changed) loadDetail(id); }).catch(() => {}); }
  }, [selectedId, loadDetail, tech]);

  const shown = useMemo(() => {
    // Only CAMS-linked clients, always (a client just added stays in view while it links).
    const list = clients.filter((c) => (c.camsLinked || c.id === selectedId) && clientMatches(c, search));
    const byName = (a: ClientSummary, b: ClientSummary) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (sort === "activity") return [...list].sort((a, b) => (b.lastActivity || "").localeCompare(a.lastActivity || "") || byName(a, b));
    if (sort === "value" && !tech) return [...list].sort((a, b) => (b.openDealValue || 0) - (a.openDealValue || 0) || byName(a, b));
    return [...list].sort(byName);
  }, [clients, search, selectedId, sort, tech]);

  const openProject = (id: string) => { localStorage.setItem("active_project_id", id); navigate("project-detail"); };
  const newProject = (pipelineType: PipelineType) => {
    if (!detail) return;
    const prefill: NewProjectPrefill = { pipelineType, clientId: detail.id, clientName: detail.name, siteId: selectedSiteId ?? undefined };
    localStorage.setItem(NEW_PROJECT_PREFILL_KEY, JSON.stringify(prefill));
    if (!tech) localStorage.setItem("pipeline_type", pipelineType);
    navigate("pipeline");
  };
  const refresh = () => { loadList(); if (detail) loadDetail(detail.id); };

  const dayText = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const slaSummary = (c: ClientSummary) => {
    const sla = c.sla;
    if (!sla?.on) return null;
    if (!sla.running) return sla.end ? `Maintenance SLA ended ${dayText(sla.end)}` : "Maintenance SLA";
    const every = 12 / sla.visitsPerYear;
    return `Maintenance SLA${sla.end ? ` until ${dayText(sla.end)}` : ""} · every ${every === 1 ? "month" : `${every} months`}`;
  };
  const setArchived = async (archived: boolean) => {
    if (!detail) return;
    try { await API.clients.update(detail.id, { archived }); refresh(); toast.success(archived ? "Client archived" : "Client restored"); }
    catch (err) { toast.error(apiErrorText(err, "Failed to update client")); }
  };


  const btn = "flex items-center gap-1.5 h-8 px-3 rounded-lg text-body font-bold cursor-pointer";
  const menuBox = "absolute right-0 top-full mt-1 z-50 w-56 rounded-xl overflow-hidden py-1";
  const menuStyle = { background: "var(--color-canvas)", border: "1px solid rgba(var(--ink),0.12)" };
  const menuItem = (label: React.ReactNode, onClick: () => void, close: () => void) => (
    <button onClick={() => { close(); onClick(); }} className="w-full flex items-center gap-2 text-left px-3 py-2 text-body text-fg-2 hover:bg-ink/[0.06] cursor-pointer">{label}</button>
  );
  const s = detail?.summary;
  const cards = s ? [
    { label: "Active projects", value: String(s.activeProjects), icon: FolderKanban, color: "var(--color-c-violet-500)" },
    ...(!tech ? [
      { label: "Won value", value: fmt(s.wonValue ?? 0, true), icon: DollarSign, color: "var(--color-c-emerald-500)" },
      { label: "Open pipeline", value: fmt(s.openPipeline ?? 0, true), icon: TrendingUp, color: "var(--color-c-blue-500)" },
    ] : []),
    { label: "Open support tasks", value: String(s.openSupportTasks), icon: LifeBuoy, color: "var(--color-c-amber-500)" },
    // INT-27: every device CAMS has for the client (all types, all sites).
    { label: "Installed devices", value: camsDevices.state === "ok" && camsDevices.total != null ? String(camsDevices.total) : camsDevices.state === "loading" ? "…" : "–", icon: Cpu, color: "var(--color-c-cyan-500)",
      note: camsDevices.state === "error" ? "Couldn't load from CAMS" : camsDevices.state === "unlinked" ? "Not linked to CAMS" : undefined,
      // Devices CAMS shows as Offline, when there are any.
      extra: camsDevices.state === "ok" && camsDevices.offline ? `${camsDevices.offline} offline` : undefined },
  ] : [];

  const viewToggle = !tech && (
    <div className="flex h-8 rounded-xl overflow-hidden w-fit" style={G.btn}>
      {(["clients", "contractors", "cams"] as const).map((v) => (
        <button key={v} onClick={() => setView(v)} className={clsx("px-3 text-body font-bold cursor-pointer flex items-center gap-1.5", view === v ? "text-ink bg-ink/[0.10]" : "text-muted")}>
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
      <div className="space-y-3 lg:flex lg:flex-col lg:min-h-0" data-tour="clients-list">
        {viewToggle}
        <div className="flex items-center justify-between">
          <h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">Clients</h1>
          <div className="flex items-center gap-2">
            {!tech && <button onClick={() => setForm("add")} className="flex items-center gap-1 h-8 px-3 rounded-xl text-on-solid text-body font-bold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3.5 h-3.5" /> Add client</button>}
            {!tech && (
              <div className="relative">
                <button onClick={() => setListMenu((o) => !o)} className="flex items-center h-8 px-2 rounded-xl text-fg-2 hover:text-ink cursor-pointer" style={G.btn} aria-label="More"><MoreHorizontal className="w-4 h-4" /></button>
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
        <div className="flex items-center gap-2 h-9 px-3 rounded-xl" style={G.input}><Search className="w-3.5 h-3.5 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or code" className="flex-1 bg-transparent text-ink text-body focus:outline-none" /></div>
        <div className="flex items-center gap-3 flex-wrap text-meta">
          <label className="flex items-center gap-1.5 text-muted">Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-7 rounded-lg px-1.5 text-ink text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)" }}>
              <option value="name">Name</option>
              <option value="activity">Last activity</option>
              {!tech && <option value="value">Open value</option>}
            </select>
          </label>
          {showArchived && <span className="text-muted">Showing archived</span>}
        </div>
        <div className="rounded-2xl overflow-hidden lg:flex-1 lg:min-h-0 lg:overflow-y-auto" style={G.card}>
          {loading ? <div className="p-3 space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
            : shown.length === 0 ? <p className="text-muted text-body p-4 text-center">No clients</p>
            : shown.map((c) => (
              <button key={c.id} onClick={() => setSelectedId(c.id)} className={clsx("w-full px-4 py-2.5 text-left cursor-pointer hover:bg-ink/[0.04]", selectedId === c.id && "bg-ink/[0.06]")} style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className={clsx("text-[14px] font-bold truncate flex items-center gap-2 min-w-0", c.archived ? "text-muted" : "text-ink")}><ClientLogo clientId={c.id} kind="icon" height={20} maxWidth={40} /><span className="truncate">{clientLabel(c)}{c.archived && <span className="font-normal"> · archived</span>}</span></span>
                  <span className="flex items-center gap-1.5 flex-shrink-0">
                    <DemoChip show={!!c.isDemo} />
                    {c.camsLinked && <span className="text-meta font-bold px-1.5 rounded-full bg-cyan-500/15 text-cyan-300" title="Linked to CAMS">CAMS</span>}
                    {c.maintenanceSla && <span className="text-meta font-bold px-1.5 rounded-full bg-emerald-500/15 text-emerald-300" title="On a maintenance SLA">SLA</span>}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-muted text-meta min-w-0">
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
                <h2 className="text-ink text-[1.5rem] font-extrabold flex items-center gap-2 flex-wrap"><ClientLogo clientId={detail.id} kind="full" height={32} maxWidth={180} />{clientLabel(detail)}<DemoChip show={!!detail.isDemo} />{detail.archived && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full bg-ink/[0.08] text-muted">ARCHIVED</span>}</h2>
                {!tech && (
                  <div className="flex items-center gap-3 flex-wrap mt-1 text-meta">
                    {detail.camsLinked
                      ? <span className="flex items-center gap-1 text-cyan-300 font-bold"><Link2 className="w-3.5 h-3.5" /> Linked to CAMS</span>
                      : <span className="flex items-center gap-1 text-muted"><Link2 className="w-3.5 h-3.5" /> Not linked: <button onClick={() => setView("cams")} className="text-blue-400 font-bold cursor-pointer">Link</button></span>}
                    {/* INT-9: created in CAMS with only its code; or linked with no code (CAMS keeps its old name). */}
                    {detail.fullNameNeeded && <button onClick={() => setForm("edit")} className="flex items-center gap-1 text-amber-300 font-bold cursor-pointer hover:underline"><AlertTriangle className="w-3.5 h-3.5" /> Add the full name</button>}
                    {detail.camsLinked && !detail.code && <button onClick={() => setForm("edit")} className="flex items-center gap-1 text-amber-300 font-bold cursor-pointer hover:underline"><AlertTriangle className="w-3.5 h-3.5" /> Needs a code for CAMS</button>}
                    {/* EEST-048: read-only; the SLA is set in Edit client. Nothing when there's none. */}
                    {slaSummary(detail) && <span className={clsx("font-bold", detail.sla?.running ? "text-emerald-300" : "text-fg-2")} title="On a running maintenance SLA, CAMS Service Due books maintenance visits for this client at its visits per year. Otherwise it makes a sales lead.">{slaSummary(detail)}</span>}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {!tech && <button onClick={() => newProject("sales")} className={clsx(btn, "text-on-solid")} style={{ background: "var(--color-solid-blue)" }}><Briefcase className="w-3.5 h-3.5" /> New deal</button>}
                <button onClick={() => newProject("project")} className={clsx(btn, tech ? "text-on-solid" : "text-ink")} style={tech ? { background: "var(--color-solid-blue)" } : G.btn}><Plus className="w-3.5 h-3.5" /> New project</button>
                {!tech && <button onClick={() => setForm("edit")} className={clsx(btn, "text-ink")} style={G.btn}><Pencil className="w-3.5 h-3.5" /> Edit</button>}
                {!tech && (
                  <div className="relative">
                    <button onClick={() => setClientMenu((o) => !o)} className={clsx(btn, "text-fg-2")} style={G.btn}><MoreHorizontal className="w-4 h-4" /> More</button>
                    {clientMenu && (<>
                      <div className="fixed inset-0 z-40" onClick={() => setClientMenu(false)} />
                      <div className={menuBox} style={menuStyle}>
                        {menuItem(detail.archived ? <><ArchiveRestore className="w-3.5 h-3.5" /> Restore</> : <><Archive className="w-3.5 h-3.5" /> Archive</>, () => setArchived(!detail.archived), () => setClientMenu(false))}
                      </div>
                    </>)}
                  </div>
                )}
              </div>
            </div>
            {selectedSiteId && <p className="text-muted text-meta -mt-2">New deal / New project will use the site <b className="text-ink">{detail.siteRecords.find((x) => x.id === selectedSiteId)?.name}</b>.</p>}

            <div className={clsx("grid grid-cols-2 gap-2 md:gap-3", tech ? "md:grid-cols-3" : "md:grid-cols-5")}>
              {cards.map((c) => (
                <div key={c.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
                  <div className="flex items-center justify-between mb-2"><span className="text-muted text-label font-extrabold uppercase">{c.label}</span><div className="w-6 h-6 rounded-lg flex items-center justify-center" style={{ background: `color-mix(in srgb, ${c.color} 9.4%, transparent)` }}><c.icon className="w-3 h-3" style={{ color: themed(c.color) }} /></div></div>
                  <p className="text-ink text-xl md:text-2xl font-extrabold flex items-baseline gap-2 flex-wrap">{c.value}{"extra" in c && c.extra && <span className="text-rose-400 text-body font-bold">{c.extra}</span>}</p>
                  {"note" in c && c.note && <p className="text-amber-400 text-meta font-bold mt-0.5">{c.note}</p>}
                </div>
              ))}
            </div>

            <div data-tour="client-tabs" className="flex gap-1" style={{ borderBottom: "1px solid rgba(var(--ink),0.08)" }}>
              {TABS.map((t) => (
                <button key={t.id} onClick={() => setTab(t.id)} className={clsx("px-3 h-9 text-body font-bold cursor-pointer -mb-px", tab === t.id ? "text-ink border-b-2 border-blue-500" : "text-muted hover:text-ink")}>{t.label}</button>
              ))}
            </div>

            {tab === "overview" && (
              <div className={clsx("grid gap-4", !tech && "md:grid-cols-2")}>
                {!tech && (
                  <div className="rounded-2xl p-4 md:p-5" style={G.card}>
                    <p className="text-ink text-[15px] font-extrabold mb-3 flex items-center gap-1.5"><Users className="w-4 h-4 text-muted" /> Contacts</p>
                    {detail.contacts.length === 0 ? <p className="text-muted text-body">No contacts. Use Edit to add one.</p> : detail.contacts.map((c, i) => (
                      <div key={i} className="mb-2">
                        <p className="text-ink text-body font-bold flex items-center gap-2 flex-wrap">{c.name}{c.title ? <span className="text-muted font-normal"> · {c.title}</span> : null}{c.approver && <span className="text-meta font-bold px-1.5 rounded-full bg-blue-500/15 text-blue-300">Receives approval requests</span>}</p>
                        <ContactLinks email={c.email} phone={c.phone} />
                      </div>
                    ))}
                  </div>
                )}
                <ClientSites detail={detail} camsDevices={camsDevices} tech={tech} selectedId={selectedSiteId} onSelect={setSelectedSiteId} onChanged={refresh} openProject={openProject} />
              </div>
            )}

            {tab === "projects" && (
              <div className="rounded-2xl overflow-hidden" style={G.card}>
                {detail.projects.length === 0 ? <p className="text-muted text-body p-5">No projects yet.</p> : detail.projects.map((p) => {
                  const badge = p.pipelineType === "project" ? projectStageBadge(p.projectStage || "planning") : stageBadge(p.stage);
                  const site = detail.siteRecords.find((x) => x.id === p.siteId);
                  return (
                    <button key={p.id} onClick={() => openProject(p.id)} className="w-full flex items-center justify-between gap-3 px-5 py-3 text-left cursor-pointer hover:bg-ink/[0.04]" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
                      <div className="min-w-0">
                        <p className="text-ink text-[14px] font-bold truncate flex items-center gap-2">{p.name}<DemoChip show={!!p.isDemo} /></p>
                        <p className="text-muted text-meta truncate">{p.pipelineType === "project" ? "Projects" : "Sales"}{site ? ` · ${site.name}` : p.location ? ` · ${p.location}` : ""}{p.assigneeName ? ` · ${p.assigneeName}` : ""}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {!tech && p.value != null && p.value > 0 && <span className="text-muted text-meta font-bold">{fmt(p.value)}</span>}
                        <span className={clsx("text-meta font-extrabold px-2 py-0.5 rounded-full", badge.cls)}>{badge.label}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-muted" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {tab === "users" && !tech && <ClientPortalUsers key={detail.id} clientId={detail.id} clientName={detail.name} linked={!!detail.camsLinked} onLink={() => setView("cams")} />}

            {tab === "activity" && (
              <div className="rounded-2xl overflow-hidden" style={G.card}>
                <p className="px-5 py-3 text-ink text-[15px] font-extrabold flex items-center gap-1.5" style={{ borderBottom: "1px solid rgba(var(--ink),0.06)" }}><Activity className="w-4 h-4 text-muted" /> Recent activity</p>
                {detail.activity.length === 0 ? <p className="text-muted text-body p-5">No activity yet.</p> : detail.activity.map((a) => (
                  <button key={`${a.kind}-${a.id}`} onClick={() => openProject(a.projectId)} className="w-full flex items-start gap-3 px-5 py-2.5 text-left cursor-pointer hover:bg-ink/[0.04]" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
                    {a.kind === "task" ? <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" /> : <History className="w-4 h-4 text-blue-400 flex-shrink-0 mt-0.5" />}
                    <div className="min-w-0 flex-1">
                      <p className="text-ink text-body font-bold truncate">{a.title}{a.details && <span className="text-muted font-normal"> · {a.details}</span>}</p>
                      <p className="text-muted text-meta truncate"><span className="text-blue-300">{a.projectName}</span>{a.user ? ` · ${a.user}` : ""}</p>
                    </div>
                    <span className="text-muted text-meta flex-shrink-0">{fmtDateFull(a.at)}</span>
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
