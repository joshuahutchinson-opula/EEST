import { useEffect, useState } from "react";
import { API } from "../../api";
import { motion } from "motion/react";
import { ChevronDown, Plus, X } from "lucide-react";
import { G, PROJECT_COLUMNS, TEAM, TEAM_ALPHABETICAL } from "../../lib/constants";
import { isTechRole, useRole, useSessionUser } from "../../lib/contexts";
import { teamMemberFor } from "../../lib/utils";
import { ClientContactsOffer, ClientPicker } from "../../components/ClientPicker";
import { COLUMNS, SUPPORT_TYPES } from "./shared";
import type { ClientSiteRef, ClientSummary, LeadSource, NewProjectPrefill, PipelineType, Project, ProjectStage, Stage, SupportType } from "../../types";
import { solidFill } from "../../lib/contrast";

export function NewProjectModal({ onClose, onAdd, pipelineType, prefill }: { onClose: () => void; onAdd: (p: Project) => void; pipelineType: PipelineType; prefill?: NewProjectPrefill | null }) {
  const tech = isTechRole(useRole());
  const me = teamMemberFor(useSessionUser());
  const [name, setName] = useState("");
  const [client, setClient] = useState(prefill?.clientName ?? "");
  const [pickedClient, setPickedClient] = useState<ClientSummary | null>(null);
  const [location, setLocation] = useState("");
  // The client site record picked (F22): sets both the project's site and its location.
  const [siteId, setSiteId] = useState<string | null>(null);
  const pickSite = (site: ClientSiteRef) => { setSiteId(site.id); setLocation(site.name); };
  // Picking a client record picks its site when it has exactly one.
  const pickClient = (name: string, record: ClientSummary | null) => {
    setClient(name);
    setPickedClient(record);
    if (siteId && !record?.sites.some((s) => s.id === siteId)) { setSiteId(null); setLocation(""); }
    if (record && record.sites.length === 1 && !location.trim()) pickSite(record.sites[0]);
  };
  // Opened from a client page: load that client's record (for its sites and contacts) and site.
  useEffect(() => {
    if (!prefill) return;
    API.clients.list().then((list) => {
      const record = list.find((c) => c.id === prefill.clientId);
      if (!record) return;
      setPickedClient(record);
      const site = record.sites.find((s) => s.id === prefill.siteId) ?? (record.sites.length === 1 ? record.sites[0] : undefined);
      if (site) pickSite(site);
    }).catch(() => {});
  }, [prefill]);
  const [value, setValue] = useState("");
  const [stage, setStage] = useState<Stage>("lead");
  const [projectStage, setProjectStage] = useState<ProjectStage>("planning");
  const [risk, setRisk] = useState<"low" | "medium" | "high">("low");
  const [dueDate, setDueDate] = useState("");
  const [summary, setSummary] = useState("");
  const [leadSource, setLeadSource] = useState<LeadSource>("Inbound");
  const [contactName, setContactName] = useState("");
  const [contactTitle, setContactTitle] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contacts, setContacts] = useState<{ name: string; title: string; email: string; phone: string }[]>([]);
  const addContact = () => {
    if (!contactName.trim()) return;
    setContacts((prev) => [...prev, { name: contactName.trim(), title: contactTitle.trim(), email: contactEmail.trim(), phone: contactPhone.trim() }]);
    setContactName(""); setContactTitle(""); setContactEmail(""); setContactPhone("");
  };
  const removeContact = (idx: number) => setContacts((prev) => prev.filter((_, i) => i !== idx));
  const [notes, setNotes] = useState("");
  const [supportType, setSupportType] = useState<SupportType>("contract-support");
  const [submitting, setSubmitting] = useState(false);
  const [collabSelect, setCollabSelect] = useState("");
  const [collabRole, setCollabRole] = useState("");
  const [collaborators, setCollaborators] = useState<{ name: string; initials: string; color: string; role: string }[]>([]);
  const canSubmit = name.trim() && client.trim();

  const addCollaborator = () => {
    if (!collabSelect) return;
    const member = TEAM.find(t => t.name === collabSelect);
    if (!member || collaborators.find(c => c.name === member.name)) return;
    setCollaborators((prev) => [...prev, { name: member.name, initials: member.initials, color: member.color, role: collabRole.trim() || "Team Member" }]);
    setCollabSelect(""); setCollabRole("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    const now = new Date().toISOString();
    const newProject: Project = {
      id: crypto.randomUUID?.() || `p${Date.now()}`,
      name: name.trim(),
      client: client.trim(),
      clientId: pickedClient?.id,
      siteId: siteId ?? undefined,
      location: location.trim() || "TBD",
      // USD; left empty it's no value (null), never $0 (F32).
      value: pipelineType === "sales" && value.trim() !== "" && Number.isFinite(parseFloat(value.replace(/[^0-9.]/g, ""))) ? Math.round(parseFloat(value.replace(/[^0-9.]/g, "")) * (/m/i.test(value) ? 1_000_000 : /k/i.test(value) ? 1000 : 1)) : null,
      cameras: 0,
      devices: 0,
      stage,
      risk,
      assignee: me,
      dueDate: dueDate || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      summary: summary.trim() || undefined,
      notes: notes.trim() || undefined,
      leadSource: pipelineType === "sales" ? leadSource : undefined,
      collaborators: collaborators.length > 0 ? collaborators : undefined,
      stageHistory: [{ stage: pipelineType === "sales" ? stage : projectStage, date: new Date().toISOString().slice(0, 10) }],
      contacts: (() => { const all = [...contacts, ...(contactName.trim() ? [{ name: contactName.trim(), title: contactTitle.trim(), email: contactEmail.trim(), phone: contactPhone.trim() }] : [])]; return all.length > 0 ? all : undefined; })(),
      createdAt: now,
      updatedAt: now,
      pipelineType,
      projectStage: pipelineType === "project" ? projectStage : undefined,
      supportType: pipelineType === "project" && projectStage === "support" ? supportType : undefined,
    };
    onAdd(newProject);
    setSubmitting(false);
    onClose();
  };

  const inputCls = "w-full h-9 rounded-xl px-3 text-fg text-[14px] placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-blue-500/50 transition-all";
  const labelCls = "block text-muted text-label font-extrabold uppercase tracking-widest mb-1.5";
  const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.94, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94, y: 16 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[600px] max-h-[90vh] overflow-y-auto rounded-3xl" style={{ background: "rgba(var(--panel),0.92)", backdropFilter: "blur(52px) saturate(200%)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "0 32px 80px rgba(0,0,0,calc(0.9*var(--shadow-k)))" }}>
        <div className="flex items-center justify-between px-5 md:px-7 pt-5 md:pt-7 pb-5" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
          <div><h2 className="text-ink text-[1.2rem] md:text-[1.3rem] font-extrabold">{pipelineType === "sales" ? "New Deal" : "New Project"}</h2><p className="text-muted text-[14px] mt-0.5">Account Owner: {me.name}</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer min-w-[44px] min-h-[44px]" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-4 h-4 text-muted" /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="px-5 md:px-7 py-5 space-y-4">
            <div className="grid grid-cols-2 gap-4"><div className="col-span-2"><label className={labelCls}>Project Name *</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. HQ — CCTV Upgrade" className={inputCls} style={G.input} /></div></div>
            <div className="grid grid-cols-2 gap-4">
              <div><label className={labelCls}>Client *</label><ClientPicker value={client} onPick={pickClient} className={inputCls} style={G.input} /></div>
              <div><label className={labelCls}>Location</label><input value={location} onChange={(e) => { setLocation(e.target.value); setSiteId(null); }} placeholder="Site or address" className={inputCls} style={G.input} />{pickedClient && pickedClient.sites.length > 0 && <div className="flex flex-wrap gap-1.5 mt-1.5">{pickedClient.sites.map((s) => <button key={s.id} type="button" onClick={() => pickSite(s)} className="h-6 px-2 rounded-lg text-meta font-bold cursor-pointer" style={siteId === s.id ? { background: "rgba(59,130,246,0.2)", border: "1px solid rgba(59,130,246,0.45)", color: "var(--color-ink)" } : { ...G.btn, color: "var(--color-fg-2)" }} title={s.address || "Use this client site"}>{s.name}</button>)}</div>}</div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {pipelineType === "sales" && (
                <div><label className={labelCls}>Estimated Value (USD)</label><input value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. 95000" className={inputCls} style={G.input} /></div>
              )}
              {pipelineType === "sales" && (
                <div>
                  <label className={labelCls}>Lead Source</label>
                  <div className="relative">
                    <select value={leadSource} onChange={(e) => setLeadSource(e.target.value as LeadSource)} className={`${inputCls} appearance-none cursor-pointer pr-7`} style={selectStyle}>
                      {(["Tender","Single Source","Inbound","Referral","Recurring Client","Outbound"] as LeadSource[]).map((ls) => (<option key={ls} value={ls} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{ls}</option>))}
                    </select>
                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" />
                  </div>
                </div>
              )}
              {pipelineType === "project" && <div className="col-span-2" />}
            </div>
            <div className="grid grid-cols-3 gap-4">
              {pipelineType === "sales" ? (
                <div>
                  <label className={labelCls}>Stage</label>
                  <div className="relative">
                    <select value={stage} onChange={(e) => setStage(e.target.value as Stage)} className={`${inputCls} appearance-none cursor-pointer pr-7`} style={selectStyle}>
                      {COLUMNS.map((c) => (<option key={c.id} value={c.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{c.label}</option>))}
                    </select>
                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" />
                  </div>
                </div>
              ) : (
                <div>
                  <label className={labelCls}>Stage</label>
                  <div className="relative">
                    <select value={projectStage} onChange={(e) => setProjectStage(e.target.value as ProjectStage)} className={`${inputCls} appearance-none cursor-pointer pr-7`} style={selectStyle}>
                      {PROJECT_COLUMNS.filter((c) => c.id !== "sla").map((c) => (<option key={c.id} value={c.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{c.label}</option>))}
                    </select>
                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" />
                  </div>
                </div>
              )}
              <div>
                <label className={labelCls}>Risk</label>
                <div className="relative">
                  <select value={risk} onChange={(e) => setRisk(e.target.value as "low"|"medium"|"high")} className={`${inputCls} appearance-none cursor-pointer pr-7`} style={selectStyle}>
                    {["low","medium","high"].map((r) => (<option key={r} value={r} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{r.charAt(0).toUpperCase()+r.slice(1)}</option>))}
                  </select>
                  <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" />
                </div>
              </div>
              <div><label className={labelCls}>Due Date</label><input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} style={{ ...G.input, colorScheme: "var(--scheme)" }} /></div>
            </div>
            {pipelineType === "project" && projectStage === "support" && (
              <div>
                <label className={labelCls}>Support Type</label>
                <div className="relative">
                  <select value={supportType} onChange={(e) => setSupportType(e.target.value as SupportType)} className={`${inputCls} appearance-none cursor-pointer pr-7`} style={selectStyle}>
                    {SUPPORT_TYPES.map((st) => (<option key={st.id} value={st.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{st.label}</option>))}
                  </select>
                  <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted" />
                </div>
              </div>
            )}
            <div style={{ borderTop: "1px solid rgba(var(--ink),0.07)", paddingTop: "12px" }}>
              <label className={labelCls}>Collaborators</label>
              <div className="flex gap-2 mb-2">
                <div className="relative flex-1">
                  <select value={collabSelect} onChange={(e) => setCollabSelect(e.target.value)} className={`${inputCls} appearance-none cursor-pointer`} style={selectStyle}>
                    <option value="" style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>Select team member</option>
                    {TEAM_ALPHABETICAL.filter(t => !collaborators.find(c => c.name === t.name)).map((t) => (<option key={t.name} value={t.name} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{t.name}</option>))}
                  </select>
                </div>
                <input value={collabRole} onChange={(e) => setCollabRole(e.target.value)} placeholder="Role" className={`${inputCls} flex-1`} style={G.input} />
                <button type="button" onClick={addCollaborator} className="h-9 px-3 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3.5 h-3.5" /></button>
              </div>
              {collaborators.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {collaborators.map((c, i) => (
                    <span key={i} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-body font-bold" style={{ background: "rgba(var(--ink),0.05)", border: "1px solid rgba(var(--ink),0.10)" }}>
                      <span className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-extrabold text-on-solid" style={{ background: solidFill(c.color) }}>{c.initials}</span>
                      {c.name} · {c.role}
                      <button type="button" onClick={() => setCollaborators((prev) => prev.filter((_, j) => j !== i))} className="ml-1 text-muted hover:text-rose-400"><X className="w-3 h-3" /></button>
                    </span>
                  ))}
                </div>
              )}
            </div>
            {!tech && <div style={{ borderTop: "1px solid rgba(var(--ink),0.07)", paddingTop: "12px" }}>
              <p className="text-muted text-label font-extrabold uppercase tracking-widest mb-3">Contacts (optional)</p>
              {pickedClient && <div className="mb-3"><ClientContactsOffer contacts={pickedClient.contacts} existing={contacts} onAdd={(c) => setContacts((prev) => [...prev, { name: c.name, title: c.title || "", email: c.email || "", phone: c.phone || "" }])} /></div>}
              {contacts.length > 0 && (
                <div className="space-y-1.5 mb-3">
                  {contacts.map((c, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 rounded-xl px-3 py-2" style={G.subtle}>
                      <span className="text-fg text-body font-bold truncate">{c.name}{c.title && <span className="text-muted font-semibold"> · {c.title}</span>}</span>
                      <button type="button" onClick={() => removeContact(i)} className="flex-shrink-0 w-6 h-6 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer"><X className="w-3 h-3 text-rose-400" /></button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div><label className={labelCls}>Name</label><input value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Full name" className={inputCls} style={G.input} /></div>
                <div><label className={labelCls}>Title</label><input value={contactTitle} onChange={(e) => setContactTitle(e.target.value)} placeholder="Job title" className={inputCls} style={G.input} /></div>
                <div><label className={labelCls}>Email</label><input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="email@company.com" className={inputCls} style={G.input} /></div>
                <div><label className={labelCls}>Phone</label><input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} placeholder="+1 (876) 555-0000" className={inputCls} style={G.input} /></div>
              </div>
              <button type="button" onClick={addContact} disabled={!contactName.trim()} className="mt-2 flex items-center gap-1.5 h-8 px-3 rounded-lg text-meta font-extrabold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed" style={{ background: "rgba(59,130,246,0.15)", color: "var(--color-c-blue-400)" }}><Plus className="w-3 h-3" /> Add Another Contact</button>
            </div>}
            <div><label className={labelCls}>Project Scope</label><textarea value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Brief description…" rows={3} className="w-full rounded-xl px-3 py-2.5 text-fg text-[14px] placeholder:text-muted focus:outline-none resize-none" style={G.input} /></div>
            <div><label className={labelCls}>Notes</label><textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Internal notes…" rows={2} className="w-full rounded-xl px-3 py-2.5 text-fg text-[14px] placeholder:text-muted focus:outline-none resize-none" style={G.input} /></div>
          </div>
          <div className="px-5 md:px-7 pb-7 pt-4 flex gap-3" style={{ borderTop: "1px solid rgba(var(--ink),0.07)" }}>
            <button type="button" onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[15px] font-bold cursor-pointer min-h-[44px]" style={G.btn}>Cancel</button>
            <button type="submit" disabled={!canSubmit || submitting} className="flex-1 h-10 rounded-xl text-on-solid text-[15px] font-extrabold disabled:opacity-40 cursor-pointer min-h-[44px]" style={{ background: "var(--color-solid-blue)", boxShadow: canSubmit ? "0 4px 20px rgba(59,130,246,0.4)" : "none" }}>{submitting ? "Adding…" : "Add to Pipeline"}</button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
