import { useCallback, useEffect, useMemo, useState } from "react";
import { setUrl } from "../../lib/router";
import { toast } from "sonner";
import { Activity, Archive, ArchiveRestore, Briefcase, Building2, CheckCircle2, ChevronRight, Cpu, DollarSign, FolderKanban, GitMerge, History, LifeBuoy, Loader2, Plus, Search, Trash2, TrendingUp, Users } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { ContactLinks } from "../../components/ContactLinks";
import { EmptyState } from "../../components/EmptyState";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { DemoChip } from "../../components/DemoChip";
import { Skeleton } from "../../components/Skeleton";
import { ContractorCompaniesPanel, PortalAccessCard } from "./PortalAccess";
import { CamsRequestsPanel } from "./CamsRequests";
import { G } from "../../lib/constants";
import { isTechRole, useCurrency, useRole } from "../../lib/contexts";
import { clientLabel, clientMatches, fmtDateFull, NEW_PROJECT_PREFILL_KEY, projectStageBadge, stageBadge } from "../../lib/utils";
import type { ClientContact, ClientDetail, ClientSummary, NewProjectPrefill, Page, PipelineType } from "../../types";
import { AddClientModal, apiErrorText, MergeClientModal } from "./ClientModals";
import { ClientSites } from "./ClientSites";

type SortKey = "name" | "activity" | "value";
const SORT_KEY = "clients_sort";
const ACTIVE_ONLY_KEY = "clients_active_only";

// Client records: the list (sortable, "Active only" by default) and a client's page with summary
// numbers, contacts, sites, projects and recent activity. Admins add, edit, archive and merge
// clients; Tech sees clients they have a project with, without values or contacts.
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
  const [draft, setDraft] = useState<{ name: string; code: string; contacts: ClientContact[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  // Clients, or the contractor companies (admins, F25).
  // CAMS requests (F26): unmatched service requests and the CAMS import (admins).
  const [view, setView] = useState<"clients" | "contractors" | "cams">(() => { const v = localStorage.getItem("clients_view"); return v === "contractors" || v === "cams" ? v : "clients"; });
  useEffect(() => { localStorage.setItem("clients_view", view); }, [view]);

  useEffect(() => { localStorage.setItem(SORT_KEY, sort); }, [sort]);
  useEffect(() => { localStorage.setItem(ACTIVE_ONLY_KEY, String(activeOnly)); }, [activeOnly]);
  useEffect(() => {
    const onChange = () => setSelectedId(localStorage.getItem("active_client_id"));
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  const loadList = useCallback(() => API.clients.list({ archived: showArchived }).then(setClients).catch(() => toast.error("Failed to load clients")).finally(() => setLoading(false)), [showArchived]);
  useEffect(() => { loadList(); }, [loadList]);
  const loadDetail = useCallback((id: string) => API.clients.get(id).then(setDetail).catch(() => { setDetail(null); setSelectedId(null); localStorage.removeItem("active_client_id"); }), []);
  useEffect(() => {
    // Each client has its own address, /clients/<id> (EEST-004).
    if (!selectedId) { setDetail(null); localStorage.removeItem("active_client_id"); setUrl("/clients"); return; }
    localStorage.setItem("active_client_id", selectedId);
    setUrl(`/clients/${selectedId}`);
    setDraft(null); setSelectedSiteId(null);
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

  const save = async () => {
    if (!detail || !draft) return;
    setSaving(true);
    try {
      await API.clients.update(detail.id, { name: draft.name, code: draft.code, contacts: draft.contacts.filter((c) => c.name.trim()) });
      setDraft(null); refresh();
      toast.success("Client saved");
    } catch (err) { toast.error(apiErrorText(err, "Failed to save client")); }
    finally { setSaving(false); }
  };
  // INT-3: SLA clients get booked maintenance visits from CAMS Service Due; others get a lead.
  const setMaintenanceSla = async (maintenanceSla: boolean) => {
    if (!detail) return;
    try { await API.clients.update(detail.id, { maintenanceSla }); refresh(); toast.success(maintenanceSla ? "Maintenance SLA on" : "Maintenance SLA off"); }
    catch (err) { toast.error(apiErrorText(err, "Failed to update client")); }
  };
  const setArchived = async (archived: boolean) => {
    if (!detail) return;
    try { await API.clients.update(detail.id, { archived }); refresh(); toast.success(archived ? "Client archived" : "Client restored"); }
    catch (err) { toast.error(apiErrorText(err, "Failed to update client")); }
  };

  const input = "w-full h-8 rounded-lg px-2 text-body text-white";
  const btn = "flex items-center gap-1.5 h-8 px-3 rounded-lg text-body font-bold cursor-pointer";
  const s = detail?.summary;
  const cards = s ? [
    ...(!tech ? [
      { label: "Won value", value: fmt(s.wonValue ?? 0, true), icon: DollarSign, color: "#10b981" },
      { label: "Open pipeline", value: fmt(s.openPipeline ?? 0, true), icon: TrendingUp, color: "#3b82f6" },
    ] : []),
    { label: "Active projects", value: String(s.activeProjects), icon: FolderKanban, color: "#8b5cf6" },
    { label: "Installed devices", value: String(s.installedDevices), icon: Cpu, color: "#06b6d4" },
    { label: "Open support tasks", value: String(s.openSupportTasks), icon: LifeBuoy, color: "#f59e0b" },
  ] : [];

  const viewToggle = !tech && (
    <div className="flex h-8 rounded-xl overflow-hidden w-fit" style={G.btn}>
      {(["clients", "contractors", "cams"] as const).map((v) => <button key={v} onClick={() => setView(v)} className={clsx("px-3 text-body font-bold cursor-pointer", view === v ? "text-white bg-white/[0.10]" : "text-[#8b949e]")}>{v === "clients" ? "Clients" : v === "contractors" ? "Contractors" : "CAMS"}</button>)}
    </div>
  );
  if (!tech && view === "contractors") return <div><div className="px-3 md:px-5 pt-4">{viewToggle}</div><ContractorCompaniesPanel /></div>;
  if (!tech && view === "cams") return <div><div className="px-3 md:px-5 pt-4">{viewToggle}</div><CamsRequestsPanel /></div>;

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4">
      {showAdd && <AddClientModal onClose={() => setShowAdd(false)} onAdded={(c) => { setShowAdd(false); loadList(); setSelectedId(c.id); }} />}
      {showMerge && detail && <MergeClientModal client={detail} onClose={() => setShowMerge(false)} onMerged={() => { setShowMerge(false); refresh(); }} />}
      <div className="space-y-3">
        {viewToggle}
        <div className="flex items-center justify-between">
          <h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Clients</h1>
          <div className="flex items-center gap-2">
          {!tech && <button onClick={() => setShowAdd(true)} className="flex items-center gap-1 h-8 px-3 rounded-xl text-white text-body font-bold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3.5 h-3.5" /> Add client</button>}</div>
        </div>
        <div className="flex items-center gap-2 h-9 px-3 rounded-xl" style={G.input}><Search className="w-3.5 h-3.5 text-[#8b949e]" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or code" className="flex-1 bg-transparent text-white text-body focus:outline-none" /></div>
        <div className="flex items-center gap-3 flex-wrap text-meta">
          <label className="flex items-center gap-1.5 text-[#8b949e]">Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-7 rounded-lg px-1.5 text-white text-meta cursor-pointer" style={{ ...G.input, background: "#0d1117" }}>
              <option value="name">Name</option>
              <option value="activity">Last activity</option>
              {!tech && <option value="value">Open value</option>}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[#c9d1d9] cursor-pointer"><input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Active only</label>
          {!tech && <label className="flex items-center gap-1.5 text-[#c9d1d9] cursor-pointer"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>}
        </div>
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          {loading ? <div className="p-3 space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
            : shown.length === 0 ? <p className="text-[#8b949e] text-body p-4 text-center">{activeOnly ? "No active clients. Untick Active only to see all." : "No clients"}</p>
            : shown.map((c) => (
              <button key={c.id} onClick={() => setSelectedId(c.id)} className={clsx("w-full px-4 py-2.5 text-left cursor-pointer hover:bg-white/[0.04]", selectedId === c.id && "bg-white/[0.06]")} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className={clsx("text-[14px] font-bold truncate", c.archived ? "text-[#8b949e]" : "text-white")}>{clientLabel(c)}{c.archived && <span className="font-normal"> · archived</span>}</span>
                  <DemoChip show={!!c.isDemo} />
                  {!tech && (c.openDealValue ?? 0) > 0 && <span className="text-emerald-400 text-meta font-bold flex-shrink-0">{fmt(c.openDealValue ?? 0, true)} open</span>}
                </div>
                <div className="flex items-center gap-1.5 text-[#8b949e] text-meta min-w-0">
                  <span className="flex-shrink-0">{c.activeProjects} active</span>
                  <span>·</span>
                  <span className="flex-shrink-0">{c.lastActivity ? fmtDateFull(c.lastActivity) : "No activity"}</span>
                  {!tech && c.mainContact && <><span>·</span><span className="truncate">{c.mainContact.name}</span></>}
                </div>
              </button>
            ))}
        </div>
      </div>

      <div>
        {!detail ? (
          <div className="rounded-2xl p-8" style={G.card}><EmptyState icon={Building2} title="Select a client" description="Pick a client to see its numbers, contacts, sites and every project." /></div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              {draft ? (
                <div className="flex-1 grid grid-cols-[1fr_110px] gap-2">
                  <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Name" className="h-10 rounded-lg px-3 text-[18px] font-extrabold text-white" style={G.input} />
                  <input value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })} placeholder="Code" className="h-10 rounded-lg px-3 text-[16px] font-extrabold text-white" style={G.input} />
                </div>
              ) : (
                <h2 className="text-white text-[1.5rem] font-extrabold flex items-center gap-2 flex-wrap">{clientLabel(detail)}<DemoChip show={!!detail.isDemo} />{detail.archived && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full bg-white/[0.08] text-[#8b949e]">ARCHIVED</span>}</h2>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                {draft ? (<>
                  <button onClick={() => setDraft(null)} className={clsx(btn, "text-[#8b949e]")} style={G.btn}>Cancel</button>
                  <button onClick={save} disabled={saving || !draft.name.trim()} className={clsx(btn, "text-white disabled:opacity-50")} style={{ background: "#3b82f6" }}>{saving && <Loader2 className="w-3 h-3 animate-spin" />}Save</button>
                </>) : (<>
                  {!tech && <button onClick={() => newProject("sales")} className={clsx(btn, "text-white")} style={{ background: "#3b82f6" }}><Briefcase className="w-3.5 h-3.5" /> New deal</button>}
                  <button onClick={() => newProject("project")} className={clsx(btn, "text-white")} style={tech ? { background: "#3b82f6" } : G.btn}><Plus className="w-3.5 h-3.5" /> New project</button>
                  {!tech && <button onClick={() => setDraft({ name: detail.name, code: detail.code || "", contacts: detail.contacts })} className={clsx(btn, "text-white")} style={G.btn}>Edit</button>}
                  {!tech && <button onClick={() => setShowMerge(true)} className={clsx(btn, "text-white")} style={G.btn} title="Fold a duplicate client into this one"><GitMerge className="w-3.5 h-3.5" /> Merge</button>}
                  {!tech && <button onClick={() => setArchived(!detail.archived)} className={clsx(btn, "text-[#8b949e]")} style={G.btn}>{detail.archived ? <><ArchiveRestore className="w-3.5 h-3.5" /> Restore</> : <><Archive className="w-3.5 h-3.5" /> Archive</>}</button>}
                  {!tech && <label className="flex items-center gap-1.5 text-meta text-[#c9d1d9] cursor-pointer" title="On a maintenance SLA, CAMS Service Due books maintenance visits for this client. Otherwise it makes a sales lead."><input type="checkbox" checked={!!detail.maintenanceSla} onChange={(e) => setMaintenanceSla(e.target.checked)} /> Maintenance SLA</label>}
                </>)}
              </div>
            </div>
            {selectedSiteId && !draft && <p className="text-[#8b949e] text-meta -mt-2">New deal / New project will use the site <b className="text-white">{detail.siteRecords.find((x) => x.id === selectedSiteId)?.name}</b>.</p>}

            <div className={clsx("grid grid-cols-2 gap-2 md:gap-3", tech ? "md:grid-cols-3" : "md:grid-cols-5")}>
              {cards.map((c) => (
                <div key={c.label} className="rounded-2xl p-3 md:p-4" style={G.card}>
                  <div className="flex items-center justify-between mb-2"><span className="text-[#8b949e] text-label font-extrabold uppercase">{c.label}</span><div className="w-6 h-6 rounded-lg flex items-center justify-center" style={{ background: `${c.color}18` }}><c.icon className="w-3 h-3" style={{ color: c.color }} /></div></div>
                  <p className="text-white text-xl md:text-2xl font-extrabold">{c.value}</p>
                </div>
              ))}
            </div>

            <div className={clsx("grid gap-4", !tech && "md:grid-cols-2")}>
              {!tech && (
                <div className="rounded-2xl p-4 md:p-5" style={G.card}>
                  <p className="text-white text-[15px] font-extrabold mb-3 flex items-center gap-1.5"><Users className="w-4 h-4 text-[#8b949e]" /> Contacts</p>
                  {draft ? (
                    <div className="space-y-2">
                      {draft.contacts.map((c, i) => (
                        <div key={i} className="grid grid-cols-2 gap-1.5 p-2 rounded-lg" style={{ background: "rgba(255,255,255,0.03)" }}>
                          {(["name", "title", "email", "phone"] as const).map((k) => <input key={k} value={c[k] || ""} placeholder={k[0].toUpperCase() + k.slice(1)} onChange={(e) => setDraft({ ...draft, contacts: draft.contacts.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) })} className={input} style={G.input} />)}
                          <button onClick={() => setDraft({ ...draft, contacts: draft.contacts.filter((_, j) => j !== i) })} className="col-span-2 text-left text-rose-400 text-meta cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Remove</button>
                        </div>
                      ))}
                      <button onClick={() => setDraft({ ...draft, contacts: [...draft.contacts, { name: "", title: "", email: "", phone: "" }] })} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add contact</button>
                    </div>
                  ) : detail.contacts.length === 0 ? <p className="text-[#8b949e] text-body">No contacts</p> : detail.contacts.map((c, i) => (
                    <div key={i} className="mb-2"><p className="text-white text-body font-bold">{c.name}{c.title ? <span className="text-[#8b949e] font-normal"> · {c.title}</span> : null}</p><ContactLinks email={c.email} phone={c.phone} /></div>
                  ))}
                </div>
              )}
              <ClientSites detail={detail} tech={tech} selectedId={selectedSiteId} onSelect={setSelectedSiteId} onChanged={refresh} openProject={openProject} />
            </div>
            {!tech && <PortalAccessCard key={detail.id} kind="clients" id={detail.id} />}

            <div className="rounded-2xl overflow-hidden" style={G.card}>
              <p className="px-5 py-3 text-white text-[15px] font-extrabold" style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>Projects ({detail.projects.length})</p>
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
          </div>
        )}
      </div>
    </div>
  );
}
