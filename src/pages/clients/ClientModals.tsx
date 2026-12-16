import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { clsx } from "clsx";
import { AlertTriangle, Loader2, Plus, Trash2, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { clientLabel, clientMatches } from "../../lib/utils";
import type { ClientContact, ClientMergePreview, ClientSlaInput, ClientSummary } from "../../types";
import { setClientLogos, useClientLogos } from "../../components/ClientLogo";
import { ClientLogoFields, logoDraftOf, logoInputOf, type LogoDraft } from "./ClientLogoFields";

export const apiErrorText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;

export const inputCls = "w-full h-9 rounded-xl px-3 text-[14px] text-white placeholder:text-[#8b949e] focus:outline-none";
const labelCls = "block text-[#8b949e] text-label font-extrabold uppercase tracking-widest mb-1";

export function Modal({ title, onClose, children, width = 480 }: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5" style={{ ...G.liquidGlass, maxWidth: width, background: "rgba(7,12,26,0.94)" }}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-white text-[16px] font-extrabold">{title}</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        {children}
      </motion.div>
    </div>
  );
}

const blankContact = (): ClientContact => ({ name: "", title: "", email: "", phone: "" });

// The maintenance SLA question (EEST-015): Yes / No (No by default); for Yes, a start date, an
// optional end date and visits per year (4 = every 3 months). Used by Add client, Edit and the
// client page's SLA switch.
export interface SlaDraft { has: boolean; start: string; end: string; visitsPerYear: number }
export const SLA_VISIT_OPTIONS: [number, string][] = [[12, "12 (monthly)"], [6, "6 (every 2 months)"], [4, "4 (every 3 months)"], [3, "3 (every 4 months)"], [2, "2 (every 6 months)"], [1, "1 (yearly)"]];
export const slaDraftOf = (c?: ClientSummary): SlaDraft => ({ has: !!c?.sla?.on, start: c?.sla?.start ?? "", end: c?.sla?.end ?? "", visitsPerYear: c?.sla?.visitsPerYear ?? 4 });
export const slaInputOf = (d: SlaDraft): ClientSlaInput => (d.has ? { has: true, start: d.start, end: d.end || null, visitsPerYear: d.visitsPerYear } : { has: false });
export const slaDraftError = (d: SlaDraft) => (!d.has ? null : !d.start ? "Enter the SLA's start date" : d.end && d.end < d.start ? "The SLA can't end before it starts" : null);

export function SlaFields({ value, onChange }: { value: SlaDraft; onChange: (d: SlaDraft) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-white text-body font-extrabold">Does this client have a maintenance SLA?</p>
      <div className="flex gap-2">
        {([[false, "No"], [true, "Yes"]] as const).map(([v, label]) => (
          <button key={label} type="button" onClick={() => onChange({ ...value, has: v })} className={clsx("h-8 px-4 rounded-lg text-body font-bold cursor-pointer", value.has === v ? "text-white" : "text-[#8b949e]")} style={value.has === v ? { background: "#3b82f6" } : G.btn}>{label}</button>
        ))}
      </div>
      {value.has && (
        <div className="grid grid-cols-3 gap-2">
          <div><label className={labelCls}>Start *</label><input type="date" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} className={inputCls} style={G.input} /></div>
          <div><label className={labelCls}>End</label><input type="date" value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} className={inputCls} style={G.input} /></div>
          <div><label className={labelCls}>Visits per year</label>
            <select value={value.visitsPerYear} onChange={(e) => onChange({ ...value, visitsPerYear: Number(e.target.value) })} className={clsx(inputCls, "cursor-pointer")} style={{ ...G.input, background: "#0d1117" }}>
              {SLA_VISIT_OPTIONS.map(([n, label]) => <option key={n} value={n}>{label}</option>)}
            </select>
          </div>
        </div>
      )}
      {value.has && <p className="text-[#8b949e] text-meta">Sent to CAMS, where it sets how often this client's devices are due for service. Leave End empty for an SLA with no end date.</p>}
    </div>
  );
}

// The client page's SLA switch opens this: the same fields, saved on their own.
export function SlaModal({ client, onClose, onSaved }: { client: ClientSummary; onClose: () => void; onSaved: () => void }) {
  const [sla, setSla] = useState<SlaDraft>(() => slaDraftOf(client));
  const [saving, setSaving] = useState(false);
  const error = slaDraftError(sla);
  const save = async () => {
    if (error || saving) return;
    setSaving(true);
    try { await API.clients.update(client.id, { sla: slaInputOf(sla) }); toast.success("Maintenance SLA saved"); onSaved(); }
    catch (err) { toast.error(apiErrorText(err, "Failed to save the SLA")); setSaving(false); }
  };
  return (
    <Modal title={`Maintenance SLA: ${client.name}`} onClose={onClose}>
      <div className="space-y-4">
        <SlaFields value={sla} onChange={setSla} />
        {error && <p className="text-amber-300 text-meta">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button type="button" onClick={save} disabled={!!error || saving} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#3b82f6" }}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Save</button>
        </div>
      </div>
    </Modal>
  );
}

// Add client and Edit client share one short form (EEST-010): name, code and contacts, each with a
// "receives approval requests" tick, and the maintenance SLA question (EEST-015); adding also takes
// a first site.
export function ClientFormModal({ client, onClose, onSaved }: { client?: ClientSummary; onClose: () => void; onSaved: (c: ClientSummary) => void }) {
  const editing = !!client;
  const [name, setName] = useState(client?.name ?? "");
  const [code, setCode] = useState(client?.code ?? "");
  const [contacts, setContacts] = useState<ClientContact[]>(() => (client?.contacts.length ? client.contacts.map((c) => ({ ...c })) : [blankContact()]));
  const [site, setSite] = useState({ name: "", address: "" });
  const [sla, setSla] = useState<SlaDraft>(() => slaDraftOf(client));
  const [saving, setSaving] = useState(false);
  // Optional when adding (INT-8): invite the first client admin to the CAMS portal.
  const [portal, setPortal] = useState({ on: false, firstName: "", lastName: "", email: "" });
  // INT-7: the client's logos, saved with the client.
  const allLogos = useClientLogos();
  const savedLogos = client ? allLogos[client.id] : undefined;
  const [logos, setLogos] = useState<LogoDraft>(() => logoDraftOf(savedLogos));
  useEffect(() => { if (savedLogos) setLogos((d) => (Object.keys(d.changed).length ? d : logoDraftOf(savedLogos))); }, [savedLogos]);
  // INT-9: CAMS shows a client by its code, so a new client (created in CAMS too) or a linked one needs one.
  const [camsOn, setCamsOn] = useState(false);
  useEffect(() => { API.cams.status().then((s) => setCamsOn(s.configured)).catch(() => setCamsOn(false)); }, []);
  const codeRequired = editing ? !!client?.camsLinked : camsOn;
  const slaError = slaDraftError(sla);
  const portalError = !portal.on ? null : !portal.firstName.trim() || !portal.lastName.trim() ? "Enter the portal user's first and last name" : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(portal.email.trim()) ? "Enter a valid email for the portal user" : null;
  const setContact = (i: number, patch: Partial<ClientContact>) => setContacts(contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    if (codeRequired && !code.trim()) { toast.error(editing ? "This client is linked to CAMS, which shows it by its code: enter the code" : "Enter the client's code: the client is created in CAMS, which shows it by its code"); return; }
    if (slaError) { toast.error(slaError); return; }
    if (!editing && portalError) { toast.error(portalError); return; }
    setSaving(true);
    const list = contacts.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), title: (c.title || "").trim(), email: (c.email || "").trim(), phone: (c.phone || "").trim(), ...(c.approver ? { approver: true } : {}) }));
    try {
      const c = editing
        ? await API.clients.update(client!.id, { name: name.trim(), code: code.trim(), contacts: list, sla: slaInputOf(sla) })
        : await API.clients.create({ name: name.trim(), code: code.trim() || undefined, contacts: list, sla: slaInputOf(sla), site: site.name.trim() ? { name: site.name.trim(), address: site.address.trim() } : undefined });
      toast.success(editing ? "Client saved" : "Client added");
      const logoInput = logoInputOf(logos);
      if (logoInput) {
        try { setClientLogos(c.id, await API.clients.saveLogos(c.id, logoInput)); }
        catch (err) { toast.error(`The client was saved, but the logos weren't: ${apiErrorText(err, "Failed to save the logos")}`); }
      }
      if (!editing && portal.on) {
        try {
          await API.camsUsers.invite({ client: c.id, firstName: portal.firstName.trim(), lastName: portal.lastName.trim(), email: portal.email.trim(), role: "client_admin" });
          toast.success(`CAMS invite sent to ${portal.email.trim()}`);
        } catch (err) { toast.error(`The client was added, but the CAMS invite wasn't sent: ${apiErrorText(err, "CAMS couldn't be reached")}. Try again from the client's Portal users tab.`); }
      }
      onSaved(c);
    } catch (err) { toast.error(apiErrorText(err, editing ? "Failed to save client" : "Failed to add client")); setSaving(false); }
  };
  const field = (label: string, value: string, onChange: (v: string) => void, placeholder = "", type = "text") => (
    <div><label className={labelCls}>{label}</label><input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={inputCls} style={G.input} /></div>
  );
  return (
    <Modal title={editing ? "Edit client" : "Add client"} onClose={onClose} width={560}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-[1fr_120px] gap-3">{field(client?.fullNameNeeded ? "Full name *" : "Name *", name, setName, "e.g. Kingston Wharves Limited")}{field(codeRequired ? "Code *" : "Code", code, (v) => setCode(v.toUpperCase()), "e.g. KWL")}</div>
        {codeRequired && <p className="text-[#8b949e] text-meta -mt-2">CAMS shows the client by its code (up to 10 letters or digits); the full name is shown there to E-Tech staff only.</p>}
        <div>
          <p className="text-white text-body font-extrabold mb-2">Contacts</p>
          <div className="space-y-2">
            {contacts.map((c, i) => (
              <div key={i} className="rounded-xl p-2.5 space-y-2" style={G.subtle}>
                <div className="grid grid-cols-2 gap-2">
                  <input value={c.name} onChange={(e) => setContact(i, { name: e.target.value })} placeholder="Name" className={inputCls} style={G.input} />
                  <input value={c.title || ""} onChange={(e) => setContact(i, { title: e.target.value })} placeholder="Title" className={inputCls} style={G.input} />
                  <input type="email" value={c.email || ""} onChange={(e) => setContact(i, { email: e.target.value })} placeholder="Email" className={inputCls} style={G.input} />
                  <input value={c.phone || ""} onChange={(e) => setContact(i, { phone: e.target.value })} placeholder="Phone" className={inputCls} style={G.input} />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-meta text-[#c9d1d9] cursor-pointer" title="Change orders sent to this client are emailed to the contacts ticked here (or to every contact with an email when none is ticked)."><input type="checkbox" checked={!!c.approver} onChange={(e) => setContact(i, { approver: e.target.checked })} /> Receives approval requests</label>
                  <button type="button" onClick={() => setContacts(contacts.filter((_, j) => j !== i))} className="text-rose-400 text-meta cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Remove</button>
                </div>
              </div>
            ))}
            <button type="button" onClick={() => setContacts([...contacts, blankContact()])} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add contact</button>
          </div>
        </div>
        <SlaFields value={sla} onChange={setSla} />
        <ClientLogoFields value={logos} onChange={setLogos} />
        {!editing && (
          <div>
            <p className="text-white text-body font-extrabold mb-2">First site</p>
            <div className="grid grid-cols-2 gap-2">{field("Site name", site.name, (v) => setSite({ ...site, name: v }), "e.g. Head Office")}{field("Address", site.address, (v) => setSite({ ...site, address: v }))}</div>
          </div>
        )}
        {!editing && (
          <div>
            <label className="flex items-center gap-2 text-white text-body font-extrabold cursor-pointer"><input type="checkbox" checked={portal.on} onChange={(e) => setPortal({ ...portal, on: e.target.checked })} /> Portal users: invite the first client admin to CAMS (optional)</label>
            {portal.on && (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-2 gap-2">{field("First name *", portal.firstName, (v) => setPortal({ ...portal, firstName: v }))}{field("Last name *", portal.lastName, (v) => setPortal({ ...portal, lastName: v }))}</div>
                {field("Email *", portal.email, (v) => setPortal({ ...portal, email: v }), "name@client.com", "email")}
                <p className="text-[#8b949e] text-meta">The client is created in CAMS and CAMS emails them an invite to set their password. More people can be added later from Portal users.</p>
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button type="submit" disabled={!name.trim() || saving} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#3b82f6" }}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{editing ? "Save" : "Add client"}</button>
        </div>
      </form>
    </Modal>
  );
}

// Merge: pick the duplicate to fold into this client, see what will move, then confirm.
export function MergeClientModal({ client, onClose, onMerged }: { client: ClientSummary; onClose: () => void; onMerged: () => void }) {
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [q, setQ] = useState("");
  const [fromId, setFromId] = useState<string | null>(null);
  const [preview, setPreview] = useState<ClientMergePreview | null>(null);
  const [merging, setMerging] = useState(false);
  useEffect(() => { API.clients.list({ archived: true }).then((l) => setClients(l.filter((c) => c.id !== client.id))).catch(() => toast.error("Failed to load clients")); }, [client.id]);
  useEffect(() => {
    setPreview(null);
    if (!fromId) return;
    API.clients.mergePreview(client.id, fromId).then(setPreview).catch((err) => toast.error(apiErrorText(err, "Failed to preview merge")));
  }, [client.id, fromId]);
  const matches = useMemo(() => clients.filter((c) => clientMatches(c, q)).slice(0, 30), [clients, q]);

  const merge = async () => {
    if (!fromId || merging) return;
    setMerging(true);
    try { const r = await API.clients.merge(client.id, fromId); toast.success(`Merged: ${r.movedProjects} project${r.movedProjects === 1 ? "" : "s"} moved`); onMerged(); }
    catch (err) { toast.error(apiErrorText(err, "Failed to merge clients")); setMerging(false); }
  };

  return (
    <Modal title={`Merge into ${clientLabel(client)}`} onClose={onClose} width={520}>
      {!preview ? (
        <div className="space-y-2">
          <p className="text-[#8b949e] text-body">Pick the duplicate client to fold into this one.</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or code" className={inputCls} style={G.input} autoFocus />
          <div className="max-h-72 overflow-y-auto rounded-xl" style={G.subtle}>
            {matches.length === 0 ? <p className="text-[#8b949e] text-body p-3">No other clients</p> : matches.map((c) => (
              <button key={c.id} onClick={() => setFromId(c.id)} className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-white/[0.05] cursor-pointer" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span className="text-white text-body font-bold truncate">{clientLabel(c)}{c.archived && <span className="text-[#8b949e] font-normal"> · archived</span>}</span>
                <span className="text-[#8b949e] text-meta flex-shrink-0">{c.projectCount} project{c.projectCount === 1 ? "" : "s"}</span>
              </button>
            ))}
          </div>
          {fromId && <p className="text-[#8b949e] text-meta flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Checking what will move…</p>}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl p-3 flex gap-2" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.25)" }}>
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <p className="text-amber-200 text-body"><b>{clientLabel(preview.from)}</b> will be deleted and everything below moves to <b>{clientLabel(client)}</b>. This can't be undone.</p>
          </div>
          <MoveList title="Projects" items={preview.projects.map((p) => p.name)} />
          <MoveList title="Sites" items={preview.sites.map((s) => (s.mergesInto ? `${s.name} → joins ${s.mergesInto}` : s.name))} />
          <MoveList title="Contacts" items={preview.contacts} />
          <div className="flex gap-2 pt-1">
            <button onClick={() => { setFromId(null); setPreview(null); }} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Back</button>
            <button onClick={merge} disabled={merging} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#f43f5e" }}>{merging && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Merge</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function MoveList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest mb-1">{title} ({items.length})</p>
      {items.length === 0 ? <p className="text-[#8b949e] text-body">None</p> : <ul className="text-white text-body space-y-0.5 max-h-32 overflow-y-auto">{items.map((t, i) => <li key={i}>· {t}</li>)}</ul>}
    </div>
  );
}
