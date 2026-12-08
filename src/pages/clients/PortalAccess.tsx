import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Globe, HardHat, Loader2, Mail, Plus, UserCheck, UserX } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../../api";
import { DemoChip } from "../../components/DemoChip";
import { G } from "../../lib/constants";
import { fmtDateFull } from "../../lib/utils";
import type { ContractorCompany, PortalAccess } from "../../types";

// Portal access (F25, admins only): a company's email domains and the people invited to the portal.
// Used on a client's page and on each contractor company.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;
const input = "h-8 rounded-lg px-2 text-[13px] text-white";

export function PortalAccessCard({ kind, id }: { kind: "clients" | "contractors"; id: string }) {
  const [data, setData] = useState<PortalAccess | null>(null);
  const [domains, setDomains] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => API.externalAccess.get(kind, id).then((d) => { setData(d); setDomains(d.emailDomains.join(", ")); }).catch(() => setData(null)), [kind, id]);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;
  const saveDomains = async () => {
    try { const r = await API.externalAccess.setDomains(kind, id, domains); setDomains(r.emailDomains.join(", ")); setData({ ...data, emailDomains: r.emailDomains }); toast.success("Domains saved"); }
    catch (e) { toast.error(errText(e, "Failed to save the domains")); }
  };
  const invite = async () => {
    setBusy(true);
    try { const u = await API.externalAccess.invite(kind, id, email.trim(), name.trim()); setEmail(""); setName(""); load(); toast.success(u.emailed ? `Invite emailed to ${u.email}` : `${u.email} can now sign in (invite email not configured)`); }
    catch (e) { toast.error(errText(e, "Failed to invite")); }
    setBusy(false);
  };
  const setActive = async (userId: string, active: boolean) => {
    try { await API.externalAccess.updateUser(userId, { active }); load(); toast.success(active ? "Reactivated" : "Deactivated: signed out and can't sign in"); }
    catch (e) { toast.error(errText(e, "Failed to save")); }
  };
  const resend = async (userId: string) => {
    try { const r = await API.externalAccess.resend(userId); toast.success(r.emailed ? "Invite sent again" : "Invite email not configured"); }
    catch (e) { toast.error(errText(e, "Failed to resend")); }
  };
  const domainsChanged = domains.split(/[\s,;]+/).filter(Boolean).map((d) => d.replace(/^@/, "").toLowerCase()).join(",") !== data.emailDomains.join(",");
  return (
    <div className="rounded-2xl p-4 md:p-5 space-y-3" style={G.card}>
      <p className="text-white text-[15px] font-extrabold flex items-center gap-1.5"><Globe className="w-4 h-4 text-[#8b949e]" /> Portal access</p>
      <p className="text-[#8b949e] text-[12px]">{kind === "clients" ? "People here see this client's active projects, progress, shared files, change orders (no prices) and support requests on the E-Tech portal." : "People here see only the projects this company is assigned to, with their devices, tasks and paperwork."} Only addresses at the company's email domains can be invited.</p>
      <div className="flex items-center gap-2">
        <input value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="Email domains, e.g. acme.com" className={clsx(input, "flex-1")} style={G.input} />
        <button onClick={saveDomains} disabled={!domainsChanged} className="h-8 px-3 rounded-lg text-white text-[12px] font-bold cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }}>Save</button>
      </div>
      <div className="space-y-1.5">
        {data.users.length === 0 ? <p className="text-[#8b949e] text-[13px]">No one invited yet.</p> : data.users.map((u) => (
          <div key={u.id} className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg" style={{ background: "rgba(255,255,255,0.03)" }}>
            <div className="min-w-0">
              <p className={clsx("text-[13px] font-bold truncate", u.active ? "text-white" : "text-[#8b949e] line-through")}>{u.name || u.email}{u.name && <span className="text-[#8b949e] font-normal"> · {u.email}</span>}</p>
              <p className="text-[#8b949e] text-[11px]">{u.lastLogin ? `Last signed in ${fmtDateFull(u.lastLogin)}` : u.invitedAt ? `Invited ${fmtDateFull(u.invitedAt)}${u.invitedBy ? ` by ${u.invitedBy}` : ""}, not signed in yet` : ""}</p>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {u.active && !u.lastLogin && <button onClick={() => resend(u.id)} title="Send the invite again" className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}><Mail className="w-3.5 h-3.5 text-[#8b949e]" /></button>}
              <button onClick={() => setActive(u.id, !u.active)} title={u.active ? "Deactivate" : "Reactivate"} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}>{u.active ? <UserX className="w-3.5 h-3.5 text-rose-400" /> : <UserCheck className="w-3.5 h-3.5 text-emerald-400" />}</button>
            </div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className={input} style={G.input} />
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder={data.emailDomains[0] ? `name@${data.emailDomains[0]}` : "Add a domain first"} className={input} style={G.input} />
        <button onClick={invite} disabled={busy || !email.trim() || !data.emailDomains.length} className="h-8 px-3 rounded-lg text-white text-[12px] font-bold cursor-pointer disabled:opacity-40 flex items-center gap-1" style={{ background: "#10b981" }}>{busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />} Invite</button>
      </div>
    </div>
  );
}

// Contractor companies: the list, adding one, and each one's portal access.
export function ContractorCompaniesPanel() {
  const [companies, setCompanies] = useState<ContractorCompany[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [domains, setDomains] = useState("");
  const load = useCallback(() => API.externalAccess.contractors().then(setCompanies).catch(() => setCompanies([])), []);
  useEffect(() => { load(); }, [load]);
  const add = async () => {
    try { const c = await API.externalAccess.createContractor(name.trim(), domains); setName(""); setDomains(""); await load(); setOpen(c.id); toast.success("Company added"); }
    catch (e) { toast.error(errText(e, "Failed to add the company")); }
  };
  const archive = async (c: ContractorCompany) => {
    try { await API.externalAccess.updateContractor(c.id, { archived: !c.archived }); load(); } catch { toast.error("Failed to save"); }
  };
  return (
    <div className="px-3 md:px-5 py-4 md:py-6 space-y-4 max-w-4xl">
      <div><h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Contractor companies</h1>
        <p className="text-[#8b949e] text-[13px] mt-0.5">A company is put on a project from the project's Subcontractors tab. Its portal users then see that project, the devices and tasks assigned to it, and the paperwork they upload.</p></div>
      <div className="rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2" style={G.card}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Company name" className={input} style={G.input} />
        <input value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="Email domains, e.g. islandcabling.com" className={input} style={G.input} />
        <button onClick={add} disabled={!name.trim()} className="h-8 px-3 rounded-lg text-white text-[12px] font-bold cursor-pointer disabled:opacity-40 flex items-center gap-1" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add company</button>
      </div>
      {companies === null ? <p className="text-[#8b949e] text-[13px]">Loading…</p> : companies.length === 0 ? <p className="text-[#8b949e] text-[13px]">No contractor companies yet.</p> : companies.map((c) => (
        <div key={c.id} className="rounded-2xl overflow-hidden" style={G.card}>
          <button onClick={() => setOpen(open === c.id ? null : c.id)} className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left cursor-pointer hover:bg-white/[0.03]">
            <div className="min-w-0">
              <p className={clsx("text-[14px] font-bold flex items-center gap-2", c.archived ? "text-[#8b949e]" : "text-white")}><HardHat className="w-4 h-4 text-[#8b949e]" />{c.name}<DemoChip show={!!c.isDemo} />{c.archived && <span className="text-[11px] font-normal">archived</span>}</p>
              <p className="text-[#8b949e] text-[12px] truncate">{c.emailDomains.map((d) => `@${d}`).join(", ") || "No domains"} · {c.activeUsers ?? 0} portal user{c.activeUsers === 1 ? "" : "s"} · {(c.projects ?? []).length ? (c.projects ?? []).map((p) => p.name).join(", ") : "no projects"}</p>
            </div>
            <span onClick={(e) => { e.stopPropagation(); archive(c); }} className="text-[12px] text-[#8b949e] hover:text-white">{c.archived ? "Restore" : "Archive"}</span>
          </button>
          {open === c.id && <div className="px-4 pb-4"><PortalAccessCard kind="contractors" id={c.id} /></div>}
        </div>
      ))}
    </div>
  );
}
