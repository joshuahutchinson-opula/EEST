import { type WorkbookSystem } from "../../server/src/lib/workbookTotals";
import { TEAM_MEMBERS } from "../../server/src/lib/teamMembers";
import type { AssetCategory, CameraType, LeadSource, ProjectColumn, SupportType } from "../types";

export const TEAM = TEAM_MEMBERS;


export const TEAM_ALPHABETICAL = [...TEAM].sort((a, b) => a.name.localeCompare(b.name));

// The Dashboard calendar's team filter. A person can sit on more than one team (Rochelle does).
export const CALENDAR_TEAMS = {
  Sales: ["Roger", "Donovan", "Michael", "Denise", "Rochelle"],
  Tech: ["Joshua", "Shanice", "Shavene", "Marvin", "Akeem", "Rochelle", "Venessa"],
} as const;
export type CalendarTeam = keyof typeof CALENDAR_TEAMS;

// EEST-052: the glass surfaces follow the theme (src/index.css); Dark keeps the values these had.
export const G = {
  card: { background: "var(--glass-card)", backdropFilter: "blur(24px) saturate(160%)", WebkitBackdropFilter: "blur(24px) saturate(160%)", border: "1px solid rgba(var(--ink),0.11)", boxShadow: "0 4px 24px rgba(0,0,0,calc(0.45*var(--shadow-k))), inset 0 1px 0 rgba(255,255,255,0.09)" } as React.CSSProperties,
  panel: { background: "rgba(var(--panel),0.72)", backdropFilter: "blur(40px) saturate(180%)", WebkitBackdropFilter: "blur(40px) saturate(180%)", border: "1px solid rgba(var(--ink),0.10)", boxShadow: "0 8px 40px rgba(0,0,0,calc(0.6*var(--shadow-k))), inset 0 1px 0 rgba(255,255,255,0.08)" } as React.CSSProperties,
  subtle: { background: "var(--glass-subtle)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", border: "1px solid rgba(var(--ink),0.07)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05)" } as React.CSSProperties,
  input: { background: "var(--glass-input)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)", border: "1px solid rgba(var(--ink),0.10)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,calc(0.2*var(--shadow-k)))" } as React.CSSProperties,
  btn: { background: "var(--glass-btn)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.08)" } as React.CSSProperties,
  liquidGlass: { background: "var(--glass-liquid)", backdropFilter: "blur(28px) saturate(180%)", WebkitBackdropFilter: "blur(28px) saturate(180%)", border: "1px solid rgba(var(--ink),0.14)", boxShadow: "0 8px 32px rgba(0,0,0,calc(0.4*var(--shadow-k))), inset 0 1px 0 rgba(255,255,255,0.10)", borderRadius: "16px" } as React.CSSProperties,
};

export const SYSTEM_DISPLAY: Record<WorkbookSystem, { label: string; short: string; tint: string }> = {
  VSS: { label: "Video Surveillance", short: "Video", tint: "rgba(59,130,246,0.06)" },
  EAC: { label: "Access Control", short: "Access", tint: "rgba(139,92,246,0.06)" },
  Intercom: { label: "Intercom", short: "Intercom", tint: "rgba(20,184,166,0.06)" },
};

export const PROJECT_COLUMNS: ProjectColumn[] = [
  { id: "support", label: "Support Tasks", color: "#f59e0b" },
  { id: "sla", label: "Client SLA", color: "#14b8a6" },
  { id: "planning", label: "Planning", color: "#3b82f6" },
  { id: "procurement", label: "Procurement", color: "#8b5cf6" },
  { id: "installation", label: "Installation", color: "#f97316" },
  { id: "commissioning", label: "Commissioning", color: "#06b6d4" },
  { id: "complete", label: "Complete", color: "#10b981" },
];

export const SUPPORT_TYPE_LABELS: Record<SupportType, string> = {
  "contract-support": "Contract Support",
  "pre-paid": "Pre-Paid",
  "post-paid": "Post-Paid",
  "sla": "SLA",
};

export const CAMERA_TYPES: CameraType[] = ["Dome", "Bullet", "PTZ", "Box", "Panoramic", "Thermal"];

export const LEAD_SOURCE_STYLES: Record<LeadSource, { bg: string; text: string }> = {
  "Tender": { bg: "rgba(59,130,246,0.15)", text: "var(--color-c-blue-400)" },
  "Single Source": { bg: "rgba(16,185,129,0.15)", text: "var(--color-c-emerald-400)" },
  "Inbound": { bg: "rgba(139,92,246,0.15)", text: "var(--color-c-violet-400)" },
  "Referral": { bg: "rgba(245,158,11,0.15)", text: "var(--color-c-amber-400)" },
  "Recurring Client": { bg: "rgba(236,72,153,0.15)", text: "var(--color-c-pink-400)" },
  "Outbound": { bg: "rgba(239,68,68,0.15)", text: "var(--color-c-red-400)" },
};
// A lead source's chip colours; free-text sources (e.g. a person, from the sales forecast) are grey.
export const leadSourceStyle = (source: string | undefined) =>
  source ? (LEAD_SOURCE_STYLES as Record<string, { bg: string; text: string }>)[source] ?? { bg: "rgba(139,148,158,0.15)", text: "var(--color-fg-3)" } : null;

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = { camera: "Camera", "access-control": "Access Control", "network-hardware": "Network Hardware", "cable-wire": "Cable / Wire", intercom: "Intercom", software: "Software", other: "Other" };
