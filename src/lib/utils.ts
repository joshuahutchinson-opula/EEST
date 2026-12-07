import { computeWorkbookTotals } from "../../server/src/lib/workbookTotals";
import { DEFAULT_EXCHANGE_RATE, TEAM } from "./constants";
import type { Project, ProjectStage, Quote, SessionUserInfo, Stage, SynthesisOverride } from "../types";

export function downloadCSV(filename: string, rows: string[][]) {
  const csv = rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function fmtDate(d: string) { return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }); }

export function fmtDateFull(d: string) { return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }

// Date-only values (due, purchase and warranty dates) are calendar days, not instants.
// new Date("2026-11-04") reads one as UTC midnight, which is the evening of Nov 3 in Jamaica. This
// takes the YYYY-MM-DD part as a local calendar day instead, with no timezone conversion. Use it to
// compare such dates, and fmtDay to show them.
export function localDay(d: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export function fmtDay(d: string | null | undefined, opts: { year?: boolean } = {}): string {
  const day = localDay(d);
  return day ? day.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(opts.year ? { year: "numeric" as const } : {}) }) : "—";
}

// The one money formatter (F32). Every amount is stored in USD; the top-bar USD | JMD switch is
// the only way to see JMD, converted at the live rate. No value (null/undefined) is not $0: it
// formats as an empty string so nothing is shown.
export function storedFxRate(): number {
  const r = parseFloat(localStorage.getItem("fx_rate") || "");
  return r > 0 ? r : DEFAULT_EXCHANGE_RATE;
}

export function makeFmt(currency: "USD" | "JMD", rate?: number, decimals = 0) {
  return (usdAmt: number | null | undefined, compact = false): string => {
    if (usdAmt === null || usdAmt === undefined || Number.isNaN(Number(usdAmt))) return "";
    const amt = Number(usdAmt) * (currency === "JMD" ? (rate ?? storedFxRate()) : 1);
    const sym = currency === "JMD" ? "J$" : "$";
    const sign = amt < 0 ? "-" : "";
    const abs = Math.abs(amt);
    if (compact) {
      const short = (v: number, unit: string) => `${sign}${sym}${v.toFixed(1).replace(/\.0$/, "")}${unit}`;
      if (abs >= 1_000_000_000) return short(abs / 1_000_000_000, "B");
      if (abs >= 1_000_000) return short(abs / 1_000_000, "M");
      if (abs >= 1_000) return `${sign}${sym}${(abs / 1_000).toFixed(0)}K`;
      return `${sign}${sym}${abs.toFixed(0)}`;
    }
    return `${sign}${sym}${abs.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  };
}

// "1 USD = J$157.20 · updated 2:30 PM", shown beside the switch and printed on JMD exports.
export function fxRateLabel(rate: number, updated: string | null): string {
  const time = updated ? new Date(updated) : null;
  const when = time && !Number.isNaN(time.getTime()) ? ` · updated ${time.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : "";
  return `1 USD = J$${rate.toFixed(2)}${when}`;
}

export function stageBadge(stage: Stage | string) {
  const map: Record<string, { label: string; cls: string }> = {
    "lead": { label: "Lead", cls: "bg-rose-500/15 text-rose-400" },
    "opportunity": { label: "Opportunity", cls: "bg-orange-500/15 text-orange-400" },
    "assessment-scheduled": { label: "Assessment", cls: "bg-amber-500/15 text-amber-400" },
    "assessment-completed": { label: "Assessed", cls: "bg-cyan-500/15 text-cyan-400" },
    "proposal": { label: "Proposal", cls: "bg-blue-500/15 text-blue-400" },
    "negotiation": { label: "Negotiating", cls: "bg-violet-500/15 text-violet-400" },
    "win": { label: "Won", cls: "bg-emerald-500/15 text-emerald-400" },
    "lose": { label: "Lost", cls: "bg-rose-500/15 text-rose-400" },
    "design": { label: "Design", cls: "bg-violet-500/15 text-violet-400" },
  };
  return map[stage] || map["lead"];
}

export function projectStageBadge(stage: ProjectStage | string) {
  const map: Record<string, { label: string; cls: string; color: string }> = {
    "support": { label: "Support", cls: "bg-amber-500/15 text-amber-400", color: "#f59e0b" },
    "planning": { label: "Planning", cls: "bg-blue-500/15 text-blue-400", color: "#3b82f6" },
    "procurement": { label: "Procurement", cls: "bg-violet-500/15 text-violet-400", color: "#8b5cf6" },
    "installation": { label: "Installation", cls: "bg-orange-500/15 text-orange-400", color: "#f97316" },
    "commissioning": { label: "Commissioning", cls: "bg-cyan-500/15 text-cyan-400", color: "#06b6d4" },
    "complete": { label: "Complete", cls: "bg-emerald-500/15 text-emerald-400", color: "#10b981" },
  };
  return map[stage] || map["planning"];
}

export function getDeduplicatedTeam(project: Project): { name: string; initials: string; color: string; roles: string[] }[] {
  const members: { name: string; initials: string; color: string; roles: string[] }[] = [];
  members.push({ name: project.assignee.name, initials: project.assignee.initials, color: project.assignee.color, roles: ["Account Owner"] });
  if (project.collaborators) {
    for (const c of project.collaborators) {
      const existing = members.find(m => m.name === c.name);
      if (existing) existing.roles.push(c.role);
      else members.push({ name: c.name, initials: c.initials, color: c.color, roles: [c.role] });
    }
  }
  return members;
}

// A project's displayed "value" is never manually entered once it's in the Project pipeline —
// it's always this, the live Workbook Synthesis grand total (with GCT), the same number
// Synthesis itself displays. Returns null when there's no quote yet or it's still empty, so
// callers can omit the value entirely rather than showing a misleading $0.
export function computeSynthesisTotal(quote: Quote | undefined | null, overrides: SynthesisOverride[] = []): number | null {
  if (!quote || quote.categories.length === 0) return null;
  const totals = computeWorkbookTotals(quote.categories, overrides);
  return totals.subtotal > 0 ? totals.total : null;
}

// The signed-in user as a TEAM-style member (name, initials, colour). The server maps the session's
// email to the team directory at sign-in (TEAM_MEMBERS + TEAM_EMAILS) and sends back the team
// name, so a TEAM entry matches only when the email is on the team — never by first name.
export function teamMemberFor(session: SessionUserInfo): { name: string; initials: string; color: string } {
  const known = TEAM.find((t) => t.name === session.name);
  if (known) return known;
  const name = (session.displayName || session.name).trim();
  const words = name.split(/\s+/).filter(Boolean);
  const initials = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] || "?").slice(0, 2);
  return { name: session.name.trim() || "Me", initials: initials.toUpperCase(), color: "#3b82f6" };
}

// Contract value (USD): the newest quote's total plus approved change orders. Null when there's
// neither.
export function contractValue(quoteTotal: number | null, approvedChangeOrders: number | undefined): number | null {
  const co = approvedChangeOrders || 0;
  if (quoteTotal == null && co === 0) return null;
  return (quoteTotal ?? 0) + co;
}

// A client as shown everywhere: "Full name (CODE)", or just the name without a code.
export const clientLabel = (c: { name: string; code?: string }) => (c.code ? `${c.name} (${c.code})` : c.name);
// Whether a client matches a search by name or code.
export const clientMatches = (c: { name: string; code?: string }, q: string) => { const t = q.trim().toLowerCase(); return !t || c.name.toLowerCase().includes(t) || (c.code || "").toLowerCase().includes(t); };
// Where the Clients page leaves a New Project prefill for the Pipeline to pick up.
export const NEW_PROJECT_PREFILL_KEY = "new_project_prefill";

// Project links are /project/<id>: copied from the Pipeline quick view, and used by notifications.
// Returns the id, or null when the path isn't a project link.
export function projectIdFromLink(path: string | null | undefined): string | null {
  return /^\/project\/([0-9a-f-]{36})\/?$/i.exec(path ?? "")?.[1] ?? null;
}
// Set when the app is opened on a project link, consumed once signed in.
export const PENDING_PROJECT_KEY = "pending_project_id";

// A project's newest quote version.
export function latestQuoteFor(quotes: Quote[], projectId: string): Quote | undefined {
  return quotes.filter((q) => q.projectId === projectId).sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
}
