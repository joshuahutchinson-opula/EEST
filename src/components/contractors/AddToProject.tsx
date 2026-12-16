import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Loader2, Plus, Search, Trash2, X } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../../api";
import { G, TEAM_ALPHABETICAL } from "../../lib/constants";
import { fmtDay } from "../../lib/utils";
import { ClientLogo } from "../ClientLogo";
import { Overlay } from "../Procurement";
import type { ContractorCompany, ContractorProjectWork, Project, ProjectWorkOptions } from "../../types";
import { emptyWork, useActiveProjects } from "./projectWork";

// "Add to a project" (EEST-028), admins only: find an active project, tick whole zones from its
// Install Tracker and the device types in them, add a few tasks and the dates the company is on
// site. Several projects can be added, each as a card. Used in Add a contractor (step 3), on a
// project's Subcontractors tab and on a contractor company. No money anywhere.

const STAGE_LABEL: Record<string, string> = { planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning" };
const TYPE_LABEL: Record<string, string> = { camera: "Cameras", access: "Access control", nvr: "Recorders (NVR)", door: "Door parts", panel: "Panels", power: "Power", server: "Servers", intercom: "Intercoms", software: "Software" };
const typeLabel = (t: string) => TYPE_LABEL[t] ?? t.charAt(0).toUpperCase() + t.slice(1);
const selectStyle = { ...G.input, background: "#0d1117", color: "#e6edf3", colorScheme: "dark" as const };
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;

function datesOf(p: Project): string {
  const start = p.installStart ? fmtDay(p.installStart, { year: true }) : null;
  const due = p.dueDate ? fmtDay(p.dueDate, { year: true }) : null;
  return [start && `Starts ${start}`, due && due !== "—" && `Due ${due}`].filter(Boolean).join(" · ");
}

function ProjectLine({ p }: { p: Project }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="w-8 flex-shrink-0 flex justify-center"><ClientLogo clientId={p.clientId} kind="icon" height={20} maxWidth={32} /></span>
      <div className="min-w-0">
        <p className="text-white text-body font-bold truncate">{p.name}<span className="text-[#8b949e] font-normal"> · {p.client}</span></p>
        <p className="text-[#8b949e] text-meta truncate">{STAGE_LABEL[String(p.projectStage ?? "planning")] ?? String(p.projectStage ?? "")}{datesOf(p) && ` · ${datesOf(p)}`}</p>
      </div>
    </div>
  );
}

// What the ticks add up to on one project.
function countFor(opts: ProjectWorkOptions | undefined, w: ContractorProjectWork) {
  let free = 0, mine = 0, other = 0;
  for (const z of opts?.zones ?? []) if (w.zoneIds.includes(z.id)) for (const t of z.types) if (w.types.includes(t.type)) { free += t.free; mine += t.mine; other += t.other; }
  return { free, mine, other };
}

function WorkCard({ w, project, companyName, companyId, open, onToggle, onChange, onRemove, fixed }: {
  w: ContractorProjectWork; project?: Project; companyName: string; companyId: string | null; open: boolean; onToggle: () => void;
  onChange: (w: ContractorProjectWork) => void; onRemove: () => void; fixed?: boolean;
}) {
  const [opts, setOpts] = useState<ProjectWorkOptions | undefined>();
  useEffect(() => {
    let live = true;
    API.externalAccess.projectWork(w.projectId, companyId).then((o) => {
      if (!live) return;
      setOpts(o);
      // A company already on the project: its on-site dates start as they are.
      if (o.linked && !w.onSiteStart && !w.onSiteFinish && (o.onSiteStart || o.onSiteFinish)) onChange({ ...w, onSiteStart: o.onSiteStart, onSiteFinish: o.onSiteFinish });
    }).catch((e) => toast.error(errText(e, "Couldn't load the project's zones")));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.projectId, companyId]);
  const zones = useMemo(() => opts?.zones ?? [], [opts]);
  // Device types in the ticked zones, with what each adds up to.
  const types = useMemo(() => {
    const m = new Map<string, { free: number; mine: number; other: number }>();
    for (const z of zones) if (w.zoneIds.includes(z.id)) for (const t of z.types) {
      const c = m.get(t.type) ?? { free: 0, mine: 0, other: 0 };
      m.set(t.type, { free: c.free + t.free, mine: c.mine + t.mine, other: c.other + t.other });
    }
    return [...m.entries()].sort((a, b) => typeLabel(a[0]).localeCompare(typeLabel(b[0])));
  }, [zones, w.zoneIds]);
  const n = countFor(opts, w);
  const toggleZone = (id: string, on: boolean) => {
    const zoneIds = on ? [...w.zoneIds, id] : w.zoneIds.filter((x) => x !== id);
    // A type no ticked zone has any more is dropped.
    const left = new Set(zones.filter((z) => zoneIds.includes(z.id)).flatMap((z) => z.types.map((t) => t.type)));
    onChange({ ...w, zoneIds, types: w.types.filter((t) => left.has(t)) });
  };
  const setTask = (i: number, patch: Partial<ContractorProjectWork["tasks"][number]>) => onChange({ ...w, tasks: w.tasks.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const summary = [
    w.zoneIds.length ? `${w.zoneIds.length} zone${w.zoneIds.length === 1 ? "" : "s"}` : "No zones",
    w.types.length ? w.types.map(typeLabel).join(", ") : null,
    opts ? `${n.free} device${n.free === 1 ? "" : "s"}` : null,
    w.tasks.filter((t) => t.title.trim()).length ? `${w.tasks.filter((t) => t.title.trim()).length} task${w.tasks.filter((t) => t.title.trim()).length === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <div className="rounded-xl" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div className="flex items-center gap-2 px-3 py-2">
        <button onClick={onToggle} className="flex-1 min-w-0 text-left cursor-pointer">
          {project ? <ProjectLine p={project} /> : <p className="text-white text-body font-bold">{opts?.projectName ?? "Project"}</p>}
          {!open && <p className="text-[#c9d1d9] text-meta mt-0.5 pl-10">{summary}</p>}
        </button>
        <button onClick={onToggle} title={open ? "Close" : "Edit"} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}>{open ? <ChevronUp className="w-3.5 h-3.5 text-[#8b949e]" /> : <ChevronDown className="w-3.5 h-3.5 text-[#8b949e]" />}</button>
        {!fixed && <button onClick={onRemove} title="Remove this project" className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-rose-500/10"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>}
      </div>
      {open && (
        <div className="px-3 pb-3 space-y-3" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          {!opts ? <p className="text-[#8b949e] text-meta pt-2 flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Loading the Install Tracker…</p> : <>
            <div className="pt-2">
              <p className="text-[#a3acb9] text-meta font-bold mb-1">Zones</p>
              {zones.length === 0 ? <p className="text-[#8b949e] text-meta">This project has no zones in its Install Tracker yet. Add tasks or dates, or assign devices later.</p> : (
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {zones.map((z) => (
                    <label key={z.id} className="flex items-center gap-1.5 text-body text-[#c9d1d9] cursor-pointer"><input type="checkbox" checked={w.zoneIds.includes(z.id)} onChange={(e) => toggleZone(z.id, e.target.checked)} className="accent-blue-500 cursor-pointer" />{z.name}<span className="text-[#8b949e] text-meta">({z.types.reduce((s, t) => s + t.total, 0)})</span></label>
                  ))}
                </div>
              )}
            </div>
            {w.zoneIds.length > 0 && (
              <div>
                <p className="text-[#a3acb9] text-meta font-bold mb-1">Device types in those zones</p>
                {types.length === 0 ? <p className="text-[#8b949e] text-meta">No devices in those zones yet.</p> : (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {types.map(([t, c]) => (
                      <label key={t} className="flex items-center gap-1.5 text-body text-[#c9d1d9] cursor-pointer"><input type="checkbox" checked={w.types.includes(t)} onChange={(e) => onChange({ ...w, types: e.target.checked ? [...w.types, t] : w.types.filter((x) => x !== t) })} className="accent-blue-500 cursor-pointer" />{typeLabel(t)}<span className="text-[#8b949e] text-meta">({c.free + c.mine + c.other})</span></label>
                    ))}
                  </div>
                )}
                <p className="text-meta mt-1.5">
                  <span className="text-emerald-300 font-bold">{n.free} device{n.free === 1 ? "" : "s"} will be assigned to {companyName || "the company"}.</span>
                  {n.mine > 0 && <span className="text-[#8b949e]"> {n.mine} already theirs.</span>}
                  {n.other > 0 && <span className="text-amber-300"> {n.other} already with another contractor (left as they are).</span>}
                </p>
              </div>
            )}
            <div>
              <p className="text-[#a3acb9] text-meta font-bold mb-1">Tasks <span className="font-normal text-[#8b949e]">(optional, assigned to the company)</span></p>
              <div className="space-y-1.5">
                {w.tasks.map((t, i) => (
                  <div key={i} className="grid grid-cols-[1fr_130px_150px_28px] gap-1.5">
                    <input value={t.title} onChange={(e) => setTask(i, { title: e.target.value })} placeholder="Task" aria-label="Task title" className="h-8 rounded-lg px-2 text-body text-white" style={G.input} />
                    <input type="date" value={t.dueDate ?? ""} onChange={(e) => setTask(i, { dueDate: e.target.value || null })} aria-label="Due date" className="h-8 rounded-lg px-2 text-meta" style={selectStyle} />
                    <select value={t.assignee ?? ""} onChange={(e) => setTask(i, { assignee: e.target.value || null })} aria-label="Also assigned to" title="Also assigned to someone at E-Tech (optional)" className="h-8 rounded-lg px-1 text-meta" style={selectStyle}>
                      <option value="">No E-Tech person</option>{TEAM_ALPHABETICAL.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
                    </select>
                    <button onClick={() => onChange({ ...w, tasks: w.tasks.filter((_, j) => j !== i) })} aria-label="Remove task" className="h-8 rounded-lg flex items-center justify-center cursor-pointer hover:bg-rose-500/10"><X className="w-3.5 h-3.5 text-rose-400" /></button>
                  </div>
                ))}
              </div>
              <button onClick={() => onChange({ ...w, tasks: [...w.tasks, { title: "", dueDate: null, assignee: null }] })} className="mt-1 text-meta font-bold text-blue-400 cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add a task</button>
            </div>
            <div>
              <p className="text-[#a3acb9] text-meta font-bold mb-1">On site <span className="font-normal text-[#8b949e]">(optional, shown in their portal)</span></p>
              <div className="flex flex-wrap items-center gap-2 text-meta text-[#8b949e]">
                <label className="flex items-center gap-1.5">Start<input type="date" value={w.onSiteStart ?? ""} onChange={(e) => onChange({ ...w, onSiteStart: e.target.value || null })} className="h-8 rounded-lg px-2 text-meta" style={selectStyle} /></label>
                <label className="flex items-center gap-1.5">Finish<input type="date" value={w.onSiteFinish ?? ""} min={w.onSiteStart ?? undefined} onChange={(e) => onChange({ ...w, onSiteFinish: e.target.value || null })} className="h-8 rounded-lg px-2 text-meta" style={selectStyle} /></label>
              </div>
            </div>
          </>}
        </div>
      )}
    </div>
  );
}

// The picker: search for a project (unless one is fixed), then a card per project.
export function AddToProjectPicker({ companyName, companyId, value, onChange, projects, fixedProjectId }: {
  companyName: string; companyId: string | null; value: ContractorProjectWork[]; onChange: (v: ContractorProjectWork[]) => void; projects: Project[] | null; fixedProjectId?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(fixedProjectId ?? null);
  const byId = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p])), [projects]);
  const term = q.trim().toLowerCase();
  const results = (projects ?? []).filter((p) => !value.some((w) => w.projectId === p.id) && (!term || `${p.name} ${p.client} ${p.location}`.toLowerCase().includes(term))).slice(0, 8);
  const add = (p: Project) => { onChange([...value, emptyWork(p.id)]); setOpen(p.id); setQ(""); };
  return (
    <div className="space-y-2">
      {value.map((w) => (
        <WorkCard key={w.projectId} w={w} project={byId.get(w.projectId)} companyName={companyName} companyId={companyId} fixed={!!fixedProjectId}
          open={open === w.projectId} onToggle={() => setOpen(open === w.projectId ? null : w.projectId)}
          onChange={(nw) => onChange(value.map((x) => (x.projectId === nw.projectId ? nw : x)))} onRemove={() => onChange(value.filter((x) => x.projectId !== w.projectId))} />
      ))}
      {!fixedProjectId && (
        <div className="space-y-1">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8b949e] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={value.length ? "Add another project…" : "Search active projects by name or client"} aria-label="Search projects" className="w-full h-8 rounded-lg pl-8 pr-2 text-body text-white" style={G.input} />
          </div>
          {projects === null ? <p className="text-[#8b949e] text-meta">Loading projects…</p> : projects.length === 0 ? <p className="text-[#8b949e] text-meta">No active projects.</p> : (term || !value.length) && (
            results.length === 0 ? <p className="text-[#8b949e] text-meta">No matching active projects.</p> : (
              <div className="max-h-52 overflow-y-auto space-y-0.5 pr-1">
                {results.map((p) => <button key={p.id} onClick={() => add(p)} className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-white/[0.05] cursor-pointer"><ProjectLine p={p} /></button>)}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}

// The dialog on a contractor company ("Add to a project") or a project's Subcontractors tab ("Add a
// contractor to this project"): one is fixed, the other chosen. Saving links and assigns in one go.
export function AddToProjectDialog({ company, projectId, onClose, onSaved }: { company?: ContractorCompany; projectId?: string; onClose: () => void; onSaved: () => void }) {
  const projects = useActiveProjects();
  const [companies, setCompanies] = useState<ContractorCompany[] | null>(company ? [company] : null);
  const [companyId, setCompanyId] = useState(company?.id ?? "");
  const [work, setWork] = useState<ContractorProjectWork[]>(projectId ? [emptyWork(projectId)] : []);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!company) API.externalAccess.contractors().then((c) => setCompanies(c.filter((x) => !x.archived && !x.isDemo))).catch(() => setCompanies([])); }, [company]);
  const chosen = (companies ?? []).find((c) => c.id === companyId);
  const projectInactive = !!projectId && projects !== null && !projects.some((p) => p.id === projectId);
  const save = async () => {
    if (!chosen) return;
    const clean = work.map((w) => ({ ...w, tasks: w.tasks.filter((t) => t.title.trim()) }));
    setBusy(true);
    try {
      const { results } = await API.externalAccess.addWork(chosen.id, clean);
      const devices = results.reduce((s, r) => s + r.devices, 0), tasks = results.reduce((s, r) => s + r.tasks, 0);
      toast.success(`${chosen.name} added to ${results.length === 1 ? results[0].projectName : `${results.length} projects`}: ${devices} device${devices === 1 ? "" : "s"}, ${tasks} task${tasks === 1 ? "" : "s"}`);
      onSaved();
    } catch (e) { toast.error(errText(e, "Failed to save")); setBusy(false); }
  };
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center justify-between"><p className="text-white text-[17px] font-extrabold">{projectId ? "Add a contractor to this project" : `Add ${company?.name ?? "the contractor"} to a project`}</p><button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer" aria-label="Close"><X className="w-4 h-4 text-[#8b949e]" /></button></div>
      {!company && (
        <label className="block text-[#a3acb9] text-meta font-bold">Contractor company
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className="mt-1 w-full h-9 rounded-lg px-2 text-body" style={selectStyle}>
            <option value="">{companies === null ? "Loading…" : companies.length ? "Choose a company" : "No contractor companies yet (add one under Clients › Contractors)"}</option>
            {(companies ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.trade ? ` · ${c.trade}` : ""}</option>)}
          </select>
        </label>
      )}
      {projectInactive ? <p className="text-amber-300 text-body">Contractors can be added to active projects only (not support, complete or demo).</p>
        : (company || chosen) && <AddToProjectPicker key={companyId} companyName={chosen?.name ?? ""} companyId={companyId || null} value={work} onChange={setWork} projects={projects} fixedProjectId={projectId} />}
      <p className="text-[#8b949e] text-meta">Saving links the company to each project and assigns these devices and tasks to it at once; its people see them in the portal (never any prices). Devices can still be assigned one by one on the project.</p>
      <div className="flex gap-2 pt-1">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={busy || !chosen || !work.length || projectInactive} className={clsx("flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5")} style={{ background: "#3b82f6" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Save</button>
      </div>
    </Overlay>
  );
}
