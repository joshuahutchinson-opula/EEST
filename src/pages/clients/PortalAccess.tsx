import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, HardHat, Loader2, Mail, Plus, ShieldAlert, Star, Trash2, UserCheck, UserX } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../../api";
import { DemoChip } from "../../components/DemoChip";
import { G } from "../../lib/constants";
import { useAutoTutorial } from "../../lib/contexts";
import { fmtDateFull } from "../../lib/utils";
import type { ContractorCompany, ContractorContact, ContractorInput, PortalAccess, PortalReviewUser, TutorialStep } from "../../types";

// Contractors (F25, Item D, admins only): adding a company (one short form that invites its main
// contact), each company's details and its named portal people, one-click deactivation, and the
// Review access list for people who had access through their company's email domain.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;
const input = "h-8 rounded-lg px-2 text-body text-white";
const label = "block text-[#8b949e] text-meta font-bold";
const DAY = 86_400_000;

export const CONTRACTORS_STEPS: TutorialStep[] = [
  { target: "contractors-add", title: "Add a contractor", description: "One short form: company name, trade, and the main contact's name, email and phone. Saving adds the company and emails the main contact an invite to the E-Tech portal, where they sign in with a 6-digit code (no password). More has other contacts (records only, no access), the insurance certificate's expiry (admins are reminded 30 days before) and notes." },
  { target: "contractors-review", title: "Review access", description: "Portal access is for named people only. People who got access through their company's email domain keep it until you review them here: Keep them, or Remove to sign them out at once." },
  { target: "contractors-list", title: "Companies and their people", description: "Open a company to edit its details and see who can sign in. Invite more people by name and email, make someone the main contact, resend an invite or deactivate a person. The main contact can also add and remove their own colleagues from the portal. Deactivate a whole company with one click: everyone at it is signed out at once and can't sign in. Sessions otherwise last 14 days. To give a company work, link it on a project's Subcontractors tab and assign it devices or tasks; it's emailed \"You've been added to <project>\" (never any prices)." },
];

// The company's named portal people.
function PortalPeople({ id, onChange }: { id: string; onChange: () => void }) {
  const [data, setData] = useState<PortalAccess | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => API.externalAccess.get("contractors", id).then(setData).catch(() => setData(null)), [id]);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;
  const after = () => { load(); onChange(); };
  const invite = async () => {
    setBusy(true);
    try { const u = await API.externalAccess.invite("contractors", id, email.trim(), name.trim()); setEmail(""); setName(""); after(); toast.success(u.emailed ? `Invite emailed to ${u.email}` : `${u.email} can now sign in (invite email not configured)`); }
    catch (e) { toast.error(errText(e, "Failed to invite")); }
    setBusy(false);
  };
  const update = async (userId: string, body: { active?: boolean; isMainContact?: boolean }, ok: string) => {
    try { await API.externalAccess.updateUser(userId, body); after(); toast.success(ok); }
    catch (e) { toast.error(errText(e, "Failed to save")); }
  };
  const resend = async (userId: string) => {
    try { const r = await API.externalAccess.resend(userId); toast.success(r.emailed ? "Invite sent again" : "Invite email not configured"); }
    catch (e) { toast.error(errText(e, "Failed to resend")); }
  };
  return (
    <div className="space-y-2">
      <p className="text-white text-body font-extrabold">People who can sign in</p>
      <p className="text-[#8b949e] text-meta">Named people only. They see just the projects this company has devices or tasks on, with their own devices, tasks and paperwork, never prices.</p>
      <div className="space-y-1.5">
        {data.users.length === 0 ? <p className="text-[#8b949e] text-body">No one invited yet.</p> : data.users.map((u) => (
          <div key={u.id} className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg" style={{ background: "rgba(255,255,255,0.03)" }}>
            <div className="min-w-0">
              <p className={clsx("text-body font-bold truncate flex items-center gap-1.5", u.active ? "text-white" : "text-[#8b949e] line-through")}>
                {u.name || u.email}{u.name && <span className="text-[#8b949e] font-normal"> · {u.email}</span>}
                {u.isMainContact && <span className="text-meta font-bold text-amber-300 no-underline">Main contact</span>}
                {u.needsAccessReview && <span className="text-meta font-bold text-rose-300">To review</span>}
              </p>
              <p className="text-[#8b949e] text-meta">{u.lastLogin ? `Last signed in ${fmtDateFull(u.lastLogin)}` : u.invitedAt ? `Invited ${fmtDateFull(u.invitedAt)}${u.invitedBy ? ` by ${u.invitedBy}` : ""}, not signed in yet` : ""}</p>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {u.active && !u.isMainContact && <button onClick={() => update(u.id, { isMainContact: true }, `${u.name || u.email} is now the main contact`)} title="Make main contact" className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}><Star className="w-3.5 h-3.5 text-amber-300" /></button>}
              {u.active && !u.lastLogin && <button onClick={() => resend(u.id)} title="Send the invite again" className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}><Mail className="w-3.5 h-3.5 text-[#8b949e]" /></button>}
              <button onClick={() => update(u.id, { active: !u.active }, u.active ? "Deactivated: signed out and can't sign in" : "Reactivated")} title={u.active ? "Deactivate (signs them out now)" : "Reactivate"} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}>{u.active ? <UserX className="w-3.5 h-3.5 text-rose-400" /> : <UserCheck className="w-3.5 h-3.5 text-emerald-400" />}</button>
            </div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className={input} style={G.input} />
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" type="email" className={input} style={G.input} />
        <button onClick={invite} disabled={busy || !email.trim() || !name.trim()} className="h-8 px-3 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1" style={{ background: "#10b981" }}>{busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />} Invite</button>
      </div>
    </div>
  );
}

// Other contacts: records on the company (name, role, email, phone), not portal access.
function ContactsEditor({ value, onChange }: { value: ContractorContact[]; onChange: (v: ContractorContact[]) => void }) {
  const set = (i: number, k: keyof ContractorContact, v: string) => onChange(value.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  return (
    <div className="space-y-1.5">
      {value.map((c, i) => (
        <div key={i} className="grid grid-cols-2 sm:grid-cols-[1fr_0.8fr_1fr_0.8fr_auto] gap-1.5">
          <input value={c.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Name" className={input} style={G.input} />
          <input value={c.role} onChange={(e) => set(i, "role", e.target.value)} placeholder="Role (e.g. Accounts)" className={input} style={G.input} />
          <input value={c.email} onChange={(e) => set(i, "email", e.target.value)} placeholder="Email" className={input} style={G.input} />
          <input value={c.phone} onChange={(e) => set(i, "phone", e.target.value)} placeholder="Phone" className={input} style={G.input} />
          <button onClick={() => onChange(value.filter((_, j) => j !== i))} title="Remove" className="h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer hover:bg-rose-500/10"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
        </div>
      ))}
      <button onClick={() => onChange([...value, { name: "", role: "", email: "", phone: "" }])} className="text-meta font-bold text-blue-400 cursor-pointer flex items-center gap-1"><Plus className="w-3 h-3" /> Add a contact</button>
    </div>
  );
}

const EMPTY: ContractorInput = { name: "", trade: "", contactName: "", contactEmail: "", contactPhone: "", otherContacts: [], insuranceExpiry: "", notes: "" };

function AddContractorForm({ onAdded, onCancel }: { onAdded: (id: string) => void; onCancel: () => void }) {
  const [f, setF] = useState<ContractorInput>(EMPTY);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof ContractorInput>(k: K, v: ContractorInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const ready = f.name.trim() && f.contactName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.contactEmail.trim());
  const save = async () => {
    setBusy(true);
    try {
      const c = await API.externalAccess.createContractor({ ...f, insuranceExpiry: f.insuranceExpiry || null, otherContacts: (f.otherContacts ?? []).filter((x) => x.name.trim() || x.email.trim() || x.phone.trim()) });
      toast.success(c.emailed ? `${c.name} added. Invite emailed to ${f.contactEmail.trim()}` : `${c.name} added. ${f.contactEmail.trim()} can sign in (invite email not configured)`);
      onAdded(c.id);
    } catch (e) { toast.error(errText(e, "Failed to add the contractor")); }
    setBusy(false);
  };
  return (
    <div className="rounded-2xl p-4 space-y-3" style={G.card}>
      <p className="text-white text-[15px] font-extrabold">Add contractor</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className={label}>Company name<input value={f.name} onChange={(e) => set("name", e.target.value)} className={clsx(input, "w-full mt-1")} style={G.input} autoFocus /></label>
        <label className={label}>Trade<input value={f.trade} onChange={(e) => set("trade", e.target.value)} placeholder="e.g. Electrical, Cabling" className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <label className={label}>Main contact's name<input value={f.contactName} onChange={(e) => set("contactName", e.target.value)} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <label className={label}>Main contact's email<input type="email" value={f.contactEmail} onChange={(e) => set("contactEmail", e.target.value)} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <label className={label}>Main contact's phone<input type="tel" value={f.contactPhone} onChange={(e) => set("contactPhone", e.target.value)} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
      </div>
      <button onClick={() => setMore(!more)} className="text-meta font-bold text-[#8b949e] hover:text-white cursor-pointer flex items-center gap-1">{more ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />} More</button>
      {more && (
        <div className="space-y-2">
          <p className={label}>Other contacts <span className="font-normal">(records only: they don't get portal access)</span></p>
          <ContactsEditor value={f.otherContacts ?? []} onChange={(v) => set("otherContacts", v)} />
          <label className={clsx(label, "max-w-[220px]")}>Insurance certificate expires<input type="date" value={f.insuranceExpiry ?? ""} onChange={(e) => set("insuranceExpiry", e.target.value)} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
          <label className={label}>Notes<textarea value={f.notes} onChange={(e) => set("notes", e.target.value)} rows={2} className="w-full mt-1 rounded-lg p-2 text-body text-white" style={G.input} /></label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={busy || !ready} className="h-8 px-4 rounded-lg text-white text-body font-bold cursor-pointer disabled:opacity-40 flex items-center gap-1" style={{ background: "#10b981" }}>{busy && <Loader2 className="w-3 h-3 animate-spin" />} Save and send invite</button>
        <button onClick={onCancel} className="h-8 px-3 rounded-lg text-body font-bold text-[#8b949e] cursor-pointer" style={G.btn}>Cancel</button>
        <p className="text-[#8b949e] text-meta">The main contact is emailed an invite to the E-Tech portal.</p>
      </div>
    </div>
  );
}

// A company's details, editable.
function CompanyDetails({ c, onSaved }: { c: ContractorCompany; onSaved: () => void }) {
  const [f, setF] = useState({ name: c.name, trade: c.trade ?? "", contactPhone: c.contactPhone ?? "", insuranceExpiry: c.insuranceExpiry ?? "", notes: c.notes ?? "", otherContacts: c.otherContacts ?? [] });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await API.externalAccess.updateContractor(c.id, { ...f, insuranceExpiry: f.insuranceExpiry || null, otherContacts: f.otherContacts.filter((x) => x.name.trim() || x.email.trim() || x.phone.trim()) }); toast.success("Saved"); onSaved(); }
    catch (e) { toast.error(errText(e, "Failed to save")); }
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className={label}>Company name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <label className={label}>Trade<input value={f.trade} onChange={(e) => setF({ ...f, trade: e.target.value })} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <div className={label}>Main contact<p className="text-white text-body font-normal mt-1.5">{c.contactName || "—"}{c.contactEmail && <span className="text-[#8b949e]"> · {c.contactEmail}</span>}</p></div>
        <label className={label}>Main contact's phone<input value={f.contactPhone} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
        <label className={label}>Insurance certificate expires<input type="date" value={f.insuranceExpiry} onChange={(e) => setF({ ...f, insuranceExpiry: e.target.value })} className={clsx(input, "w-full mt-1")} style={G.input} /></label>
      </div>
      <p className={label}>Other contacts <span className="font-normal">(records only)</span></p>
      <ContactsEditor value={f.otherContacts} onChange={(v) => setF({ ...f, otherContacts: v })} />
      <label className={label}>Notes<textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} className="w-full mt-1 rounded-lg p-2 text-body text-white" style={G.input} /></label>
      <button onClick={save} disabled={busy || !f.name.trim()} className="h-8 px-4 rounded-lg text-white text-meta font-bold cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }}>{busy ? "Saving…" : "Save details"}</button>
    </div>
  );
}

function insuranceBadge(expiry?: string | null) {
  if (!expiry) return null;
  const days = Math.ceil((Date.parse(`${expiry}T00:00:00`) - Date.now()) / DAY);
  if (days < 0) return <span className="text-meta font-bold text-rose-300">Insurance expired</span>;
  if (days <= 30) return <span className="text-meta font-bold text-amber-300">Insurance expires in {days} day{days === 1 ? "" : "s"}</span>;
  return null;
}

// Contractor companies: Add contractor, Review access, and the list.
export function ContractorCompaniesPanel() {
  const [companies, setCompanies] = useState<ContractorCompany[] | null>(null);
  const [review, setReview] = useState<PortalReviewUser[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    API.externalAccess.contractors().then(setCompanies).catch(() => setCompanies([]));
    API.externalAccess.review().then(setReview).catch(() => setReview([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  useAutoTutorial("contractors", CONTRACTORS_STEPS, companies !== null);
  const setArchived = async (c: ContractorCompany) => {
    try { await API.externalAccess.updateContractor(c.id, { archived: !c.archived }); load(); toast.success(c.archived ? `${c.name} reactivated` : `${c.name} deactivated: everyone at it is signed out`); }
    catch (e) { toast.error(errText(e, "Failed to save")); }
  };
  const decide = async (u: PortalReviewUser, keep: boolean) => {
    try { await API.externalAccess.updateUser(u.id, keep ? { reviewed: true } : { active: false }); load(); toast.success(keep ? `${u.name || u.email} keeps access` : `${u.name || u.email} removed and signed out`); }
    catch (e) { toast.error(errText(e, "Failed to save")); }
  };
  return (
    <div className="px-3 md:px-5 py-4 md:py-6 space-y-4 max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Contractors</h1>
          <p className="text-[#8b949e] text-body mt-0.5">Companies that work on E-Tech projects. Link one on a project's Subcontractors tab and assign it devices or tasks: its people then see that work on the E-Tech portal.</p></div>
        {!adding && <button data-tour="contractors-add" onClick={() => setAdding(true)} className="h-9 px-4 rounded-xl text-white text-body font-extrabold cursor-pointer flex items-center gap-1.5" style={{ background: "#3b82f6" }}><Plus className="w-4 h-4" /> Add contractor</button>}
      </div>
      {adding && <div data-tour="contractors-add"><AddContractorForm onCancel={() => setAdding(false)} onAdded={(id) => { setAdding(false); load(); setOpen(id); }} /></div>}

      <div data-tour="contractors-review" className="rounded-2xl p-4 space-y-2" style={G.card}>
        <p className="text-white text-[15px] font-extrabold flex items-center gap-1.5"><ShieldAlert className={clsx("w-4 h-4", review.length ? "text-amber-300" : "text-[#8b949e]")} /> Review access{review.length > 0 && <span className="text-amber-300"> ({review.length})</span>}</p>
        {review.length === 0 ? <p className="text-[#8b949e] text-meta">Nothing to review. Everyone with portal access was named by an admin or their company's main contact.</p> : (
          <>
            <p className="text-[#8b949e] text-meta">These people got portal access through their company's email domain, which is no longer used. They keep access until you decide.</p>
            {review.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg" style={{ background: "rgba(255,255,255,0.03)" }}>
                <div className="min-w-0"><p className="text-white text-body font-bold truncate">{u.name || u.email}{u.name && <span className="text-[#8b949e] font-normal"> · {u.email}</span>}</p>
                  <p className="text-[#8b949e] text-meta">{u.companyName} · {u.lastLogin ? `last signed in ${fmtDateFull(u.lastLogin)}` : "never signed in"}</p></div>
                <div className="flex gap-1.5">
                  <button onClick={() => decide(u, true)} className="h-7 px-3 rounded-lg text-meta font-bold text-white cursor-pointer" style={{ background: "#10b981" }}>Keep</button>
                  <button onClick={() => decide(u, false)} className="h-7 px-3 rounded-lg text-meta font-bold text-rose-300 cursor-pointer" style={G.btn}>Remove</button>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      <div data-tour="contractors-list" className="space-y-2">
        {companies === null ? <p className="text-[#8b949e] text-body">Loading…</p> : companies.length === 0 ? <p className="text-[#8b949e] text-body">No contractors yet.</p> : companies.map((c) => (
          <div key={c.id} className="rounded-2xl overflow-hidden" style={G.card}>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <button onClick={() => setOpen(open === c.id ? null : c.id)} className="min-w-0 flex-1 text-left cursor-pointer">
                <p className={clsx("text-[14px] font-bold flex flex-wrap items-center gap-2", c.archived ? "text-[#8b949e]" : "text-white")}><HardHat className="w-4 h-4 text-[#8b949e]" />{c.name}{c.trade && <span className="text-[#8b949e] font-normal">· {c.trade}</span>}<DemoChip show={!!c.isDemo} />{c.archived && <span className="text-meta font-bold text-rose-300">Deactivated</span>}{!c.archived && insuranceBadge(c.insuranceExpiry)}{!!c.reviewCount && <span className="text-meta font-bold text-amber-300">{c.reviewCount} to review</span>}</p>
                <p className="text-[#8b949e] text-meta truncate">{c.contactName ? `${c.contactName}${c.contactPhone ? ` · ${c.contactPhone}` : ""}` : "No main contact"} · {c.activeUsers ?? 0} {c.activeUsers === 1 ? "person" : "people"} · {(c.projects ?? []).length ? (c.projects ?? []).map((p) => p.name).join(", ") : "no projects"}</p>
              </button>
              <button onClick={() => setArchived(c)} title={c.archived ? "Reactivate the company" : "Deactivate: signs everyone at it out now"} className={clsx("h-7 px-3 rounded-lg text-meta font-bold cursor-pointer flex-shrink-0", c.archived ? "text-emerald-300" : "text-rose-300")} style={G.btn}>{c.archived ? "Reactivate" : "Deactivate"}</button>
            </div>
            {open === c.id && (
              <div className="px-4 pb-4 space-y-4" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <div className="pt-3"><CompanyDetails key={`${c.id}-${c.name}-${c.insuranceExpiry}`} c={c} onSaved={load} /></div>
                <PortalPeople id={c.id} onChange={load} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
