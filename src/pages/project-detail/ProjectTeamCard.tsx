import { useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus, X } from "lucide-react";
import { API } from "../../api";
import { G, TEAM, TEAM_ALPHABETICAL } from "../../lib/constants";
import { getDeduplicatedTeam } from "../../lib/utils";
import { ContactLinks } from "../../components/ContactLinks";
import type { Project } from "../../types";
import { solidFill } from "../../lib/contrast";

type Collaborator = NonNullable<Project["collaborators"]>[number];
type Contact = NonNullable<Project["contacts"]>[number];

const inputCls = "h-8 rounded-lg px-2 text-body text-ink focus:outline-none";
const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" };
const errorText = (err: unknown, fallback: string) => ((err as { body?: { error?: string } })?.body?.error) || fallback;

// Project Detail's Team and Contacts cards. Admins edit the owner, team and contacts; Tech edits
// the team only (the server enforces the same, and never sends Tech the contacts).
export function ProjectTeamCard({ project, tech, onSaved }: { project: Project; tech: boolean; onSaved: (p: Project) => void }) {
  const [editingTeam, setEditingTeam] = useState(false);
  const [owner, setOwner] = useState(project.assignee.name);
  const [team, setTeam] = useState<Collaborator[]>(project.collaborators || []);
  const [addName, setAddName] = useState("");
  const [editingContacts, setEditingContacts] = useState(false);
  const [contacts, setContacts] = useState<Contact[]>(project.contacts || []);
  const [saving, setSaving] = useState(false);
  const members = getDeduplicatedTeam(project);

  const startTeamEdit = () => { setOwner(project.assignee.name); setTeam(project.collaborators || []); setAddName(""); setEditingTeam(true); };
  const addMember = () => {
    const m = TEAM.find((t) => t.name === addName);
    if (!m || team.some((c) => c.name === m.name)) return;
    setTeam((prev) => [...prev, { name: m.name, initials: m.initials, color: m.color, role: "Team Member" }]);
    setAddName("");
  };

  const saveTeam = async () => {
    const changes: Partial<Project> = { collaborators: team.map((c) => ({ ...c, role: c.role.trim() || "Team Member" })) };
    const ownerMember = TEAM.find((t) => t.name === owner);
    if (!tech && ownerMember && owner !== project.assignee.name) changes.assignee = { name: ownerMember.name, initials: ownerMember.initials, color: ownerMember.color };
    setSaving(true);
    try { onSaved(await API.projects.update(project.id, changes)); setEditingTeam(false); toast.success("Team updated"); }
    catch (err) { toast.error(errorText(err, "Failed to update the team")); }
    finally { setSaving(false); }
  };

  const saveContacts = async () => {
    setSaving(true);
    try { onSaved(await API.projects.update(project.id, { contacts: contacts.filter((c) => c.name.trim()) })); setEditingContacts(false); toast.success("Contacts updated"); }
    catch (err) { toast.error(errorText(err, "Failed to update contacts")); }
    finally { setSaving(false); }
  };

  const setContact = (i: number, patch: Partial<Contact>) => setContacts((prev) => prev.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const editButton = (onClick: () => void, label: string) => (
    <button onClick={onClick} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" title={label}><Pencil className="w-3.5 h-3.5 text-muted" /></button>
  );
  const saveRow = (onSave: () => void, onCancel: () => void) => (
    <div className="flex gap-2 pt-2">
      <button onClick={onCancel} className="flex-1 h-8 rounded-lg text-muted text-body font-bold cursor-pointer" style={G.btn}>Cancel</button>
      <button onClick={onSave} disabled={saving} className="flex-1 h-8 rounded-lg text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "var(--color-solid-emerald)" }}>{saving ? "Saving…" : "Save"}</button>
    </div>
  );

  return (
    <>
      <div data-tour="pd-team" className="rounded-2xl p-4 md:p-5" style={G.card}>
        <div className="flex items-center justify-between mb-4"><h3 className="text-ink text-[15px] md:text-[16px] font-extrabold">Team</h3>{!editingTeam && editButton(startTeamEdit, "Edit team")}</div>
        {!editingTeam ? (
          <div className="space-y-3">{members.map((m) => (<div key={m.name} className="flex items-center gap-3"><div className="w-8 h-8 rounded-xl flex items-center justify-center text-body font-extrabold text-on-solid" style={{ background: solidFill(m.color) }}>{m.initials}</div><div><p className="text-ink text-[14px] font-bold">{m.name}</p><p className="text-muted text-meta">{m.roles.join(", ")}</p></div></div>))}</div>
        ) : (
          <div className="space-y-2">
            <label className="block text-muted text-label font-extrabold uppercase tracking-widest">Account Owner</label>
            {tech ? <p className="text-ink text-body font-bold">{project.assignee.name || "—"}</p> : (
              <select value={owner} onChange={(e) => setOwner(e.target.value)} className={`${inputCls} w-full cursor-pointer`} style={selectStyle}>
                {!TEAM.some((t) => t.name === owner) && <option value={owner}>{owner || "—"}</option>}
                {TEAM_ALPHABETICAL.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            )}
            <label className="block text-muted text-label font-extrabold uppercase tracking-widest pt-2">Team Members</label>
            {team.map((c, i) => (
              <div key={c.name} className="flex items-center gap-2">
                <span className="w-24 text-ink text-body font-bold truncate">{c.name}</span>
                <input value={c.role} onChange={(e) => setTeam((prev) => prev.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} placeholder="Role" className={`${inputCls} flex-1`} style={G.input} />
                <button onClick={() => setTeam((prev) => prev.filter((_, j) => j !== i))} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer" title="Remove"><X className="w-3.5 h-3.5 text-rose-400" /></button>
              </div>
            ))}
            <div className="flex gap-2">
              <select value={addName} onChange={(e) => setAddName(e.target.value)} className={`${inputCls} flex-1 cursor-pointer`} style={selectStyle}>
                <option value="">Add team member…</option>
                {TEAM_ALPHABETICAL.filter((t) => !team.some((c) => c.name === t.name)).map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
              <button onClick={addMember} disabled={!addName} className="h-8 px-3 rounded-lg text-on-solid cursor-pointer disabled:opacity-40" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3.5 h-3.5" /></button>
            </div>
            {saveRow(saveTeam, () => setEditingTeam(false))}
          </div>
        )}
      </div>
      {!tech && (
        <div className="rounded-2xl p-4 md:p-5" style={G.card}>
          <div className="flex items-center justify-between mb-4"><h3 className="text-ink text-[15px] md:text-[16px] font-extrabold">Contacts</h3>{!editingContacts && editButton(() => { setContacts(project.contacts || []); setEditingContacts(true); }, "Edit contacts")}</div>
          {!editingContacts ? (
            (project.contacts || []).length === 0 ? <p className="text-muted text-body">No contacts yet.</p> : (
              <div className="space-y-2.5">{(project.contacts || []).map((c, i) => (
                <div key={i}><p className="text-ink text-[14px] font-bold">{c.name}{c.title && <span className="text-muted font-semibold"> · {c.title}</span>}</p><ContactLinks email={c.email} phone={c.phone} /></div>
              ))}</div>
            )
          ) : (
            <div className="space-y-3">
              {contacts.map((c, i) => (
                <div key={i} className="grid grid-cols-2 gap-2 rounded-xl p-2" style={G.subtle}>
                  <input value={c.name} onChange={(e) => setContact(i, { name: e.target.value })} placeholder="Name" className={inputCls} style={G.input} />
                  <div className="flex gap-2"><input value={c.title} onChange={(e) => setContact(i, { title: e.target.value })} placeholder="Title" className={`${inputCls} flex-1 min-w-0`} style={G.input} /><button onClick={() => setContacts((prev) => prev.filter((_, j) => j !== i))} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer flex-shrink-0" title="Remove"><X className="w-3.5 h-3.5 text-rose-400" /></button></div>
                  <input value={c.email} onChange={(e) => setContact(i, { email: e.target.value })} placeholder="Email" className={inputCls} style={G.input} />
                  <input value={c.phone} onChange={(e) => setContact(i, { phone: e.target.value })} placeholder="Phone" className={inputCls} style={G.input} />
                </div>
              ))}
              <button onClick={() => setContacts((prev) => [...prev, { name: "", title: "", email: "", phone: "" }])} className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-meta font-extrabold cursor-pointer" style={{ background: "rgba(59,130,246,0.15)", color: "var(--color-c-blue-400)" }}><Plus className="w-3 h-3" /> Add Contact</button>
              {saveRow(saveContacts, () => setEditingContacts(false))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
