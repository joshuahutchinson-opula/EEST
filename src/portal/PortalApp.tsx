import { useCallback, useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { AlertTriangle, ArrowLeft, CalendarClock, Camera, CheckCircle2, ChevronRight, ClipboardList, FileText, FileUp, Hammer, HardHat, Home, ImagePlus, ListChecks, LogOut, Mail, MapPin, Phone, Plus, Truck, Undo2, Upload, User, Users, Wrench, X } from "lucide-react";
import logoImg from "../assets/2026-06-14_21.13.34_e-techsystemsja.com_2f51395e09e8-removebg-preview (1).png";
import { API_BASE, fileHref } from "../api";
import { ApprovalDialog } from "../pages/public/ApprovalDialog";
import { fmtDay } from "../lib/utils";

// The client and contractor portal (F25): its own sign-in (an emailed 6-digit code), its own token
// and its own light E-Tech look. It only ever calls /api/portal/*.

const TOKEN_KEY = "portal_token";
// "Keep me signed in on this device" (EEST-025): on keeps the token (30 days) in localStorage; off
// keeps it in sessionStorage, so closing the browser signs them out.
const getToken = () => localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
const clearToken = () => { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); };
const saveToken = (token: string, remember: boolean) => { clearToken(); (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token); };
const BLUE = "#0069B8";
const NAVY = "#1D4D89";
const STAGE_LABEL: Record<string, string> = { support: "Support", planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning", complete: "Complete" };
const TASK_LABEL: Record<string, string> = { todo: "To do", "in-progress": "In progress", review: "In review", complete: "Done" };

const MOVED_KEY = "portal_moved_to_cams";
const CAMS_URL = "https://cams.e-techsystemsja.com/";

class PortalApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (!(init.body instanceof FormData)) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/portal${path}`, { ...init, headers });
  const body = await res.json().catch(() => null);
  if (res.status === 401) {
    // A client's old session: clients use CAMS as their portal now (EEST-010).
    if (body?.movedToCams) sessionStorage.setItem(MOVED_KEY, "1");
    clearToken(); window.dispatchEvent(new Event("portal-signed-out"));
  }
  if (!res.ok) throw new PortalApiError(res.status, body?.error || "Something went wrong");
  return body as T;
}

interface Me { email: string; name: string; role: "client" | "contractor"; isMainContact?: boolean; company: { id: string; name: string }; phone?: string; firstVisit?: boolean }
type CPage = "home" | "tasks" | "paperwork";
interface TeamContact { name: string; role: string; initials: string; color: string; email: string | null; phone: string | null }

// ── Shell ──────────────────────────────────────────────────────────────────
// nav: the contractor's Home, Tasks and Paperwork (EEST-025), in the top bar on a computer and
// under it on a phone.
function Shell({ me, onSignOut, children, nav }: { me?: Me | null; onSignOut?: () => void; children: React.ReactNode; nav?: { page: CPage; go: (p: CPage) => void } }) {
  const wide = nav ? "max-w-6xl" : "max-w-5xl";
  const navItems: { id: CPage; label: string; icon: typeof Home }[] = [{ id: "home", label: "Home", icon: Home }, { id: "tasks", label: "My Tasks", icon: ListChecks }, { id: "paperwork", label: "Paperwork", icon: FileText }];
  const navEl = nav && (
    <nav aria-label="Portal" className="flex items-center gap-1">
      {navItems.map((n) => (
        <button key={n.id} onClick={() => nav.go(n.id)} aria-current={nav.page === n.id ? "page" : undefined} className={`h-10 px-3 rounded-lg text-body font-bold flex items-center gap-1.5 cursor-pointer ${nav.page === n.id ? "text-white" : "text-slate-600 hover:bg-slate-50"}`} style={nav.page === n.id ? { background: BLUE } : undefined}><n.icon className="w-4 h-4" />{n.label}</button>
      ))}
    </nav>
  );
  return (
    <div className="min-h-screen flex flex-col" style={{ background: "#f3f6fa", color: "#0f172a", fontFamily: "Inter, system-ui, sans-serif" }}>
      <header className="bg-white" style={{ borderBottom: `3px solid ${BLUE}` }}>
        <div className={`${wide} mx-auto px-4 h-16 flex items-center justify-between gap-3`}>
          <div className="flex items-center gap-3 min-w-0"><img src={logoImg} alt="E-Tech Systems" className="h-10 object-contain" /><span className="hidden sm:block text-body font-bold uppercase tracking-widest" style={{ color: NAVY }}>Portal</span></div>
          {navEl && <div className="hidden md:block">{navEl}</div>}
          {me && (
            <div className="flex items-center gap-3 min-w-0">
              <div className="text-right min-w-0"><p className="text-[14px] font-bold truncate">{me.name}</p><p className="text-meta text-slate-600 truncate">{me.company.name}</p></div>
              <button onClick={onSignOut} className="h-9 px-3 rounded-lg text-body font-bold flex items-center gap-1.5 border border-slate-200 hover:bg-slate-50 cursor-pointer" aria-label="Sign out"><LogOut className="w-4 h-4" /><span className="hidden sm:inline">Sign out</span></button>
            </div>
          )}
        </div>
        {navEl && <div className="md:hidden px-3 pb-2 overflow-x-auto">{navEl}</div>}
      </header>
      <main className={`flex-1 w-full ${wide} mx-auto px-4 py-6`}>{children}</main>
      <footer className="text-center text-meta text-slate-600 py-5">Operations Center by E-Tech Systems</footer>
    </div>
  );
}

const Card = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <div className={`bg-white rounded-2xl border border-slate-200 p-5 ${className}`}>{children}</div>;
const H2 = ({ icon: Icon, children }: { icon: typeof FileText; children: React.ReactNode }) => <h2 className="flex items-center gap-2 text-[16px] font-extrabold mb-3" style={{ color: NAVY }}><Icon className="w-4 h-4" />{children}</h2>;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-[14px] text-slate-600">{children}</p>;
const Bar = ({ pct }: { pct: number }) => <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: BLUE }} /></div>;
const fmtWhen = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
// EEST-028: the dates the company is on site (plain days, so read as local days).
const onSiteText = (start?: string | null, finish?: string | null) => {
  const f = (d: string) => fmtWhen(`${d}T00:00:00`);
  return start && finish ? `On site ${f(start)} to ${f(finish)}` : start ? `On site from ${f(start)}` : finish ? `On site until ${f(finish)}` : "";
};

function TeamCard({ team }: { team: TeamContact[] }) {
  if (!team.length) return null;
  return (
    <Card>
      <H2 icon={CheckCircle2}>Your E-Tech team</H2>
      <div className="grid sm:grid-cols-2 gap-3">
        {team.map((t) => (
          <div key={t.role} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3">
            <div className="w-11 h-11 rounded-full flex items-center justify-center text-white font-extrabold text-[14px] shrink-0" style={{ background: t.color }}>{t.initials}</div>
            <div className="min-w-0 flex-1"><p className="font-bold text-[15px]">{t.name}</p><p className="text-meta text-slate-600">{t.role}</p></div>
            <div className="flex gap-1.5">
              {t.email && <a href={`mailto:${t.email}`} className="h-9 px-2.5 rounded-lg text-meta font-bold flex items-center gap-1 text-white" style={{ background: BLUE }}><Mail className="w-3.5 h-3.5" /> Email</a>}
              {t.phone && <a href={`tel:${t.phone.replace(/[^\d+]/g, "")}`} className="h-9 px-2.5 rounded-lg text-meta font-bold flex items-center gap-1 border border-slate-200"><Phone className="w-3.5 h-3.5" /> Call</a>}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// ── Sign-in ────────────────────────────────────────────────────────────────
function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState(() => new URLSearchParams(window.location.search).get("email") || "");
  const [step, setStep] = useState<"email" | "code">("email");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [moved, setMoved] = useState<string | null>(() => (sessionStorage.getItem(MOVED_KEY) ? CAMS_URL : null));
  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    try {
      const r = await call<{ message: string; movedToCams?: boolean; camsUrl?: string }>("/auth/request-code", { method: "POST", body: JSON.stringify({ email }) });
      if (r.movedToCams) { setMoved(r.camsUrl || CAMS_URL); return; }
      setNote(r.message); setStep("code");
    }
    catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  };
  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { const r = await call<{ token: string }>("/auth/verify", { method: "POST", body: JSON.stringify({ email, code, remember }) }); saveToken(r.token, remember); window.history.replaceState({}, "", "/portal"); onSignedIn(); }
    catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  };
  const input = "w-full h-12 rounded-xl border border-slate-300 px-4 text-[16px] focus:outline-none focus:ring-2 bg-white";
  return (
    <Shell>
      <div className="max-w-md mx-auto mt-6 md:mt-12">
        <Card className="p-7">
          <img src={logoImg} alt="E-Tech Systems" className="h-14 object-contain mb-5" />
          <h1 className="text-[22px] font-extrabold mb-1" style={{ color: NAVY }}>Sign in to the E-Tech portal</h1>
          <p className="text-[14px] text-slate-600 mb-5">Follow your projects with E-Tech Systems. We'll email you a 6-digit code; no password needed.</p>
          {moved ? (
            <div className="space-y-3">
              <p className="text-[16px] font-extrabold" style={{ color: NAVY }}>Your project portal has moved to CAMS</p>
              <p className="text-[14px] text-slate-600">Follow your projects, approve change orders and raise service requests in CAMS, E-Tech's client portal.</p>
              <a href={moved} className="w-full h-12 rounded-xl text-white font-extrabold text-[15px] flex items-center justify-center" style={{ background: BLUE }}>Open CAMS</a>
              <button type="button" onClick={() => { sessionStorage.removeItem(MOVED_KEY); setMoved(null); }} className="w-full text-body text-slate-600 cursor-pointer">Contractor? Sign in with another email</button>
            </div>
          ) : step === "email" ? (
            <form onSubmit={send} className="space-y-3">
              <label className="block text-body font-bold text-slate-600">Work email<input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={`${input} mt-1`} placeholder="you@company.com" /></label>
              <button disabled={busy} className="w-full h-12 rounded-xl text-white font-extrabold text-[15px] cursor-pointer disabled:opacity-60" style={{ background: BLUE }}>{busy ? "Sending…" : "Email me a code"}</button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-3">
              <p className="text-[14px] rounded-lg p-3 bg-sky-50 text-sky-900">{note}</p>
              <label className="block text-body font-bold text-slate-600">6-digit code<input inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className={`${input} mt-1 tracking-[0.5em] text-center text-[22px] font-bold`} /></label>
              <label className="flex items-center gap-2 text-[14px] text-slate-700 cursor-pointer"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="w-5 h-5 cursor-pointer" style={{ accentColor: BLUE }} /> Keep me signed in on this device</label>
              <p className="text-meta text-slate-600 -mt-1">{remember ? "You'll stay signed in for 30 days. Untick on a shared computer." : "You'll be signed out when you close the browser."}</p>
              <button disabled={busy || code.length !== 6} className="w-full h-12 rounded-xl text-white font-extrabold text-[15px] cursor-pointer disabled:opacity-60" style={{ background: BLUE }}>{busy ? "Checking…" : "Sign in"}</button>
              <div className="flex justify-between text-body"><button type="button" onClick={() => { setStep("email"); setCode(""); }} className="text-slate-600 cursor-pointer">Use another email</button><button type="button" disabled={busy} onClick={() => send()} className="font-bold cursor-pointer" style={{ color: BLUE }}>Send a new code</button></div>
            </form>
          )}
        </Card>
      </div>
    </Shell>
  );
}

// ── Client ─────────────────────────────────────────────────────────────────
interface ClientProjectSummary { id: string; name: string; location: string; stage: string; dueDate: string | null; percent: number }
interface ClientProject {
  id: string; name: string; location: string; stage: string; dueDate: string | null; summary: string;
  progress?: { zones: { name: string; devices: number; installed: number; commissioned: number }[]; percent: number };
  photos: { url: string; device: string; zone: string; at: string | null }[];
  documents: { id: string; filename: string; fileUrl: string; createdAt: string }[];
  changeOrders: { id: string; title: string; description: string; status: string; createdAt: string; decidedAt: string | null; signerName?: string; note?: string }[];
  procurement: { id: string; stageLabel: string; stage: string; expectedArrival: string | null; late: boolean; items: { description: string; quantity: number }[]; events: { stage: string; occurredAt: string }[] }[];
  supportTasks: { id: string; title: string; status: string; dueDate: string | null; createdAt: string; completedAt: string | null; requestedBy: string | null }[];
  team: TeamContact[];
}
const PO_LABEL: Record<string, string> = { ordered: "Ordered", shipped: "Shipped", arrived_jamaica: "Arrived in Jamaica", received: "Received", on_site: "On site" };

function ClientHome() {
  const [projects, setProjects] = useState<ClientProjectSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { call<ClientProjectSummary[]>("/client/projects").then(setProjects).catch(() => setProjects([])); }, []);
  if (open) return <ClientProjectView id={open} onBack={() => setOpen(null)} />;
  return (
    <div className="space-y-4">
      <h1 className="text-[24px] font-extrabold" style={{ color: NAVY }}>Your projects</h1>
      {projects === null ? <Empty>Loading…</Empty> : projects.length === 0 ? <Card><Empty>There are no active projects to show yet.</Empty></Card> : (
        <div className="grid sm:grid-cols-2 gap-3">
          {projects.map((p) => (
            <button key={p.id} onClick={() => setOpen(p.id)} className="text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 cursor-pointer">
              <div className="flex items-start justify-between gap-2"><p className="font-extrabold text-[16px]">{p.name}</p><ChevronRight className="w-5 h-5 text-slate-500 shrink-0" /></div>
              {p.location && <p className="text-body text-slate-600 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5" />{p.location}</p>}
              <p className="text-body font-bold mt-3 mb-1.5" style={{ color: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}{p.stage !== "support" && ` · ${p.percent}%`}</p>
              {p.stage !== "support" && <Bar pct={p.percent} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ClientProjectView({ id, onBack }: { id: string; onBack: () => void }) {
  const [p, setP] = useState<ClientProject | null>(null);
  const [approving, setApproving] = useState<ClientProject["changeOrders"][number] | null>(null);
  const load = useCallback(() => call<ClientProject>(`/client/projects/${id}`).then(setP).catch((e) => toast.error((e as Error).message)), [id]);
  // Live progress: refreshed every 30 seconds.
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  const decline = async (co: ClientProject["changeOrders"][number]) => {
    const note = window.prompt(`Decline "${co.title}"? Add a note for E-Tech (optional):`);
    if (note === null) return;
    try { await call(`/client/projects/${id}/change-orders/${co.id}/decline`, { method: "POST", body: JSON.stringify({ note }) }); toast.success("Declined. E-Tech has been told."); load(); }
    catch (e) { toast.error((e as Error).message); }
  };
  if (!p) return <Empty>Loading…</Empty>;
  const pr = p.progress;
  return (
    <div className="space-y-4">
      {approving && <ApprovalDialog title="Approve change order" summary={approving.title} onClose={() => setApproving(null)} onSubmit={async (signerName, signature) => {
        await call(`/client/projects/${id}/change-orders/${approving.id}/approve`, { method: "POST", body: JSON.stringify({ signerName, signature }) });
        setApproving(null); toast.success("Approved. Thank you."); load();
      }} />}
      <button onClick={onBack} className="flex items-center gap-1 text-[14px] font-bold cursor-pointer" style={{ color: BLUE }}><ArrowLeft className="w-4 h-4" /> All projects</button>
      <Card>
        <h1 className="text-[22px] font-extrabold" style={{ color: NAVY }}>{p.name}</h1>
        {p.location && <p className="text-[14px] text-slate-600 flex items-center gap-1"><MapPin className="w-4 h-4" />{p.location}</p>}
        {p.summary && <p className="text-[14px] mt-2">{p.summary}</p>}
        <div className="flex items-center gap-3 mt-4"><span className="px-3 h-7 rounded-full text-body font-bold flex items-center text-white" style={{ background: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}</span>{p.dueDate && <span className="text-body text-slate-600">Target {fmtWhen(p.dueDate)}</span>}</div>
        {p.stage !== "support" && pr && (
          <div className="mt-4">
            <div className="flex justify-between text-body font-bold mb-1"><span>Progress</span><span>{pr.percent}%</span></div>
            <Bar pct={pr.percent} />
            {pr.zones.length > 0 && (
              <table className="w-full text-[14px] mt-4"><thead><tr className="text-left text-slate-600 text-meta"><th className="py-1 font-bold">Area</th><th className="font-bold">Devices</th><th className="font-bold">Installed</th><th className="font-bold">Commissioned</th></tr></thead>
                <tbody>{pr.zones.map((z) => <tr key={z.name} className="border-t border-slate-100"><td className="py-2 font-bold">{z.name}</td><td>{z.devices}</td><td>{z.installed}</td><td>{z.commissioned}</td></tr>)}</tbody></table>
            )}
            <p className="text-meta text-slate-500 mt-2">Updates every 30 seconds.</p>
          </div>
        )}
      </Card>
      <TeamCard team={p.team} />
      {p.stage === "support" && (
        <Card>
          <H2 icon={Wrench}>Support requests</H2>
          {p.supportTasks.length === 0 ? <Empty>No support requests.</Empty> : (
            <ul className="divide-y divide-slate-100">{p.supportTasks.map((t) => <li key={t.id} className="py-2.5 flex items-center justify-between gap-3"><div><p className="font-bold text-[14px]">{t.title}</p><p className="text-meta text-slate-600">Opened {fmtWhen(t.createdAt)}{t.requestedBy && ` by ${t.requestedBy}`}{t.completedAt && ` · closed ${fmtWhen(t.completedAt)}`}</p></div><span className={`text-meta font-bold px-2.5 h-6 rounded-full flex items-center ${t.status === "complete" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{TASK_LABEL[t.status] ?? t.status}</span></li>)}</ul>
          )}
        </Card>
      )}
      {p.changeOrders.length > 0 && (
        <Card>
          <H2 icon={FileText}>Change orders</H2>
          <ul className="space-y-3">{p.changeOrders.map((co) => (
            <li key={co.id} className="rounded-xl border border-slate-100 p-4">
              <div className="flex items-start justify-between gap-3"><p className="font-bold text-[15px]">{co.title}</p><span className={`text-meta font-bold px-2.5 h-6 rounded-full flex items-center shrink-0 ${co.status === "approved" ? "bg-emerald-50 text-emerald-700" : co.status === "rejected" ? "bg-rose-50 text-rose-700" : "bg-sky-50 text-sky-700"}`}>{co.status === "submitted" ? "Waiting for you" : co.status === "rejected" ? "Declined" : "Approved"}</span></div>
              {co.description && <p className="text-[14px] text-slate-600 mt-1">{co.description}</p>}
              {co.status !== "submitted" && <p className="text-meta text-slate-600 mt-1">{co.signerName ? `Approved by ${co.signerName}` : co.status === "rejected" ? "Declined" : "Decided"}{co.decidedAt && ` · ${fmtWhen(co.decidedAt)}`}{co.note && ` · ${co.note}`}</p>}
              {co.status === "submitted" && <div className="flex gap-2 mt-3"><button onClick={() => setApproving(co)} className="h-9 px-4 rounded-lg text-white text-body font-bold cursor-pointer" style={{ background: "#10b981" }}>Approve</button><button onClick={() => decline(co)} className="h-9 px-4 rounded-lg text-body font-bold border border-slate-200 cursor-pointer">Decline</button></div>}
            </li>
          ))}</ul>
        </Card>
      )}
      {p.procurement.length > 0 && (
        <Card>
          <H2 icon={Truck}>Equipment on order</H2>
          <ul className="space-y-3">{p.procurement.map((o) => (
            <li key={o.id} className="rounded-xl border border-slate-100 p-4">
              <div className="flex items-center justify-between gap-3 flex-wrap"><p className="font-bold text-[14px]">{o.items.map((i) => `${i.quantity} × ${i.description}`).join(", ")}</p>
                <span className="text-meta font-bold flex items-center gap-1" style={{ color: o.late ? "#e11d48" : BLUE }}>{o.late && <AlertTriangle className="w-3.5 h-3.5" />}{o.stageLabel}{o.expectedArrival && ` · expected ${fmtDay(o.expectedArrival, { year: true })}`}{o.late && " · delayed"}</span></div>
              <ol className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-meta text-slate-600">{o.events.map((e, i) => <li key={i}>{PO_LABEL[e.stage] ?? e.stage} {fmtWhen(e.occurredAt)}</li>)}</ol>
            </li>
          ))}</ul>
        </Card>
      )}
      <Card>
        <H2 icon={FileText}>Documents</H2>
        {p.documents.length === 0 ? <Empty>No documents shared yet.</Empty> : <ul className="divide-y divide-slate-100">{p.documents.map((d) => <li key={d.id} className="py-2.5 flex items-center justify-between gap-3"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="font-bold text-[14px] hover:underline" style={{ color: BLUE }}>{d.filename}</a><span className="text-meta text-slate-600">{fmtWhen(d.createdAt)}</span></li>)}</ul>}
      </Card>
      {p.photos.length > 0 && (
        <Card>
          <H2 icon={Camera}>Install photos</H2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{p.photos.map((ph, i) => <a key={i} href={fileHref(ph.url)} target="_blank" rel="noreferrer" className="block"><img src={fileHref(ph.url)} alt={ph.device} className="w-full aspect-square object-cover rounded-lg bg-slate-100" /><p className="text-meta text-slate-600 mt-1 truncate">{ph.zone} · {ph.device}</p></a>)}</div>
        </Card>
      )}
    </div>
  );
}

// ── Contractor ─────────────────────────────────────────────────────────────
// Only the company's own devices, tasks and paperwork; no money and no client contacts anywhere.
type CTab = "devices" | "tasks" | "paperwork";
interface NeedItem { kind: "task" | "paperwork"; id: string; title: string; projectId: string; projectName: string; dueDate?: string | null; overdue?: boolean; note?: string; requestedAt?: string }
interface ContractorHomeData {
  company: string; name: string;
  week: { devicesToInstall: number; tasksDueThisWeek: number; overdue: number };
  needsYou: NeedItem[];
  projects: { id: string; name: string; site: string; stage: string; dueDate: string | null; onSiteStart?: string | null; onSiteFinish?: string | null; devices: number; installed: number }[];
  thisWeek?: { id: string; title: string; projectId: string; projectName: string; dueDate: string | null }[];
  recentPaperwork?: { id: string; filename: string; fileUrl: string; projectId: string; projectName: string; createdAt: string }[];
}
interface ContractorDevice { id: string; name: string; type: string; location: string; zone: string; status: string; photos: string[] }
interface ContractorTask { id: string; title: string; description: string; status: string; priority: string; dueDate: string | null; overdue: boolean }
interface ContractorProject {
  id: string; name: string; site: string; stage: string; dueDate: string | null; lead: string | null; onSiteStart?: string | null; onSiteFinish?: string | null;
  devices: ContractorDevice[];
  tasks: ContractorTask[];
  documents: { id: string; filename: string; fileUrl: string; fileType?: string; uploadedBy?: string; createdAt: string }[];
  paperworkRequests: { id: string; title: string; note: string; requestedAt: string }[];
}
const DEVICE_STATUS: Record<string, { label: string; cls: string }> = {
  complete: { label: "Installed", cls: "bg-emerald-50 text-emerald-700" },
  "in-progress": { label: "In progress", cls: "bg-sky-50 text-sky-700" },
  failed: { label: "Needs attention", cls: "bg-rose-50 text-rose-700" },
  pending: { label: "Not started", cls: "bg-slate-100 text-slate-600" },
};
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };
const bigBtn = "h-12 px-4 rounded-xl text-[15px] font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60";

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  const hot = warn && value > 0;
  return (
    <div className={`rounded-2xl border p-3 sm:p-4 ${hot ? "bg-rose-50 border-rose-200" : "bg-white border-slate-200"}`}>
      <p className="text-[26px] sm:text-[30px] font-extrabold leading-none" style={{ color: hot ? "#e11d48" : NAVY }}>{value}</p>
      <p className="text-meta sm:text-body font-bold text-slate-600 mt-1.5">{label}</p>
    </div>
  );
}

// The main contact adds and removes their own company's people (Item D). Each person gets an invite
// email and signs in with a code; removing someone signs them out at once.
interface TeamMember { id: string; name: string; email: string; isMainContact: boolean; lastLogin: string | null; invitedAt: string | null }
function YourTeam({ me }: { me: Me }) {
  const [people, setPeople] = useState<TeamMember[] | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call<TeamMember[]>("/team").then(setPeople).catch(() => setPeople([])), []);
  useEffect(() => { load(); }, [load]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { const r = await call<TeamMember & { emailed: boolean }>("/team", { method: "POST", body: JSON.stringify({ name, email }) }); toast.success(r.emailed ? `Invite emailed to ${r.email}` : `${r.email} can now sign in`); setName(""); setEmail(""); load(); }
    catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  };
  const remove = async (m: TeamMember) => {
    if (!window.confirm(`Remove ${m.name || m.email}? They'll be signed out and can't sign in.`)) return;
    try { await call(`/team/${m.id}`, { method: "DELETE" }); toast.success("Removed"); load(); }
    catch (err) { toast.error((err as Error).message); }
  };
  const field = "h-12 rounded-xl border border-slate-300 px-4 text-[16px] bg-white w-full";
  return (
    <Card>
      <H2 icon={Users}>Your team at {me.company.name}</H2>
      <p className="text-body text-slate-600 mb-3">You're the main contact, so you choose who from your company can sign in. Each person gets an email invite.</p>
      {people === null ? <Empty>Loading…</Empty> : (
        <ul className="divide-y divide-slate-100 mb-4">{people.map((m) => (
          <li key={m.id} className="py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0"><p className="font-bold text-[15px] truncate">{m.name || m.email}{m.isMainContact && <span className="ml-2 text-meta font-bold text-sky-700">Main contact</span>}</p><p className="text-meta text-slate-600 truncate">{m.email} · {m.lastLogin ? `last signed in ${fmtWhen(m.lastLogin)}` : "not signed in yet"}</p></div>
            {!m.isMainContact && m.email !== me.email && <button onClick={() => remove(m)} className="h-10 px-3 rounded-lg text-body font-bold border border-slate-200 flex items-center gap-1 cursor-pointer shrink-0"><X className="w-4 h-4" /> Remove</button>}
          </li>
        ))}</ul>
      )}
      <form onSubmit={add} className="grid sm:grid-cols-[1fr_1fr_auto] gap-2">
        <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Their name" className={field} />
        <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their email" className={field} />
        <button disabled={busy} className={`${bigBtn} text-white`} style={{ background: BLUE }}><Plus className="w-4 h-4" /> Add</button>
      </form>
    </Card>
  );
}

type OpenProject = (o: { id: string; tab: CTab }) => void;

// First visit, once per person (EEST-025): confirm their name, add a mobile number (optional), and
// three tips. "Go to my projects" goes to the portal home and it isn't shown again.
function FirstVisit({ me, onDone }: { me: Me; onDone: () => void }) {
  const [name, setName] = useState(me.name === me.email ? "" : me.name);
  const [phone, setPhone] = useState(me.phone ?? "");
  const [busy, setBusy] = useState(false);
  const done = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await call("/me/welcome", { method: "POST", body: JSON.stringify({ name, phone }) }); onDone(); }
    catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  };
  const field = "w-full h-12 rounded-xl border border-slate-300 px-4 text-[16px] bg-white mt-1";
  const tips: { icon: typeof Camera; title: string; text: string }[] = [
    { icon: Camera, title: "Mark devices Installed with a photo", text: "Open a project, find the device at its site, tap Installed and add an as-installed photo." },
    { icon: CheckCircle2, title: "Tick off your tasks", text: "Your tasks show under My Tasks and on each project. Tick one when it's done." },
    { icon: FileUp, title: "Upload paperwork", text: "Certificates, test sheets and anything E-Tech asks for: a photo or a PDF." },
  ];
  return (
    <div className="max-w-xl mx-auto">
      <Card className="p-6 md:p-7">
        <h1 className="text-[22px] font-extrabold" style={{ color: NAVY }}>Welcome to the E-Tech contractor portal</h1>
        <p className="text-[14px] text-slate-600 mb-5">You're signed in for {me.company.name}.</p>
        <form onSubmit={done} className="space-y-4">
          <label className="block text-body font-bold text-slate-600">Your name<input required value={name} onChange={(e) => setName(e.target.value)} className={field} autoComplete="name" /></label>
          <label className="block text-body font-bold text-slate-600">Mobile number <span className="font-normal text-slate-600">(optional)</span><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 876 …" className={field} autoComplete="tel" />
            <span className="block text-meta font-normal text-slate-600 mt-1">So E-Tech can reach you on site. Clients and other contractors never see it.</span></label>
          <ul className="space-y-3 pt-1">
            {tips.map((t) => (
              <li key={t.title} className="flex gap-3"><span className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 bg-sky-50 text-sky-700"><t.icon className="w-5 h-5" /></span><span><span className="block font-bold text-[15px]">{t.title}</span><span className="block text-body text-slate-600">{t.text}</span></span></li>
            ))}
          </ul>
          <button disabled={busy || !name.trim()} className={`${bigBtn} w-full text-white`} style={{ background: BLUE }}>{busy ? "Saving…" : "Go to my projects"}</button>
        </form>
      </Card>
    </div>
  );
}

// The contractor's pages (EEST-025): Home, Tasks and Paperwork, and a project opened from any of them.
function ContractorArea({ me, page, go }: { me: Me; page: CPage; go: (p: CPage) => void }) {
  const [open, setOpen] = useState<{ id: string; tab: CTab } | null>(null);
  if (open) return <ContractorProjectView id={open.id} initialTab={open.tab} onBack={() => setOpen(null)} />;
  if (page === "tasks") return <ContractorTasks onOpen={setOpen} />;
  if (page === "paperwork") return <ContractorPaperwork onOpen={setOpen} />;
  return <ContractorHome me={me} onOpen={setOpen} go={go} />;
}

const dueText = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "");

// Home: the numbers, then on a computer Your projects on the left and Needs you / This week /
// Paperwork on the right (on a phone they stack, Needs you first). No money anywhere.
function ContractorHome({ me, onOpen, go }: { me: Me; onOpen: OpenProject; go: (p: CPage) => void }) {
  const [data, setData] = useState<ContractorHomeData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { call<ContractorHomeData>("/contractor/home").then((d) => { setData(d); setFailed(false); }).catch(() => setFailed(true)); }, []);
  if (!data) return <Empty>{failed ? "Couldn't load your work. Refresh the page to try again." : "Loading…"}</Empty>;
  const more = (label: string, p: CPage) => <button onClick={() => go(p)} className="text-body font-bold cursor-pointer" style={{ color: BLUE }}>{label}</button>;
  return (
    <div className="space-y-5">
      <div>
        <p className="text-[14px] text-slate-600">{greeting()}, {data.name.split(" ")[0]}</p>
        <h1 className="text-[24px] font-extrabold" style={{ color: NAVY }}>{data.company}</h1>
      </div>
      <section aria-label="This week">
        <p className="text-label font-bold uppercase tracking-wider text-slate-600 mb-2">This week</p>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Stat label="Devices to install" value={data.week.devicesToInstall} />
          <Stat label="Tasks due this week" value={data.week.tasksDueThisWeek} />
          <Stat label="Overdue" value={data.week.overdue} warn />
        </div>
      </section>
      <div className="grid lg:grid-cols-[1.4fr_1fr] gap-5 items-start">
        <div className="space-y-4 lg:order-2">
          <Card>
            <H2 icon={AlertTriangle}>Needs you</H2>
            {data.needsYou.length === 0 ? <Empty>Nothing needs you right now.</Empty> : (
              <ul className="divide-y divide-slate-100">{data.needsYou.map((n) => (
                <li key={`${n.kind}-${n.id}`}>
                  <button onClick={() => onOpen({ id: n.projectId, tab: n.kind === "task" ? "tasks" : "paperwork" })} className="w-full text-left py-3 flex items-center gap-3 cursor-pointer">
                    <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${n.kind === "paperwork" ? "bg-sky-50 text-sky-700" : n.overdue ? "bg-rose-50 text-rose-600" : "bg-amber-50 text-amber-700"}`}>{n.kind === "paperwork" ? <FileUp className="w-4 h-4" /> : <CalendarClock className="w-4 h-4" />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold text-[15px]">{n.kind === "paperwork" ? `E-Tech needs: ${n.title}` : n.title}</span>
                      <span className="block text-meta text-slate-600">{n.projectName} · {n.kind === "paperwork" ? `asked ${fmtWhen(n.requestedAt)}${n.note ? ` · ${n.note}` : ""}` : n.overdue ? <span className="font-bold text-rose-600">Overdue · was due {fmtWhen(n.dueDate)}</span> : "Due today"}</span>
                    </span>
                    <ChevronRight className="w-5 h-5 text-slate-500 shrink-0" />
                  </button>
                </li>
              ))}</ul>
            )}
          </Card>
          <Card>
            <div className="flex items-center justify-between"><H2 icon={CalendarClock}>Later this week</H2>{more("All tasks", "tasks")}</div>
            {(data.thisWeek ?? []).length === 0 ? <Empty>Nothing else is due this week.</Empty> : (
              <ul className="divide-y divide-slate-100">{data.thisWeek!.map((t) => (
                <li key={t.id}><button onClick={() => onOpen({ id: t.projectId, tab: "tasks" })} className="w-full text-left py-2.5 flex items-center gap-3 cursor-pointer"><span className="min-w-0 flex-1"><span className="block font-bold text-[15px]">{t.title}</span><span className="block text-meta text-slate-600">{t.projectName} · due {dueText(t.dueDate)}</span></span><ChevronRight className="w-5 h-5 text-slate-500 shrink-0" /></button></li>
              ))}</ul>
            )}
          </Card>
          <Card>
            <div className="flex items-center justify-between"><H2 icon={FileText}>Paperwork</H2>{more("All paperwork", "paperwork")}</div>
            {(data.recentPaperwork ?? []).length === 0 ? <Empty>Nothing uploaded yet. Upload certificates, test sheets and photos from a project.</Empty> : (
              <ul className="divide-y divide-slate-100">{data.recentPaperwork!.map((d) => (
                <li key={d.id} className="py-2.5 flex items-center gap-3"><FileText className="w-4 h-4 text-slate-500 shrink-0" /><span className="min-w-0 flex-1"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="block font-bold text-[15px] truncate hover:underline">{d.filename}</a><span className="block text-meta text-slate-600">{d.projectName} · {fmtWhen(d.createdAt)}</span></span></li>
              ))}</ul>
            )}
          </Card>
        </div>
        <section className="lg:order-1">
          <p className="text-label font-bold uppercase tracking-wider text-slate-600 mb-2">Your projects</p>
          {data.projects.length === 0 ? <Card><Empty>You aren't assigned to any active projects.</Empty></Card> : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3">{data.projects.map((p) => {
              const pct = p.devices ? Math.round((p.installed / p.devices) * 100) : 0;
              return (
                <button key={p.id} onClick={() => onOpen({ id: p.id, tab: "devices" })} className="text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 cursor-pointer">
                  <div className="flex items-start justify-between gap-2"><p className="font-extrabold text-[16px]">{p.name}</p><ChevronRight className="w-5 h-5 text-slate-500 shrink-0" /></div>
                  {p.site && <p className="text-body text-slate-600 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5" />{p.site}</p>}
                  <p className="text-body mt-2"><span className="font-bold" style={{ color: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}</span>{p.dueDate && <span className="text-slate-600"> · due {fmtWhen(p.dueDate)}</span>}</p>
                  {onSiteText(p.onSiteStart, p.onSiteFinish) && <p className="text-body text-slate-600 mt-1 flex items-center gap-1"><CalendarClock className="w-3.5 h-3.5" />{onSiteText(p.onSiteStart, p.onSiteFinish)}</p>}
                  {p.devices > 0 ? <><p className="text-body font-bold mt-3 mb-1.5">{p.installed} of {p.devices} of your devices installed</p><Bar pct={pct} /></> : <p className="text-body text-slate-600 mt-3">No devices assigned to you here</p>}
                </button>
              );
            })}</div>
          )}
        </section>
      </div>
      {me.isMainContact && <YourTeam me={me} />}
    </div>
  );
}

// My Tasks (EEST-025, EEST-019): the company's tasks on all its projects, grouped by when they're due
// (Overdue, Today, Tomorrow, This week, Next week, Later, No date). Tick one when done.
interface PortalTask extends ContractorTask { projectId: string; projectName: string }
function ContractorTasks({ onOpen }: { onOpen: OpenProject }) {
  const [tasks, setTasks] = useState<PortalTask[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => call<PortalTask[]>("/contractor/tasks").then(setTasks).catch(() => setTasks([])), []);
  useEffect(() => { load(); }, [load]);
  const setStatus = async (t: PortalTask, status: string) => {
    setBusy(t.id);
    try { await call(`/contractor/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status }) }); toast.success(status === "complete" ? "Done" : "Moved back to To do"); await load(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(null); }
  };
  if (!tasks) return <Empty>Loading…</Empty>;
  // A week runs Monday to Sunday.
  const now = new Date(); const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const toSunday = (7 - today.getDay()) % 7;
  const ymdDay = (d: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(d); };
  const groupOf = (t: PortalTask) => {
    if (t.overdue) return "Overdue";
    if (!t.dueDate) return "No date";
    const days = Math.round((ymdDay(t.dueDate).getTime() - today.getTime()) / 86_400_000);
    return days <= 0 ? "Today" : days === 1 ? "Tomorrow" : days <= toSunday ? "This week" : days <= toSunday + 7 ? "Next week" : "Later";
  };
  const open = tasks.filter((t) => t.status !== "complete");
  const groups: { label: string; items: PortalTask[]; warn?: boolean }[] = [
    ...["Overdue", "Today", "Tomorrow", "This week", "Next week", "Later", "No date"].map((g) => ({ label: g, items: open.filter((t) => groupOf(t) === g), warn: g === "Overdue" })),
    { label: "Done in the last 14 days", items: tasks.filter((t) => t.status === "complete") },
  ];
  return (
    <div className="space-y-4">
      <h1 className="text-[24px] font-extrabold" style={{ color: NAVY }}>My Tasks</h1>
      {tasks.length === 0 ? <Card><Empty>No tasks are assigned to you.</Empty></Card> : groups.filter((g) => g.items.length).map((g) => (
        <Card key={g.label}>
          <h2 className={`text-[15px] font-extrabold mb-2 ${g.warn ? "text-rose-600" : ""}`} style={g.warn ? undefined : { color: NAVY }}>{g.label} <span className="text-slate-500 font-bold">{g.items.length}</span></h2>
          <ul className="divide-y divide-slate-100">{g.items.map((t) => {
            const done = t.status === "complete";
            return (
              <li key={t.id} className="py-2.5 flex items-center gap-3">
                <button disabled={busy === t.id} onClick={() => setStatus(t, done ? "todo" : "complete")} aria-label={done ? `Undo ${t.title}` : `Mark ${t.title} done`} className={`w-11 h-11 rounded-full border-2 flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50 ${done ? "bg-emerald-500 border-emerald-500 text-white" : "border-slate-300 text-transparent hover:text-slate-300"}`}><CheckCircle2 className="w-5 h-5" /></button>
                <span className="min-w-0 flex-1">
                  <span className={`block font-bold text-[15px] ${done ? "line-through text-slate-500" : ""}`}>{t.title}</span>
                  <span className="block text-meta text-slate-600"><button onClick={() => onOpen({ id: t.projectId, tab: "tasks" })} className="hover:underline cursor-pointer" style={{ color: BLUE }}>{t.projectName}</button>{t.dueDate && <> · {t.overdue ? <span className="font-bold text-rose-600">was due {dueText(t.dueDate)}</span> : `due ${dueText(t.dueDate)}`}</>}</span>
                </span>
              </li>
            );
          })}</ul>
        </Card>
      ))}
    </div>
  );
}

// Paperwork (EEST-025): what E-Tech asked for, and everything the company uploaded.
interface PortalPaperwork { requests: { id: string; projectId: string; projectName: string; title: string; note: string; requestedAt: string }[]; documents: { id: string; filename: string; fileUrl: string; uploadedBy?: string; createdAt: string; projectId: string; projectName: string }[] }
function ContractorPaperwork({ onOpen }: { onOpen: OpenProject }) {
  const [data, setData] = useState<PortalPaperwork | null>(null);
  useEffect(() => { call<PortalPaperwork>("/contractor/paperwork").then(setData).catch(() => setData({ requests: [], documents: [] })); }, []);
  if (!data) return <Empty>Loading…</Empty>;
  return (
    <div className="space-y-4">
      <h1 className="text-[24px] font-extrabold" style={{ color: NAVY }}>Paperwork</h1>
      <Card>
        <H2 icon={FileUp}>E-Tech needs</H2>
        {data.requests.length === 0 ? <Empty>E-Tech isn't waiting on any paperwork from you.</Empty> : (
          <ul className="divide-y divide-slate-100">{data.requests.map((r) => (
            <li key={r.id} className="py-2.5 flex items-center gap-3">
              <span className="min-w-0 flex-1"><span className="block font-bold text-[15px]">{r.title}</span><span className="block text-meta text-slate-600">{r.projectName} · asked {fmtWhen(r.requestedAt)}{r.note ? ` · ${r.note}` : ""}</span></span>
              <button onClick={() => onOpen({ id: r.projectId, tab: "paperwork" })} className={`${bigBtn} text-white shrink-0`} style={{ background: BLUE }}><Upload className="w-4 h-4" /> Upload</button>
            </li>
          ))}</ul>
        )}
      </Card>
      <Card>
        <H2 icon={FileText}>You uploaded</H2>
        {data.documents.length === 0 ? <Empty>Nothing uploaded yet. Open a project to upload a photo or a PDF.</Empty> : (
          <ul className="divide-y divide-slate-100">{data.documents.map((d) => (
            <li key={d.id} className="py-2.5 flex items-center gap-3"><FileText className="w-4 h-4 text-slate-500 shrink-0" /><span className="min-w-0 flex-1"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="block font-bold text-[15px] truncate hover:underline">{d.filename}</a><span className="block text-meta text-slate-600"><button onClick={() => onOpen({ id: d.projectId, tab: "paperwork" })} className="hover:underline cursor-pointer" style={{ color: BLUE }}>{d.projectName}</button> · {fmtWhen(d.createdAt)}{d.uploadedBy ? ` · ${d.uploadedBy}` : ""}</span></span></li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}

function ContractorProjectView({ id, initialTab, onBack }: { id: string; initialTab: CTab; onBack: () => void }) {
  const [p, setP] = useState<ContractorProject | null>(null);
  const [tab, setTab] = useState<CTab>(initialTab);
  const [busy, setBusy] = useState<string | null>(null);
  // The status before "Installed" / "Done", so Undo puts it back.
  const [before, setBefore] = useState<Record<string, string>>({});
  const load = useCallback(() => call<ContractorProject>(`/contractor/projects/${id}`).then(setP).catch((e) => toast.error((e as Error).message)), [id]);
  useEffect(() => { load(); }, [load]);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => { setBusy(key); try { await fn(); toast.success(ok); await load(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); } };
  const upload = (path: string, file: File, extra?: Record<string, string>) => { const fd = new FormData(); Object.entries(extra ?? {}).forEach(([k, v]) => fd.append(k, v)); fd.append("file", file); return call(path, { method: "POST", body: fd }); };
  const setDevice = (d: ContractorDevice, status: string, ok: string) => {
    if (status === "complete") setBefore((b) => ({ ...b, [d.id]: d.status }));
    return act(d.id, () => call(`/contractor/devices/${d.id}`, { method: "PATCH", body: JSON.stringify({ status }) }), ok);
  };
  const setTask = (t: ContractorTask, status: string, ok: string) => {
    if (status === "complete") setBefore((b) => ({ ...b, [t.id]: t.status }));
    return act(t.id, () => call(`/contractor/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status }) }), ok);
  };
  const picked = (e: React.ChangeEvent<HTMLInputElement>, then: (f: File) => void) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) then(f); };
  if (!p) return <Empty>Loading…</Empty>;
  const zones = [...new Set(p.devices.map((d) => d.zone))];
  const openTasks = p.tasks.filter((t) => t.status !== "complete").length;
  const tabs: { id: CTab; label: string; count: number }[] = [
    { id: "devices", label: "Devices", count: p.devices.filter((d) => d.status !== "complete").length },
    { id: "tasks", label: "Tasks", count: openTasks },
    { id: "paperwork", label: "Paperwork", count: p.paperworkRequests.length },
  ];
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-[14px] font-bold cursor-pointer" style={{ color: BLUE }}><ArrowLeft className="w-4 h-4" /> Home</button>
      <Card>
        <h1 className="text-[22px] font-extrabold" style={{ color: NAVY }}>{p.name}</h1>
        {p.site && <p className="text-[14px] text-slate-600 flex items-center gap-1"><MapPin className="w-4 h-4" />{p.site}</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3 text-body">
          <span className="px-3 h-7 rounded-full font-bold flex items-center text-white" style={{ background: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}</span>
          {p.dueDate && <span className="text-slate-600 flex items-center gap-1"><CalendarClock className="w-4 h-4" /> Due {fmtWhen(p.dueDate)}</span>}
          {onSiteText(p.onSiteStart, p.onSiteFinish) && <span className="text-slate-600 flex items-center gap-1"><HardHat className="w-4 h-4" /> {onSiteText(p.onSiteStart, p.onSiteFinish)}</span>}
          {p.lead && <span className="text-slate-600 flex items-center gap-1"><User className="w-4 h-4" /> E-Tech project lead: <b>{p.lead}</b></span>}
        </div>
      </Card>
      <div role="tablist" className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white border border-slate-200">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`h-11 rounded-lg text-[14px] font-extrabold cursor-pointer flex items-center justify-center gap-1.5 ${tab === t.id ? "text-white" : "text-slate-600"}`} style={tab === t.id ? { background: BLUE } : undefined}>
            {t.label}{t.count > 0 && <span className={`text-meta px-1.5 rounded-full ${tab === t.id ? "bg-white/25" : "bg-slate-100"}`}>{t.count}</span>}
          </button>
        ))}
      </div>

      {tab === "devices" && (p.devices.length === 0 ? <Card><Empty>No devices are assigned to your company on this project.</Empty></Card> : zones.map((z) => (
        <section key={z}>
          <p className="text-label font-bold uppercase tracking-wider text-slate-600 mb-2">{z}</p>
          <div className="space-y-2">{p.devices.filter((d) => d.zone === z).map((d) => {
            const st = DEVICE_STATUS[d.status] ?? DEVICE_STATUS.pending;
            const working = busy === d.id;
            return (
              <Card key={d.id} className="!p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><p className="font-extrabold text-[16px]">{d.name}</p>{d.location && <p className="text-body text-slate-600 flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{d.location}</p>}</div>
                  <span className={`text-meta font-bold px-2.5 h-6 rounded-full flex items-center shrink-0 ${st.cls}`}>{st.label}</span>
                </div>
                {d.photos.length > 0 && <div className="flex gap-1.5 mt-3 overflow-x-auto">{d.photos.map((u, i) => <a key={i} href={fileHref(u)} target="_blank" rel="noreferrer"><img src={fileHref(u)} alt={`${d.name} photo ${i + 1}`} className="w-14 h-14 rounded-lg object-cover bg-slate-100" /></a>)}</div>}
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 mt-3">
                  {d.status === "complete" ? (
                    <>
                      <span className={`${bigBtn} col-span-2 sm:flex-1 bg-emerald-50 text-emerald-700 !cursor-default`}><CheckCircle2 className="w-5 h-5" /> Installed</span>
                      <button disabled={working} onClick={() => setDevice(d, before[d.id] && before[d.id] !== "complete" ? before[d.id] : "in-progress", "Undone")} className={`${bigBtn} border border-slate-200 bg-white`}><Undo2 className="w-4 h-4" /> Undo</button>
                    </>
                  ) : (
                    <>
                      <button disabled={working} onClick={() => setDevice(d, "complete", "Marked installed")} className={`${bigBtn} col-span-2 sm:flex-1 text-white`} style={{ background: "#10b981" }}><CheckCircle2 className="w-5 h-5" /> Installed</button>
                      {d.status !== "in-progress" && <button disabled={working} onClick={() => setDevice(d, "in-progress", "Marked in progress")} className={`${bigBtn} border border-slate-200 bg-white`}><Hammer className="w-4 h-4" /> In progress</button>}
                    </>
                  )}
                  <label className={`${bigBtn} border border-slate-200 bg-white ${working ? "opacity-60 pointer-events-none" : ""}`}><Camera className="w-4 h-4" /> Add photo
                    <input type="file" accept="image/*" capture="environment" className="hidden" disabled={working} onChange={(e) => picked(e, (f) => act(d.id, () => upload(`/contractor/devices/${d.id}/photo`, f), "Photo added"))} /></label>
                  <label className={`${bigBtn} border border-slate-200 bg-white ${working ? "opacity-60 pointer-events-none" : ""}`}><ImagePlus className="w-4 h-4" /> From files
                    <input type="file" accept="image/*" className="hidden" disabled={working} onChange={(e) => picked(e, (f) => act(d.id, () => upload(`/contractor/devices/${d.id}/photo`, f), "Photo added"))} /></label>
                </div>
              </Card>
            );
          })}</div>
        </section>
      )))}

      {tab === "tasks" && (p.tasks.length === 0 ? <Card><Empty>No tasks are assigned to your company on this project.</Empty></Card> : (
        <div className="space-y-2">{p.tasks.map((t) => {
          const done = t.status === "complete";
          return (
            <Card key={t.id} className="!p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={`font-extrabold text-[16px] ${done ? "line-through text-slate-500" : ""}`}>{t.title}</p>
                  {t.description && <p className="text-body text-slate-600 mt-0.5">{t.description}</p>}
                  <p className={`text-meta mt-1 ${t.overdue ? "font-bold text-rose-600" : "text-slate-600"}`}>{TASK_LABEL[t.status] ?? t.status}{t.dueDate && ` · ${t.overdue ? "overdue, was due" : "due"} ${fmtWhen(t.dueDate)}`}</p>
                </div>
                {done
                  ? <button disabled={busy === t.id} onClick={() => setTask(t, before[t.id] && before[t.id] !== "complete" ? before[t.id] : "todo", "Undone")} className={`${bigBtn} border border-slate-200 bg-white shrink-0`}><Undo2 className="w-4 h-4" /> Undo</button>
                  : <button disabled={busy === t.id} onClick={() => setTask(t, "complete", "Task done")} className={`${bigBtn} text-white shrink-0`} style={{ background: BLUE }}><CheckCircle2 className="w-5 h-5" /> Done</button>}
              </div>
            </Card>
          );
        })}</div>
      ))}

      {tab === "paperwork" && (
        <div className="space-y-4">
          {p.paperworkRequests.length > 0 && (
            <Card>
              <H2 icon={ClipboardList}>E-Tech has asked for</H2>
              <ul className="space-y-2">{p.paperworkRequests.map((r) => (
                <li key={r.id} className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0"><p className="font-bold text-[15px]">{r.title}</p><p className="text-meta text-slate-600">{r.note ? `${r.note} · ` : ""}asked {fmtWhen(r.requestedAt)}</p></div>
                  <label className={`${bigBtn} text-white ${busy === r.id ? "opacity-60 pointer-events-none" : ""}`} style={{ background: BLUE }}><Upload className="w-4 h-4" /> Upload
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => picked(e, (f) => act(r.id, () => upload(`/contractor/projects/${id}/documents`, f, { requestId: r.id }), "Sent to E-Tech"))} /></label>
                </li>
              ))}</ul>
            </Card>
          )}
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <H2 icon={FileText}>Your paperwork</H2>
              <label className={`${bigBtn} text-white -mt-3 ${busy === "doc" ? "opacity-60 pointer-events-none" : ""}`} style={{ background: BLUE }}><Upload className="w-4 h-4" /> Upload photo or PDF
                <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => picked(e, (f) => act("doc", () => upload(`/contractor/projects/${id}/documents`, f), "Uploaded"))} /></label>
            </div>
            {p.documents.length === 0 ? <Empty>Nothing uploaded yet.</Empty> : <ul className="divide-y divide-slate-100">{p.documents.map((d) => <li key={d.id} className="py-2.5 flex items-center justify-between gap-3"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="font-bold text-[14px] hover:underline truncate" style={{ color: BLUE }}>{d.filename}</a><span className="text-meta text-slate-600 shrink-0">{d.uploadedBy ? `${d.uploadedBy} · ` : ""}{fmtWhen(d.createdAt)}</span></li>)}</ul>}
          </Card>
        </div>
      )}
    </div>
  );
}

// ── App ────────────────────────────────────────────────────────────────────
export function PortalApp() {
  const [me, setMe] = useState<Me | null | undefined>(() => (getToken() ? undefined : null));
  const [page, setPage] = useState<CPage>("home");
  // Each tap on Home, Tasks or Paperwork starts that page afresh (closing an open project).
  const [navKey, setNavKey] = useState(0);
  const go = (p: CPage) => { setPage(p); setNavKey((k) => k + 1); };
  const loadMe = useCallback(() => call<Me>("/me").then(setMe).catch(() => { clearToken(); setMe(null); }), []);
  useEffect(() => { if (me === undefined) loadMe(); }, [me, loadMe]);
  useEffect(() => { const out = () => setMe(null); window.addEventListener("portal-signed-out", out); return () => window.removeEventListener("portal-signed-out", out); }, []);
  useEffect(() => { document.title = "E-Tech Portal"; }, []);
  const signOut = () => { clearToken(); setMe(null); setPage("home"); };
  return (
    <>
      <Toaster position="top-center" richColors />
      {me === undefined ? <Shell><Empty>Loading…</Empty></Shell>
        : me === null ? <Login onSignedIn={() => setMe(undefined)} />
        : me.role === "contractor" && me.firstVisit ? <Shell me={me} onSignOut={signOut}><FirstVisit me={me} onDone={() => { setPage("home"); loadMe(); }} /></Shell>
        : <Shell me={me} onSignOut={signOut} nav={me.role === "contractor" ? { page, go } : undefined}>{me.role === "client" ? <ClientHome /> : <ContractorArea key={navKey} me={me} page={page} go={go} />}</Shell>}
    </>
  );
}

// The retired share links (/portal/project/<token>, /portal/subcontractor/<token>).
export function PortalMoved() {
  return (
    <Shell>
      <div className="max-w-md mx-auto mt-10">
        <Card className="p-7 text-center">
          <img src={logoImg} alt="E-Tech Systems" className="h-14 object-contain mx-auto mb-5" />
          <h1 className="text-[20px] font-extrabold mb-2" style={{ color: NAVY }}>Project access has moved</h1>
          <p className="text-[14px] text-slate-600 mb-5">Shared links are no longer used. Your projects are now on the E-Tech portal, where you sign in with your work email.</p>
          <a href={`${(import.meta.env.VITE_PORTAL_URL || "").replace(/\/+$/, "")}/portal/login`} className="inline-flex h-11 px-5 rounded-xl text-white font-extrabold text-[15px] items-center" style={{ background: BLUE }}>Sign in to the portal</a>
        </Card>
      </div>
    </Shell>
  );
}
