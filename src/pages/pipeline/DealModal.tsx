import { useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { Building2, ExternalLink, FileText, Link2, ListTodo, Mail, Package, Paperclip, Pencil, Phone, Save, StickyNote, Trash2, Users, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { DocumentList } from "../../components/DocumentList";
import { TaskList } from "../../components/TaskList";
import { G, leadSourceStyle, SUPPORT_TYPE_LABELS } from "../../lib/constants";
import { isTechRole, useCurrency, useRole, useWorkbookEnabled } from "../../lib/contexts";
import { fmtDay, getDeduplicatedTeam, projectStageBadge } from "../../lib/utils";
import { WorkbookSynthesisPreview } from "./WorkbookSynthesisPreview";
import { ClientContactsOffer, ClientPicker } from "../../components/ClientPicker";
import { SUPPORT_TYPES } from "./shared";
import { MONTHS } from "../../../server/src/lib/forecastMath";
import type { ClientSummary, Column, Page, PipelineType, Project, ProjectColumn, SupportType } from "../../types";
import { solidFill, themed } from "../../lib/contrast";

export function DealModal({ project, column, onClose, navigate, onUpdate, onDelete, pipelineType }: { project: Project; column: Column | ProjectColumn; onClose: () => void; navigate: (p: Page) => void; onUpdate: (p: Project, changes: Partial<Project>) => void; onDelete: (id: string) => void; pipelineType: PipelineType }) {
  const [activeTab, setActiveTab] = useState("info");
  const { fmt } = useCurrency();
  const tech = isTechRole(useRole());
  const workbookEnabled = useWorkbookEnabled();
  const [editing, setEditing] = useState(false);
  // A lead (no client record): "Link to client" attaches this business's deals and contacts to a client.
  const [linking, setLinking] = useState(false);
  const [linkPick, setLinkPick] = useState<ClientSummary | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const linkToClient = async () => {
    if (!linkPick || linkBusy) return;
    setLinkBusy(true);
    try {
      const r = await API.clients.linkLeads(linkPick.id, [project.client]);
      toast.success(`${r.linkedDeals} deal${r.linkedDeals === 1 ? "" : "s"} for ${project.client} linked to ${linkPick.name}`);
      setLinking(false); setLinkPick(null);
      onUpdate({ ...project, client: linkPick.name, clientId: linkPick.id }, {});
    } catch { toast.error("Failed to link to the client"); }
    finally { setLinkBusy(false); }
  };
  const [editName, setEditName] = useState(project.name);
  const [editClient, setEditClient] = useState(project.client);
  const [editLocation, setEditLocation] = useState(project.location);
  const [pickedClient, setPickedClient] = useState<ClientSummary | null>(null);
  // Camera and device counts come from the project's assets, as on Project Detail.
  const [assetCounts, setAssetCounts] = useState<{ cameras: number; devices: number } | null>(null);
  useEffect(() => {
    let alive = true;
    API.projectAssets.list(project.id)
      .then((assets) => { if (alive) setAssetCounts({ cameras: assets.filter((a) => a.category === "camera").reduce((s, a) => s + a.quantity, 0), devices: assets.filter((a) => a.category !== "cable-wire").reduce((s, a) => s + a.quantity, 0) }); })
      .catch(() => { if (alive) setAssetCounts(null); });
    return () => { alive = false; };
  }, [project.id]);
  const [addedContacts, setAddedContacts] = useState<NonNullable<Project["contacts"]>>([]);
  const [editValue, setEditValue] = useState(project.value == null ? "" : String(project.value));
  const [editRisk, setEditRisk] = useState(project.risk);
  const [editSystemType, setEditSystemType] = useState(project.systemType || "");
  const [editChance, setEditChance] = useState(project.chanceOfSale == null ? "" : String(Math.round(project.chanceOfSale * 100)));
  const [editCloseMonth, setEditCloseMonth] = useState(project.forecastCloseMonth ? String(project.forecastCloseMonth) : "");
  const [editCloseYear, setEditCloseYear] = useState(project.forecastCloseYear ? String(project.forecastCloseYear) : String(new Date().getFullYear()));
  const [editDueDate, setEditDueDate] = useState(project.dueDate || "");
  const [editInstallStart, setEditInstallStart] = useState(project.installStart || "");
  // Only Support-stage projects get a support type by default.
  const [editSupportType, setEditSupportType] = useState<SupportType | "">(project.supportType || (project.projectStage === "support" ? "contract-support" : ""));
  const [saving, setSaving] = useState(false);
  const ls = project.leadSource ? leadSourceStyle(project.leadSource) : null;
  const team = getDeduplicatedTeam(project);
  const isProjectPipeline = pipelineType === "project" || project.pipelineType === "project";
  const psBadge = isProjectPipeline ? projectStageBadge(project.projectStage || "planning") : null;

  const handleSave = async () => {
    setSaving(true);
    // Send only the fields this form edits, and only those that changed ("" clears).
    const changes: Partial<Project> = {};
    if (editName !== project.name) changes.name = editName;
    if (editClient !== project.client) { changes.client = editClient; if (pickedClient) changes.clientId = pickedClient.id; }
    if (addedContacts.length > 0) changes.contacts = [...(project.contacts || []), ...addedContacts];
    if (editLocation !== (project.location || "")) changes.location = editLocation;
    // Money is entered in USD (F32); an empty box means no value, never $0.
    const value = editValue.trim() === "" ? null : (Number.isFinite(parseFloat(editValue)) ? parseFloat(editValue) : project.value);
    if (!isProjectPipeline && value !== project.value) changes.value = value;
    if (editRisk !== project.risk) changes.risk = editRisk;
    if (!isProjectPipeline) {
      if (editSystemType.trim() !== (project.systemType || "")) changes.systemType = editSystemType.trim();
      const chance = editChance.trim() === "" ? null : Math.max(0, Math.min(100, parseFloat(editChance) || 0)) / 100;
      if (chance !== (project.chanceOfSale ?? null)) changes.chanceOfSale = chance;
      const month = editCloseMonth ? Number(editCloseMonth) : null;
      const year = month ? Number(editCloseYear) || new Date().getFullYear() : null;
      if (month !== (project.forecastCloseMonth ?? null)) changes.forecastCloseMonth = month;
      if (year !== (project.forecastCloseYear ?? null)) changes.forecastCloseYear = year;
    }
    if (editDueDate !== (project.dueDate || "")) changes.dueDate = editDueDate;
    if (isProjectPipeline && editInstallStart !== (project.installStart || "")) changes.installStart = editInstallStart || null;
    if (isProjectPipeline && editSupportType !== (project.supportType || "")) changes.supportType = (editSupportType || null) as SupportType | undefined;
    const updated: Project = { ...project, ...changes, supportType: "supportType" in changes ? editSupportType || undefined : project.supportType, updatedAt: new Date().toISOString() };
    onUpdate(updated, changes);
    setEditing(false);
    setSaving(false);
  };

  const copyProjectLink = () => {
    const url = `${window.location.origin}/projects/${project.id}`;
    navigator.clipboard.writeText(url).then(() => toast.success("Link copied")).catch(() => toast.error("Failed to copy"));
  };

  const tabs = [
    { id: "info", label: "Info", icon: Building2 },
    { id: "tasks", label: "Tasks", icon: ListTodo },
    { id: "documents", label: "Files", icon: Paperclip },
    ...(tech ? [] : [{ id: "contact", label: "Contact", icon: Phone }]),
    { id: "notes", label: "Notes", icon: StickyNote },
    ...(tech || !workbookEnabled ? [] : [{ id: "workbook", label: "Workbook", icon: FileText }]),
  ];

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.93, y: 20 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[620px] max-h-[85vh] overflow-y-auto rounded-3xl" style={{ background: "rgba(var(--panel),0.78)", backdropFilter: "blur(52px) saturate(200%)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "0 32px 80px rgba(0,0,0,calc(0.9*var(--shadow-k)))" }}>
        <div className="relative px-5 md:px-7 pt-5 md:pt-7 pb-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
                {isProjectPipeline && psBadge ? (
                  <span className="inline-flex items-center gap-1.5 text-label font-extrabold uppercase tracking-[0.14em] px-2.5 py-1 rounded-full" style={{ background: `color-mix(in srgb, ${psBadge.color} 13.3%, transparent)`, color: themed(psBadge.color), border: `1px solid color-mix(in srgb, ${psBadge.color} 26.7%, transparent)` }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: psBadge.color }} />{psBadge.label}</span>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1.5 text-label font-extrabold uppercase tracking-[0.14em] px-2.5 py-1 rounded-full" style={{ background: `color-mix(in srgb, ${column.color} 13.3%, transparent)`, color: themed(column.color), border: `1px solid color-mix(in srgb, ${column.color} 26.7%, transparent)` }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: column.color }} />{column.label}</span>
                    {ls && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full" style={{ background: ls.bg, color: themed(ls.text) }}>{project.leadSource}</span>}
                  </>
                )}
                {isProjectPipeline && project.supportType && <span className="text-meta font-extrabold px-2 py-0.5 rounded-full" style={{ background: "rgba(139,92,246,0.15)", color: "var(--color-c-violet-400)" }}>{SUPPORT_TYPE_LABELS[project.supportType]}</span>}
              </div>
              <h2 className="text-ink text-[1.2rem] md:text-[1.3rem] font-extrabold leading-snug">{project.name}</h2>
              <p className="text-muted text-[14px] md:text-[15px] font-bold mt-1 flex items-center gap-1.5"><Building2 className="w-3.5 h-3.5 flex-shrink-0" />{project.client}{!tech && !editing && !project.clientId && project.client.trim() && !linking && <button type="button" onClick={() => setLinking(true)} className="ml-1 text-blue-400 text-meta font-bold cursor-pointer hover:underline" title="This is a lead (no client record). Link it to an existing client: its deals and contacts attach to that client.">Link to client</button>}</p>
              {linking && (
                <div className="flex items-center gap-2 mt-2">
                  <div className="flex-1 min-w-0"><ClientPicker value="" onPick={(_, record) => setLinkPick(record)} placeholder="Pick the client" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} /></div>
                  <button type="button" onClick={linkToClient} disabled={!linkPick || linkBusy} className="h-8 px-3 rounded-xl text-on-solid text-meta font-extrabold cursor-pointer disabled:opacity-40" style={{ background: "var(--color-solid-blue)" }}>Link</button>
                  <button type="button" onClick={() => { setLinking(false); setLinkPick(null); }} className="h-8 px-3 rounded-xl text-muted text-meta font-bold cursor-pointer" style={G.btn}>Cancel</button>
                </div>
              )}
            </div>
            <div className="flex gap-1 flex-shrink-0">
              <button onClick={copyProjectLink} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><Link2 className="w-3.5 h-3.5 text-muted" /></button>
              <button onClick={() => setEditing(!editing)} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><Pencil className="w-4 h-4 text-muted" /></button>
              <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-4 h-4 text-muted" /></button>
            </div>
          </div>
          {editing && (
            <div className="grid grid-cols-2 gap-2 mt-3">
              <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />
              <ClientPicker value={editClient} onPick={(name, record) => { setEditClient(name); setPickedClient(record); setAddedContacts([]); }} placeholder="Client" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />
              <div><input value={editLocation} onChange={(e) => setEditLocation(e.target.value)} placeholder="Location" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />{pickedClient && pickedClient.sites.length > 0 && <div className="flex flex-wrap gap-1.5 mt-1.5">{pickedClient.sites.map((s) => <button key={s.id} type="button" onClick={() => setEditLocation(s.name)} className="h-6 px-2 rounded-lg text-meta font-bold text-fg-2 hover:text-ink cursor-pointer" style={G.btn} title={s.address || "Use this client site"}>{s.name}</button>)}</div>}</div>
              {!tech && pickedClient && <div className="col-span-2"><ClientContactsOffer contacts={pickedClient.contacts} existing={[...(project.contacts || []), ...addedContacts]} onAdd={(c) => setAddedContacts((prev) => [...prev, { name: c.name, title: c.title || "", email: c.email || "", phone: c.phone || "" }])} />{addedContacts.length > 0 && <p className="text-emerald-400 text-meta font-bold mt-1">Adding {addedContacts.map((c) => c.name).join(", ")} on save</p>}</div>}
              {!isProjectPipeline && <input type="number" value={editValue} onChange={(e) => setEditValue(e.target.value)} placeholder="Value (USD)" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />}
              {!isProjectPipeline && !tech && <>
                <input value={editSystemType} onChange={(e) => setEditSystemType(e.target.value)} placeholder="System type" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />
                <input type="number" min={0} max={100} value={editChance} onChange={(e) => setEditChance(e.target.value)} placeholder="Chance of sale (%)" className="w-full h-8 rounded-xl px-2 text-[14px] text-fg" style={G.input} />
                <select value={editCloseMonth} onChange={(e) => setEditCloseMonth(e.target.value)} title="Forecast close" className="w-full h-8 rounded-xl px-2 text-[14px] cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}><option value="" style={{ background: "var(--color-canvas)" }}>Forecast close…</option>{MONTHS.map((m, i) => <option key={m} value={i + 1} style={{ background: "var(--color-canvas)" }}>{m}</option>)}</select>
                <input type="number" value={editCloseYear} onChange={(e) => setEditCloseYear(e.target.value)} placeholder="Close year" disabled={!editCloseMonth} className="w-full h-8 rounded-xl px-2 text-[14px] text-fg disabled:opacity-40" style={G.input} />
              </>}
              <select value={editRisk} onChange={(e) => setEditRisk(e.target.value as "low"|"medium"|"high")} className="w-full h-8 rounded-xl px-2 text-[14px] cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>{["low","medium","high"].map((r) => <option key={r} value={r} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{r}</option>)}</select>
              <input type="date" value={editDueDate} onChange={(e) => setEditDueDate(e.target.value)} title="Due date" className="w-full h-8 rounded-xl px-2 text-[14px]" style={{ ...G.input, colorScheme: "var(--scheme)", background: "var(--color-canvas)", color: "var(--color-fg)" }} />
              {isProjectPipeline && <label className="col-span-2 flex items-center gap-2 text-meta text-muted">Installation starts <input type="date" value={editInstallStart} onChange={(e) => setEditInstallStart(e.target.value)} className="flex-1 h-8 rounded-xl px-2 text-[14px]" style={{ ...G.input, colorScheme: "var(--scheme)", background: "var(--color-canvas)", color: "var(--color-fg)" }} /></label>}
              {isProjectPipeline && <select value={editSupportType} onChange={(e) => setEditSupportType(e.target.value as SupportType | "")} className="w-full h-8 rounded-xl px-2 text-[14px] cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}><option value="" style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>No support type</option>{SUPPORT_TYPES.map(st => <option key={st.id} value={st.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{st.label}</option>)}</select>}
            </div>
          )}
          {editing && (
            <div className="mt-3 flex gap-2">
              <button onClick={handleSave} disabled={saving} className="flex-1 h-9 rounded-xl text-on-solid text-[15px] font-extrabold cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}><Save className="w-3.5 h-3.5 inline mr-1" />{saving ? "Saving…" : "Save"}</button>
              <button onClick={() => setEditing(false)} className="flex-1 h-9 rounded-xl text-muted text-[15px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-0.5 px-5 md:px-7 border-b overflow-x-auto" style={{ borderColor: "rgba(var(--ink),0.07)", scrollbarWidth: "none" }}>
          {tabs.map((tab) => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)} className={clsx("flex items-center gap-1.5 h-9 px-3 text-body font-bold border-b-2 -mb-px transition-all whitespace-nowrap cursor-pointer", activeTab === tab.id ? "border-blue-500 text-ink" : "border-transparent text-muted")}><tab.icon className="w-3 h-3" />{tab.label}</button>
          ))}
        </div>
        <div className="px-5 md:px-7 py-4">
          {activeTab === "info" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {[
                  ...(isProjectPipeline || project.value == null ? [] : [{ label: "Value", value: fmt(project.value, true), color: "var(--color-c-blue-500)" }]),
                  ...(isProjectPipeline || tech ? [] : [
                    ...(project.systemType ? [{ label: "System type", value: project.systemType, color: "var(--color-fg)" }] : []),
                    ...(project.chanceOfSale != null ? [{ label: "Chance of sale", value: `${Math.round(project.chanceOfSale * 100)}%`, color: "var(--color-c-emerald-500)" }] : []),
                    ...(project.forecastCloseMonth ? [{ label: "Forecast close", value: `${MONTHS[project.forecastCloseMonth - 1].slice(0, 3)} ${project.forecastCloseYear ?? ""}`.trim(), color: "var(--color-c-violet-400)" }] : []),
                  ]),
                  { label: "Devices", value: assetCounts ? String(assetCounts.devices) : "—", color: "var(--color-c-cyan-500)" },
                  { label: "Cameras", value: assetCounts ? String(assetCounts.cameras) : "—", color: "var(--color-c-violet-500)" },
                  { label: "Due Date", value: fmtDay(project.dueDate, { year: true }), color: "var(--color-c-amber-500)" },
                  ...(isProjectPipeline && project.installStart ? [{ label: "Installation starts", value: fmtDay(project.installStart, { year: true }), color: "var(--color-c-cyan-400)" }] : []),
                  ...(isProjectPipeline && project.installStart && project.clientAccess?.forDate === project.installStart ? [{ label: "Site access (CAMS)", value: project.clientAccess.status === "confirmed" ? "Confirmed" : "Problem", color: project.clientAccess.status === "confirmed" ? "var(--color-c-emerald-400)" : "var(--color-c-red-400)" }] : []),
                ].map((s) => (
                  <div key={s.label} className="rounded-2xl px-3 py-3 text-center" style={{ background: "rgba(var(--ink),0.04)", border: "1px solid rgba(var(--ink),0.08)" }}>
                    <p className="text-label font-extrabold uppercase tracking-widest mb-1" style={{ color: "rgba(139,148,158,0.85)" }}>{s.label}</p>
                    <p className="text-[1.4rem] font-extrabold tracking-tight leading-none" style={{ color: themed(s.color) }}>{s.value}</p>
                  </div>
                ))}
              </div>
              {project.summary && <div className="rounded-xl p-3" style={G.subtle}><p className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">Scope</p><p className="text-muted text-body">{project.summary}</p></div>}
              <div className="space-y-2">
                {team.map((m) => (
                  <div key={m.name} className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center text-meta font-extrabold text-on-solid" style={{ background: solidFill(m.color) }}>{m.initials}</div>
                    <span className="text-ink text-[14px] font-bold">{m.name}</span>
                    <span className="text-muted text-meta">· {m.roles.join(", ")}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {activeTab === "tasks" && <TaskList projectId={project.id} />}
          {activeTab === "documents" && <DocumentList projectId={project.id} />}
          {activeTab === "contact" && (
            <div className="space-y-3">
              {project.contacts && project.contacts.length > 0 ? project.contacts.map((c, i) => (
                <div key={i} className="space-y-1.5 rounded-xl p-3" style={G.subtle}>
                  {c.name && <div className="flex items-center gap-2 text-fg text-[14px]"><Users className="w-3.5 h-3.5 text-muted" />{c.name}{c.title && <span className="text-muted">· {c.title}</span>}</div>}
                  {c.email && <div className="flex items-center gap-2 text-fg text-[14px]"><Mail className="w-3.5 h-3.5 text-muted" />{c.email}</div>}
                  {c.phone && <div className="flex items-center gap-2 text-fg text-[14px]"><Phone className="w-3.5 h-3.5 text-muted" />{c.phone}</div>}
                </div>
              )) : <p className="text-muted text-[14px]">No contact info added yet.</p>}
            </div>
          )}
          {activeTab === "notes" && <div>{project.notes ? <p className="text-muted text-[14px] whitespace-pre-wrap">{project.notes}</p> : <p className="text-muted text-[14px]">No notes yet.</p>}</div>}
          {activeTab === "workbook" && workbookEnabled && !tech && (
            <WorkbookSynthesisPreview projectId={project.id} onOpenWorkbook={() => { navigate("workbook"); onClose(); }} />
          )}
        </div>
        <div className="px-5 md:px-7 pb-7 flex gap-2.5">
          <button onClick={() => { localStorage.setItem("active_project_id", project.id); navigate("project-detail"); onClose(); }} className="flex-1 h-10 rounded-xl flex items-center justify-center gap-2 text-on-solid text-[15px] font-extrabold cursor-pointer min-h-[44px]" style={{ background: "var(--color-solid-blue)", boxShadow: "0 4px 20px rgba(59,130,246,0.4)" }}><ExternalLink className="w-3.5 h-3.5" />Open</button>
          <button onClick={() => { localStorage.setItem("active_project_id", project.id); localStorage.setItem("pd_tab", "assets"); navigate("project-detail"); onClose(); }} className="flex-1 h-10 rounded-xl flex items-center justify-center gap-2 text-fg text-[15px] font-extrabold cursor-pointer min-h-[44px]" style={G.btn}><Package className="w-3.5 h-3.5 text-violet-400" />Assets</button>
          {!tech && <button onClick={() => { onDelete(project.id); onClose(); }} className="h-10 px-3 rounded-xl text-rose-400 text-[15px] font-extrabold cursor-pointer min-h-[44px]" style={{ background: "rgba(244,63,94,0.10)", border: "1px solid rgba(244,63,94,0.20)" }}><Trash2 className="w-3.5 h-3.5" /></button>}
        </div>
      </motion.div>
    </div>
  );
}
