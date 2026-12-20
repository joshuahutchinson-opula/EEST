import { useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Cpu, ExternalLink, Loader2, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { API } from "../../api";
import { ContactLinks } from "../../components/ContactLinks";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { G } from "../../lib/constants";
import type { CamsClientDevices, CamsSiteDevice, ClientContact, ClientDetail, ClientSite } from "../../types";
import { apiErrorText, inputCls } from "./ClientModals";
import { siteNameCase } from "../../lib/utils";

interface SiteDraft { name: string; address: string; notes: string; contacts: ClientContact[] }

// A client's site records, each marked with its CAMS zone when it has one. Selecting one shows its address, contacts, projects and installed
// equipment (and makes New deal / New project pre-fill it). Admins add, edit and remove sites (a CAMS site is removed in CAMS).
export function ClientSites({ detail, camsDevices, tech, selectedId, onSelect, onChanged, openProject }: {
  detail: ClientDetail; camsDevices: CamsClientDevices; tech: boolean; selectedId: string | null; onSelect: (id: string | null) => void; onChanged: () => void; openProject: (id: string) => void;
}) {
  const [editing, setEditing] = useState<{ id: string | null; draft: SiteDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  // FEAT-022: sites aren't archived; removing one moves what points at it first.
  const sites = detail.siteRecords.filter((s) => !s.archived);
  const [removing, setRemoving] = useState<ClientSite | null>(null);
  // INT-26/27: installed devices come from CAMS (read by the client page on each load).
  const [unsitedOpen, setUnsitedOpen] = useState(false);

  const save = async () => {
    if (!editing || !editing.draft.name.trim()) return;
    setSaving(true);
    try {
      const contacts = editing.draft.contacts.filter((c) => c.name.trim());
      if (editing.id) await API.clients.updateSite(editing.id, { ...editing.draft, contacts });
      else { const s = await API.clients.addSite(detail.id, { ...editing.draft, contacts }); onSelect(s.id); }
      setEditing(null); onChanged(); toast.success("Site saved");
    } catch (err) { toast.error(apiErrorText(err, "Failed to save site")); }
    finally { setSaving(false); }
  };
  const removeSite = async (s: ClientSite) => {
    setRemoving(null);
    try {
      const r = await API.clients.removeSite(s.id);
      if (selectedId === s.id) onSelect(null);
      onChanged();
      toast.success(`Site ${s.name} removed`, { description: r.movedTo ? `What pointed at it moved to ${r.movedTo}.` : r.noSite.length ? `Left with no site: ${r.noSite.join("; ")}` : undefined });
    } catch (err) { toast.error(apiErrorText(err, "Failed to remove site")); }
  };

  const form = editing && (
    <div className="rounded-xl p-3 space-y-2" style={G.subtle}>
      <div className="grid grid-cols-2 gap-2">
        <input value={editing.draft.name} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, name: e.target.value } })} onBlur={() => setEditing({ ...editing, draft: { ...editing.draft, name: siteNameCase(editing.draft.name) } })} placeholder="Site name *" className={inputCls} style={G.input} />
        <input value={editing.draft.address} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, address: e.target.value } })} placeholder="Address" className={inputCls} style={G.input} />
      </div>
      <textarea value={editing.draft.notes} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, notes: e.target.value } })} placeholder="Notes (access, parking, hours…)" rows={2} className="w-full rounded-xl px-3 py-2 text-body text-ink resize-none focus:outline-none" style={G.input} />
      <p className="text-muted text-label font-extrabold uppercase tracking-widest">Site contacts</p>
      {editing.draft.contacts.map((c, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] gap-1.5">
          {(["name", "title", "email", "phone"] as const).map((k) => <input key={k} value={c[k] || ""} placeholder={k[0].toUpperCase() + k.slice(1)} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, contacts: editing.draft.contacts.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) } })} className="h-8 rounded-lg px-2 text-meta text-ink min-w-0" style={G.input} />)}
          <button onClick={() => setEditing({ ...editing, draft: { ...editing.draft, contacts: editing.draft.contacts.filter((_, j) => j !== i) } })} className="w-8 h-8 flex items-center justify-center cursor-pointer"><Trash2 className="w-3 h-3 text-rose-400" /></button>
        </div>
      ))}
      <button onClick={() => setEditing({ ...editing, draft: { ...editing.draft, contacts: [...editing.draft.contacts, { name: "", title: "", email: "", phone: "" }] } })} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add contact</button>
      <div className="flex gap-2 justify-end">
        <button onClick={() => setEditing(null)} className="h-8 px-3 rounded-lg text-muted text-body font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={saving || !editing.draft.name.trim()} className="h-8 px-3 rounded-lg text-on-solid text-body font-extrabold cursor-pointer flex items-center gap-1 disabled:opacity-50" style={{ background: "var(--color-solid-blue)" }}>{saving && <Loader2 className="w-3 h-3 animate-spin" />}Save site</button>
      </div>
    </div>
  );

  return (
    <div className="rounded-2xl p-4 md:p-5" style={G.card}>
      <div className="flex items-center justify-between mb-3">
        <p className="text-ink text-[15px] font-extrabold flex items-center gap-1.5"><MapPin className="w-4 h-4 text-muted" /> Sites ({sites.length})</p>
        <div className="flex items-center gap-3">
          {!tech && !editing && <button onClick={() => setEditing({ id: null, draft: { name: "", address: "", notes: "", contacts: [] } })} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add site</button>}
        </div>
      </div>
      {editing && !editing.id && <div className="mb-3">{form}</div>}
      {sites.length === 0 && !editing ? <p className="text-muted text-body">No sites</p> : (
        <div className="space-y-1.5">
          {sites.map((s) => {
            const open = selectedId === s.id;
            const projects = detail.projects.filter((p) => s.projectIds.includes(p.id));
            return (
              <div key={s.id} className="rounded-xl" style={open ? { background: "rgba(59,130,246,0.08)", border: "1px solid rgba(59,130,246,0.25)" } : G.subtle}>
                <button onClick={() => onSelect(open ? null : s.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left cursor-pointer">
                  {open ? <ChevronDown className="w-3.5 h-3.5 text-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-muted" />}
                  <span className="min-w-0 flex-1"><span className="block text-[14px] font-bold truncate text-ink">{s.name}</span>{s.address && <span className="block text-muted text-meta truncate">{s.address}</span>}</span>
                  {!tech && s.camsZoneId != null && <span className="text-meta font-bold px-1.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 flex-shrink-0" title={`This site is linked to CAMS (site #${s.camsZoneId} there)`}>In CAMS</span>}
                  <span className="text-muted text-meta flex-shrink-0">{projects.length} project{projects.length === 1 ? "" : "s"}{s.camsZoneId != null && camsDevices.state === "ok" && ` · ${(camsDevices.sites[s.id] || []).length} installed`}</span>
                </button>
                {open && (editing?.id === s.id ? <div className="px-3 pb-3">{form}</div> : (
                  <div className="px-3 pb-3 space-y-3">
                    {!tech && <div className="flex gap-2">
                      <button onClick={() => setEditing({ id: s.id, draft: { name: s.name, address: s.address, notes: s.notes, contacts: s.contacts } })} className="h-7 px-2.5 rounded-lg text-ink text-meta font-bold cursor-pointer flex items-center gap-1" style={G.btn}><Pencil className="w-3 h-3" /> Edit</button>
                      {s.camsZoneId == null && <button onClick={() => setRemoving(s)} className="h-7 px-2.5 rounded-lg text-rose-400 text-meta font-bold cursor-pointer flex items-center gap-1" style={G.btn}><Trash2 className="w-3 h-3" /> Remove</button>}
                    </div>}
                    {s.notes && <p className="text-fg-2 text-body whitespace-pre-wrap">{s.notes}</p>}
                    {!tech && s.contacts.length > 0 && <div><p className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">Contacts</p>{s.contacts.map((c, i) => <div key={i} className="mb-1"><p className="text-ink text-body font-bold">{c.name}{c.title && <span className="text-muted font-normal"> · {c.title}</span>}</p><ContactLinks email={c.email} phone={c.phone} /></div>)}</div>}
                    <div><p className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">Projects</p>{projects.length === 0 ? <p className="text-muted text-body">None</p> : projects.map((p) => <button key={p.id} onClick={() => openProject(p.id)} className="block text-blue-300 hover:text-ink text-body font-bold cursor-pointer text-left">{p.name}</button>)}</div>
                    {s.camsZoneId != null && <SiteCamsDevices state={camsDevices.state === "unlinked" ? "error" : camsDevices.state} camsUrl={camsDevices.camsUrl} devices={camsDevices.sites[s.id] || []} />}
                  </div>
                ))}
              </div>
            );
          })}
          {camsDevices.state === "ok" && camsDevices.unsited.length > 0 && (
            <div className="rounded-xl" style={G.subtle}>
              <button onClick={() => setUnsitedOpen(!unsitedOpen)} className="w-full flex items-center gap-2 px-3 py-2 text-left cursor-pointer">
                {unsitedOpen ? <ChevronDown className="w-3.5 h-3.5 text-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-muted" />}
                <span className="min-w-0 flex-1 block text-[14px] font-bold truncate text-muted" title="Devices CAMS has for this client with no site there">No site in CAMS</span>
                <span className="text-muted text-meta flex-shrink-0">{camsDevices.unsited.length} installed</span>
              </button>
              {unsitedOpen && <div className="px-3 pb-3"><SiteCamsDevices state="ok" camsUrl={camsDevices.camsUrl} devices={camsDevices.unsited} /></div>}
            </div>
          )}
        </div>
      )}
      {removing && <ConfirmDialog open title={`Remove ${removing.name}?`} message="The site is deleted. Anything pointing at it (devices, projects, requests, inventory with the client) moves to the client's site of the same name, otherwise to No site." confirmLabel="Remove" onConfirm={() => removeSite(removing)} onCancel={() => setRemoving(null)} />}
    </div>
  );
}

// INT-26: a linked site's installed equipment, as CAMS has it: name, type and serial, with a link to CAMS.
function SiteCamsDevices({ state, camsUrl, devices }: { state: "loading" | "ok" | "error"; camsUrl?: string; devices: CamsSiteDevice[] }) {
  return (
    <div><p className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">Installed equipment{state === "ok" && ` (${devices.length})`}</p>
      {state === "loading" ? <p className="text-muted text-body flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Loading from CAMS…</p>
        : state === "error" ? <p className="text-amber-400 text-body">Couldn't load from CAMS</p>
        : devices.length === 0 ? <p className="text-muted text-body">None yet</p> : (
          <div className="max-h-56 overflow-y-auto space-y-0.5">{devices.map((d) => <div key={d.id} className="flex items-center gap-2 text-meta"><Cpu className="w-3 h-3 text-muted flex-shrink-0" /><span className="text-ink font-bold truncate">{d.name}</span><span className="text-muted truncate">{d.type}</span>{d.serialNumber && <span className="text-muted font-mono truncate">{d.serialNumber}</span>}{camsUrl && <a href={camsUrl} target="_blank" rel="noopener noreferrer" className="text-c-link hover:underline flex items-center gap-0.5 ml-auto flex-shrink-0">Open in CAMS <ExternalLink className="w-2.5 h-2.5" /></a>}</div>)}</div>
        )}
    </div>
  );
}
