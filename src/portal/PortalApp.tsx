import { useCallback, useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { AlertTriangle, ArrowLeft, Camera, CheckCircle2, ChevronRight, FileText, LogOut, Mail, MapPin, Phone, Truck, Upload, Wrench } from "lucide-react";
import logoImg from "../assets/2026-06-14_21.13.34_e-techsystemsja.com_2f51395e09e8-removebg-preview (1).png";
import { API_BASE, fileHref } from "../api";
import { ApprovalDialog } from "../pages/public/ApprovalDialog";
import { fmtDay } from "../lib/utils";

// The client and contractor portal (F25): its own sign-in (an emailed 6-digit code), its own token
// and its own light E-Tech look. It only ever calls /api/portal/*.

const TOKEN_KEY = "portal_token";
const BLUE = "#0069B8";
const NAVY = "#1D4D89";
const STAGE_LABEL: Record<string, string> = { support: "Support", planning: "Planning", procurement: "Procurement", installation: "Installation", commissioning: "Commissioning", complete: "Complete" };
const TASK_LABEL: Record<string, string> = { todo: "To do", "in-progress": "In progress", review: "In review", complete: "Done" };

const MOVED_KEY = "portal_moved_to_cams";
const CAMS_URL = "https://cams.e-techsystemsja.com/";

class PortalApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {};
  if (!(init.body instanceof FormData)) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/portal${path}`, { ...init, headers });
  const body = await res.json().catch(() => null);
  if (res.status === 401) {
    // A client's old session: clients use CAMS as their portal now (EEST-010).
    if (body?.movedToCams) sessionStorage.setItem(MOVED_KEY, "1");
    localStorage.removeItem(TOKEN_KEY); window.dispatchEvent(new Event("portal-signed-out"));
  }
  if (!res.ok) throw new PortalApiError(res.status, body?.error || "Something went wrong");
  return body as T;
}

interface Me { email: string; name: string; role: "client" | "contractor"; company: { id: string; name: string } }
interface TeamContact { name: string; role: string; initials: string; color: string; email: string | null; phone: string | null }

// ── Shell ──────────────────────────────────────────────────────────────────
function Shell({ me, onSignOut, children }: { me?: Me | null; onSignOut?: () => void; children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col" style={{ background: "#f3f6fa", color: "#0f172a", fontFamily: "Inter, system-ui, sans-serif" }}>
      <header className="bg-white" style={{ borderBottom: `3px solid ${BLUE}` }}>
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0"><img src={logoImg} alt="E-Tech Systems" className="h-10 object-contain" /><span className="hidden sm:block text-body font-bold uppercase tracking-widest" style={{ color: NAVY }}>Portal</span></div>
          {me && (
            <div className="flex items-center gap-3 min-w-0">
              <div className="text-right min-w-0"><p className="text-[14px] font-bold truncate">{me.name}</p><p className="text-meta text-slate-500 truncate">{me.company.name}</p></div>
              <button onClick={onSignOut} className="h-9 px-3 rounded-lg text-body font-bold flex items-center gap-1.5 border border-slate-200 hover:bg-slate-50 cursor-pointer" aria-label="Sign out"><LogOut className="w-4 h-4" /><span className="hidden sm:inline">Sign out</span></button>
            </div>
          )}
        </div>
      </header>
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 py-6">{children}</main>
      <footer className="text-center text-meta text-slate-500 py-5">Operations Center by E-Tech Systems</footer>
    </div>
  );
}

const Card = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <div className={`bg-white rounded-2xl border border-slate-200 p-5 ${className}`}>{children}</div>;
const H2 = ({ icon: Icon, children }: { icon: typeof FileText; children: React.ReactNode }) => <h2 className="flex items-center gap-2 text-[16px] font-extrabold mb-3" style={{ color: NAVY }}><Icon className="w-4 h-4" />{children}</h2>;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-[14px] text-slate-500">{children}</p>;
const Bar = ({ pct }: { pct: number }) => <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: BLUE }} /></div>;
const fmtWhen = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

function TeamCard({ team }: { team: TeamContact[] }) {
  if (!team.length) return null;
  return (
    <Card>
      <H2 icon={CheckCircle2}>Your E-Tech team</H2>
      <div className="grid sm:grid-cols-2 gap-3">
        {team.map((t) => (
          <div key={t.role} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3">
            <div className="w-11 h-11 rounded-full flex items-center justify-center text-white font-extrabold text-[14px] shrink-0" style={{ background: t.color }}>{t.initials}</div>
            <div className="min-w-0 flex-1"><p className="font-bold text-[15px]">{t.name}</p><p className="text-meta text-slate-500">{t.role}</p></div>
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
    try { const r = await call<{ token: string }>("/auth/verify", { method: "POST", body: JSON.stringify({ email, code }) }); localStorage.setItem(TOKEN_KEY, r.token); window.history.replaceState({}, "", "/portal"); onSignedIn(); }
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
          <p className="text-[14px] text-slate-500 mb-5">Follow your projects with E-Tech Systems. We'll email you a 6-digit code; no password needed.</p>
          {moved ? (
            <div className="space-y-3">
              <p className="text-[16px] font-extrabold" style={{ color: NAVY }}>Your project portal has moved to CAMS</p>
              <p className="text-[14px] text-slate-600">Follow your projects, approve change orders and raise service requests in CAMS, E-Tech's client portal.</p>
              <a href={moved} className="w-full h-12 rounded-xl text-white font-extrabold text-[15px] flex items-center justify-center" style={{ background: BLUE }}>Open CAMS</a>
              <button type="button" onClick={() => { sessionStorage.removeItem(MOVED_KEY); setMoved(null); }} className="w-full text-body text-slate-500 cursor-pointer">Contractor? Sign in with another email</button>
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
              <button disabled={busy || code.length !== 6} className="w-full h-12 rounded-xl text-white font-extrabold text-[15px] cursor-pointer disabled:opacity-60" style={{ background: BLUE }}>{busy ? "Checking…" : "Sign in"}</button>
              <div className="flex justify-between text-body"><button type="button" onClick={() => { setStep("email"); setCode(""); }} className="text-slate-500 cursor-pointer">Use another email</button><button type="button" disabled={busy} onClick={() => send()} className="font-bold cursor-pointer" style={{ color: BLUE }}>Send a new code</button></div>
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
              <div className="flex items-start justify-between gap-2"><p className="font-extrabold text-[16px]">{p.name}</p><ChevronRight className="w-5 h-5 text-slate-400 shrink-0" /></div>
              {p.location && <p className="text-body text-slate-500 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5" />{p.location}</p>}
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
        {p.location && <p className="text-[14px] text-slate-500 flex items-center gap-1"><MapPin className="w-4 h-4" />{p.location}</p>}
        {p.summary && <p className="text-[14px] mt-2">{p.summary}</p>}
        <div className="flex items-center gap-3 mt-4"><span className="px-3 h-7 rounded-full text-body font-bold flex items-center text-white" style={{ background: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}</span>{p.dueDate && <span className="text-body text-slate-500">Target {fmtWhen(p.dueDate)}</span>}</div>
        {p.stage !== "support" && pr && (
          <div className="mt-4">
            <div className="flex justify-between text-body font-bold mb-1"><span>Progress</span><span>{pr.percent}%</span></div>
            <Bar pct={pr.percent} />
            {pr.zones.length > 0 && (
              <table className="w-full text-[14px] mt-4"><thead><tr className="text-left text-slate-500 text-meta"><th className="py-1 font-bold">Area</th><th className="font-bold">Devices</th><th className="font-bold">Installed</th><th className="font-bold">Commissioned</th></tr></thead>
                <tbody>{pr.zones.map((z) => <tr key={z.name} className="border-t border-slate-100"><td className="py-2 font-bold">{z.name}</td><td>{z.devices}</td><td>{z.installed}</td><td>{z.commissioned}</td></tr>)}</tbody></table>
            )}
            <p className="text-meta text-slate-400 mt-2">Updates every 30 seconds.</p>
          </div>
        )}
      </Card>
      <TeamCard team={p.team} />
      {p.stage === "support" && (
        <Card>
          <H2 icon={Wrench}>Support requests</H2>
          {p.supportTasks.length === 0 ? <Empty>No support requests.</Empty> : (
            <ul className="divide-y divide-slate-100">{p.supportTasks.map((t) => <li key={t.id} className="py-2.5 flex items-center justify-between gap-3"><div><p className="font-bold text-[14px]">{t.title}</p><p className="text-meta text-slate-500">Opened {fmtWhen(t.createdAt)}{t.requestedBy && ` by ${t.requestedBy}`}{t.completedAt && ` · closed ${fmtWhen(t.completedAt)}`}</p></div><span className={`text-meta font-bold px-2.5 h-6 rounded-full flex items-center ${t.status === "complete" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{TASK_LABEL[t.status] ?? t.status}</span></li>)}</ul>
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
              {co.status !== "submitted" && <p className="text-meta text-slate-500 mt-1">{co.signerName ? `Approved by ${co.signerName}` : co.status === "rejected" ? "Declined" : "Decided"}{co.decidedAt && ` · ${fmtWhen(co.decidedAt)}`}{co.note && ` · ${co.note}`}</p>}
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
              <ol className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-meta text-slate-500">{o.events.map((e, i) => <li key={i}>{PO_LABEL[e.stage] ?? e.stage} {fmtWhen(e.occurredAt)}</li>)}</ol>
            </li>
          ))}</ul>
        </Card>
      )}
      <Card>
        <H2 icon={FileText}>Documents</H2>
        {p.documents.length === 0 ? <Empty>No documents shared yet.</Empty> : <ul className="divide-y divide-slate-100">{p.documents.map((d) => <li key={d.id} className="py-2.5 flex items-center justify-between gap-3"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="font-bold text-[14px] hover:underline" style={{ color: BLUE }}>{d.filename}</a><span className="text-meta text-slate-500">{fmtWhen(d.createdAt)}</span></li>)}</ul>}
      </Card>
      {p.photos.length > 0 && (
        <Card>
          <H2 icon={Camera}>Install photos</H2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{p.photos.map((ph, i) => <a key={i} href={fileHref(ph.url)} target="_blank" rel="noreferrer" className="block"><img src={fileHref(ph.url)} alt={ph.device} className="w-full aspect-square object-cover rounded-lg bg-slate-100" /><p className="text-meta text-slate-500 mt-1 truncate">{ph.zone} · {ph.device}</p></a>)}</div>
        </Card>
      )}
    </div>
  );
}

// ── Contractor ─────────────────────────────────────────────────────────────
interface ContractorProjectSummary { id: string; name: string; location: string; stage: string; dueDate: string | null; devices: number; installed: number; openTasks: number }
interface ContractorProject {
  id: string; name: string; location: string; stage: string; dueDate: string | null;
  devices: { id: string; name: string; type: string; location: string; zone: string; status: string; photos: string[] }[];
  tasks: { id: string; title: string; description: string; status: string; priority: string; dueDate: string | null }[];
  documents: { id: string; filename: string; fileUrl: string; uploadedBy?: string; createdAt: string }[];
  team: TeamContact[];
}

function ContractorHome() {
  const [projects, setProjects] = useState<ContractorProjectSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (!open) call<ContractorProjectSummary[]>("/contractor/projects").then(setProjects).catch(() => setProjects([])); }, [open]);
  if (open) return <ContractorProjectView id={open} onBack={() => setOpen(null)} />;
  return (
    <div className="space-y-4">
      <h1 className="text-[24px] font-extrabold" style={{ color: NAVY }}>Your work with E-Tech</h1>
      {projects === null ? <Empty>Loading…</Empty> : projects.length === 0 ? <Card><Empty>You aren't assigned to any active projects.</Empty></Card> : (
        <div className="grid sm:grid-cols-2 gap-3">{projects.map((p) => (
          <button key={p.id} onClick={() => setOpen(p.id)} className="text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 cursor-pointer">
            <div className="flex items-start justify-between gap-2"><p className="font-extrabold text-[16px]">{p.name}</p><ChevronRight className="w-5 h-5 text-slate-400 shrink-0" /></div>
            {p.location && <p className="text-body text-slate-500 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5" />{p.location}</p>}
            <p className="text-body mt-3">{p.installed} of {p.devices} devices installed · {p.openTasks} open task{p.openTasks === 1 ? "" : "s"}</p>
          </button>
        ))}</div>
      )}
    </div>
  );
}

function ContractorProjectView({ id, onBack }: { id: string; onBack: () => void }) {
  const [p, setP] = useState<ContractorProject | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => call<ContractorProject>(`/contractor/projects/${id}`).then(setP).catch((e) => toast.error((e as Error).message)), [id]);
  useEffect(() => { load(); }, [load]);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => { setBusy(key); try { await fn(); toast.success(ok); await load(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); } };
  const upload = (path: string, file: File) => { const fd = new FormData(); fd.append("file", file); return call(path, { method: "POST", body: fd }); };
  if (!p) return <Empty>Loading…</Empty>;
  const zones = [...new Set(p.devices.map((d) => d.zone))];
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-[14px] font-bold cursor-pointer" style={{ color: BLUE }}><ArrowLeft className="w-4 h-4" /> All projects</button>
      <Card>
        <h1 className="text-[22px] font-extrabold" style={{ color: NAVY }}>{p.name}</h1>
        {p.location && <p className="text-[14px] text-slate-500 flex items-center gap-1"><MapPin className="w-4 h-4" />{p.location}</p>}
        <p className="text-body mt-2"><span className="font-bold" style={{ color: BLUE }}>{STAGE_LABEL[p.stage] ?? p.stage}</span>{p.dueDate && ` · target ${fmtWhen(p.dueDate)}`}</p>
      </Card>
      <TeamCard team={p.team} />
      <Card>
        <H2 icon={Camera}>Your devices</H2>
        {p.devices.length === 0 ? <Empty>No devices are assigned to your company on this project.</Empty> : zones.map((z) => (
          <div key={z} className="mb-4 last:mb-0">
            <p className="text-label font-bold uppercase tracking-wider text-slate-500 mb-1">{z}</p>
            <ul className="divide-y divide-slate-100">{p.devices.filter((d) => d.zone === z).map((d) => (
              <li key={d.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0"><p className="font-bold text-[14px]">{d.name}</p><p className="text-meta text-slate-500">{d.status === "complete" ? "Installed" : d.status === "in-progress" ? "In progress" : d.status === "failed" ? "Needs attention" : "Not started"} · {d.photos.length} photo{d.photos.length === 1 ? "" : "s"}</p></div>
                <div className="flex items-center gap-2">
                  <label className="h-9 px-3 rounded-lg text-body font-bold border border-slate-200 flex items-center gap-1 cursor-pointer"><Upload className="w-3.5 h-3.5" /> Photo<input type="file" accept="image/*" capture="environment" className="hidden" disabled={busy === d.id} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) act(d.id, () => upload(`/contractor/devices/${d.id}/photo`, f), "Photo added"); }} /></label>
                  {d.status !== "complete"
                    ? <button disabled={busy === d.id} onClick={() => act(d.id, () => call(`/contractor/devices/${d.id}`, { method: "PATCH", body: JSON.stringify({ status: "complete" }) }), "Marked installed")} className="h-9 px-3 rounded-lg text-white text-body font-bold cursor-pointer disabled:opacity-60" style={{ background: "#10b981" }}>Mark installed</button>
                    : <span className="text-body font-bold text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" /> Installed</span>}
                </div>
              </li>
            ))}</ul>
          </div>
        ))}
      </Card>
      <Card>
        <H2 icon={CheckCircle2}>Your tasks</H2>
        {p.tasks.length === 0 ? <Empty>No tasks are assigned to your company.</Empty> : <ul className="divide-y divide-slate-100">{p.tasks.map((t) => (
          <li key={t.id} className="py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0"><p className="font-bold text-[14px]">{t.title}</p>{t.description && <p className="text-body text-slate-600">{t.description}</p>}<p className="text-meta text-slate-500">{TASK_LABEL[t.status] ?? t.status}{t.dueDate && ` · due ${fmtWhen(t.dueDate)}`}</p></div>
            {t.status !== "complete"
              ? <button disabled={busy === t.id} onClick={() => act(t.id, () => call(`/contractor/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status: "complete" }) }), "Task completed")} className="h-9 px-3 rounded-lg text-white text-body font-bold cursor-pointer shrink-0" style={{ background: BLUE }}>Complete</button>
              : <button disabled={busy === t.id} onClick={() => act(t.id, () => call(`/contractor/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status: "in-progress" }) }), "Task reopened")} className="h-9 px-3 rounded-lg text-body font-bold border border-slate-200 cursor-pointer shrink-0">Reopen</button>}
          </li>
        ))}</ul>}
      </Card>
      <Card>
        <div className="flex items-center justify-between mb-3"><H2 icon={FileText}>Your paperwork</H2>
          <label className="h-9 px-3 rounded-lg text-white text-body font-bold flex items-center gap-1 cursor-pointer -mt-3" style={{ background: BLUE }}><Upload className="w-3.5 h-3.5" /> Upload<input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) act("doc", () => upload(`/contractor/projects/${id}/documents`, f), "Uploaded"); }} /></label></div>
        {p.documents.length === 0 ? <Empty>Nothing uploaded yet.</Empty> : <ul className="divide-y divide-slate-100">{p.documents.map((d) => <li key={d.id} className="py-2.5 flex items-center justify-between gap-3"><a href={fileHref(d.fileUrl)} target="_blank" rel="noreferrer" className="font-bold text-[14px] hover:underline" style={{ color: BLUE }}>{d.filename}</a><span className="text-meta text-slate-500">{fmtWhen(d.createdAt)}</span></li>)}</ul>}
      </Card>
    </div>
  );
}

// ── App ────────────────────────────────────────────────────────────────────
export function PortalApp() {
  const [me, setMe] = useState<Me | null | undefined>(() => (localStorage.getItem(TOKEN_KEY) ? undefined : null));
  const loadMe = useCallback(() => call<Me>("/me").then(setMe).catch(() => { localStorage.removeItem(TOKEN_KEY); setMe(null); }), []);
  useEffect(() => { if (me === undefined) loadMe(); }, [me, loadMe]);
  useEffect(() => { const out = () => setMe(null); window.addEventListener("portal-signed-out", out); return () => window.removeEventListener("portal-signed-out", out); }, []);
  useEffect(() => { document.title = "E-Tech Portal"; }, []);
  const signOut = () => { localStorage.removeItem(TOKEN_KEY); setMe(null); };
  return (
    <>
      <Toaster position="top-center" richColors />
      {me === undefined ? <Shell><Empty>Loading…</Empty></Shell>
        : me === null ? <Login onSignedIn={() => setMe(undefined)} />
        : <Shell me={me} onSignOut={signOut}>{me.role === "client" ? <ClientHome /> : <ContractorHome />}</Shell>}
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
