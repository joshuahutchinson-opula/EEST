import { useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { clsx } from "clsx";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import type { ClientContact, ClientSlaInput, ClientSummary } from "../../types";
import { setClientLogos, useClientLogos } from "../../components/ClientLogo";
import { ClientLogoFields, logoDraftOf, logoInputOf, type LogoDraft } from "./ClientLogoFields";
import { siteNameCase } from "../../lib/utils";
import { LinkLeadsPicker } from "./LinkLeads";

export const apiErrorText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;

export const inputCls = "w-full h-9 rounded-xl px-3 text-[14px] text-ink placeholder:text-muted focus:outline-none";
const labelCls = "block text-muted text-label font-extrabold uppercase tracking-widest mb-1";

export function Modal({ title, onClose, children, width = 480 }: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5" style={{ ...G.liquidGlass, maxWidth: width, background: "rgba(var(--panel),0.94)" }}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-ink text-[16px] font-extrabold">{title}</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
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
      <p className="text-ink text-body font-extrabold">Does this client have a maintenance SLA?</p>
      <div className="flex gap-2">
        {([[false, "No"], [true, "Yes"]] as const).map(([v, label]) => (
          <button key={label} type="button" onClick={() => onChange({ ...value, has: v })} className={clsx("h-8 px-4 rounded-lg text-body font-bold cursor-pointer", value.has === v ? "text-on-solid" : "text-muted")} style={value.has === v ? { background: "var(--color-solid-blue)" } : G.btn}>{label}</button>
        ))}
      </div>
      {value.has && (
        <div className="grid grid-cols-3 gap-2">
          <div><label className={labelCls}>Start *</label><input type="date" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} className={inputCls} style={G.input} /></div>
          <div><label className={labelCls}>End</label><input type="date" value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} className={inputCls} style={G.input} /></div>
          <div><label className={labelCls}>Visits per year</label>
            <select value={value.visitsPerYear} onChange={(e) => onChange({ ...value, visitsPerYear: Number(e.target.value) })} className={clsx(inputCls, "cursor-pointer")} style={{ ...G.input, background: "var(--color-canvas)" }}>
              {SLA_VISIT_OPTIONS.map(([n, label]) => <option key={n} value={n}>{label}</option>)}
            </select>
          </div>
        </div>
      )}
      {value.has && <p className="text-muted text-meta">Sent to CAMS, where it sets how often this client's devices are due for service. Leave End empty for an SLA with no end date.</p>}
    </div>
  );
}

// Add client and Edit client share one short form (EEST-010): name, code and contacts, each with a
// "receives approval requests" tick, and the maintenance SLA question (EEST-015); adding also takes
// the client's sites (EEST-041), each created as a client site and sent to CAMS as that client's site.
export function ClientFormModal({ client, onClose, onSaved }: { client?: ClientSummary; onClose: () => void; onSaved: (c: ClientSummary) => void }) {
  const editing = !!client;
  const [name, setName] = useState(client?.name ?? "");
  const [code, setCode] = useState(client?.code ?? "");
  const [contacts, setContacts] = useState<ClientContact[]>(() => (client?.contacts.length ? client.contacts.map((c) => ({ ...c })) : [blankContact()]));
  const [sites, setSites] = useState([{ name: "", address: "" }]);
  const setSiteRow = (i: number, patch: Partial<{ name: string; address: string }>) => setSites(sites.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const [sla, setSla] = useState<SlaDraft>(() => slaDraftOf(client));
  const [saving, setSaving] = useState(false);
  // Adding: leads that are this client (their deals and contacts attach to it).
  const [leadNames, setLeadNames] = useState<string[]>([]);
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
        : await API.clients.create({ name: name.trim(), code: code.trim() || undefined, contacts: list, sla: slaInputOf(sla), sites: sites.filter((s) => s.name.trim()).map((s) => ({ name: s.name.trim(), address: s.address.trim() })) });
      toast.success(editing ? "Client saved" : "Client added");
      if (!editing && leadNames.length) {
        try {
          const r = await API.clients.linkLeads(c.id, leadNames);
          toast.success(`${r.linkedDeals} deal${r.linkedDeals === 1 ? "" : "s"} linked to ${c.name}`);
        } catch (err) { toast.error(`The client was added, but the leads weren't linked: ${apiErrorText(err, "Failed to link leads")}. Use Link to client on the deal.`); }
      }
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
  const field = (label: string, value: string, onChange: (v: string) => void, placeholder = "", type = "text", onBlur?: () => void) => (
    <div><label className={labelCls}>{label}</label><input type={type} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={placeholder} className={inputCls} style={G.input} /></div>
  );
  return (
    <Modal title={editing ? "Edit client" : "Add client"} onClose={onClose} width={560}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-[1fr_120px] gap-3">{field(client?.fullNameNeeded ? "Full name *" : "Name *", name, setName, "e.g. Kingston Wharves Limited")}{field(codeRequired ? "Code *" : "Code", code, (v) => setCode(v.toUpperCase()), "e.g. KWL")}</div>
        {codeRequired && <p className="text-muted text-meta -mt-2">CAMS shows the client by its code (up to 10 letters or digits); the full name is shown there to E-Tech staff only.</p>}
        <div>
          <p className="text-ink text-body font-extrabold mb-2">Contacts</p>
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
                  <label className="flex items-center gap-1.5 text-meta text-fg-2 cursor-pointer" title="Change orders sent to this client are emailed to the contacts ticked here (or to every contact with an email when none is ticked)."><input type="checkbox" checked={!!c.approver} onChange={(e) => setContact(i, { approver: e.target.checked })} /> Receives approval requests</label>
                  <button type="button" onClick={() => setContacts(contacts.filter((_, j) => j !== i))} className="text-rose-400 text-meta cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Remove</button>
                </div>
              </div>
            ))}
            <button type="button" onClick={() => setContacts([...contacts, blankContact()])} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add contact</button>
          </div>
        </div>
        {!editing && <LinkLeadsPicker clientName={name} selected={leadNames} onChange={setLeadNames} />}
        <SlaFields value={sla} onChange={setSla} />
        <ClientLogoFields clientId={client?.id} value={logos} onChange={setLogos} />
        {!editing && (
          <div>
            <p className="text-ink text-body font-extrabold mb-2">Sites</p>
            <div className="space-y-2">
              {sites.map((s, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                  {field("Site name", s.name, (v) => setSiteRow(i, { name: v }), i === 0 ? "e.g. Head Office" : "", "text", () => setSiteRow(i, { name: siteNameCase(s.name) }))}
                  {field("Address", s.address, (v) => setSiteRow(i, { address: v }))}
                  {sites.length > 1
                    ? <button type="button" onClick={() => setSites(sites.filter((_, j) => j !== i))} className="h-10 px-2 text-rose-400 text-meta cursor-pointer flex items-center gap-1" title="Remove this site"><Trash2 className="w-3 h-3" /> Remove</button>
                    : <span />}
                </div>
              ))}
              <button type="button" onClick={() => setSites([...sites, { name: "", address: "" }])} className="text-blue-400 text-meta font-bold cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add another site</button>
            </div>
          </div>
        )}
        {!editing && (
          <div>
            <label className="flex items-center gap-2 text-ink text-body font-extrabold cursor-pointer"><input type="checkbox" checked={portal.on} onChange={(e) => setPortal({ ...portal, on: e.target.checked })} /> Portal users: invite the first client admin to CAMS (optional)</label>
            {portal.on && (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-2 gap-2">{field("First name *", portal.firstName, (v) => setPortal({ ...portal, firstName: v }))}{field("Last name *", portal.lastName, (v) => setPortal({ ...portal, lastName: v }))}</div>
                {field("Email *", portal.email, (v) => setPortal({ ...portal, email: v }), "name@client.com", "email")}
                <p className="text-muted text-meta">The client is created in CAMS and CAMS emails them an invite to set their password. More people can be added later from Portal users.</p>
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button type="submit" disabled={!name.trim() || saving} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "var(--color-solid-blue)" }}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{editing ? "Save" : "Add client"}</button>
        </div>
      </form>
    </Modal>
  );
}
