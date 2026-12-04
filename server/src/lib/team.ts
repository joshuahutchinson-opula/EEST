import { ALLOWED_EMAIL_DOMAIN } from "./microsoftAuth";
import { TEAM_MEMBERS } from "./teamMembers";

// The people whose Outlook calendars the Calendar tab shows, and the email each task assignee
// name maps to. Names match the app's TEAM list (task assignees are stored by name). Emails
// default to firstname@<ALLOWED_EMAIL_DOMAIN>; set TEAM_EMAILS ("Name=email, Name=email") to
// replace the list.
const DEFAULT_TEAM = TEAM_MEMBERS.map((m) => m.name);

export interface TeamMember { name: string; email: string }

export function teamDirectory(): TeamMember[] {
  const configured = (process.env.TEAM_EMAILS || "")
    .split(",")
    .map((pair) => pair.split("=").map((s) => s.trim()))
    .filter(([name, email]) => name && email && email.includes("@"))
    .map(([name, email]) => ({ name, email: email.toLowerCase() }));
  if (configured.length > 0) return configured;
  return DEFAULT_TEAM.map((name) => ({ name, email: `${name.toLowerCase()}@${ALLOWED_EMAIL_DOMAIN}` }));
}

export function emailForTeamMember(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  return teamDirectory().find((m) => m.name.toLowerCase() === n || m.email === n)?.email ?? null;
}

// The team member an email belongs to, or null for anyone not on the team.
export function teamMemberForEmail(email: string | null | undefined): TeamMember | null {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  return teamDirectory().find((m) => m.email === e) ?? null;
}

// The name a signed-in person is recorded under: their team name when their email is on the team
// (how tasks, owners and history store people), otherwise their Microsoft display name. The full
// display name is kept separately for the user menu.
export function sessionIdentity(email: string | null | undefined, displayName: string | null | undefined): { name: string; displayName: string } {
  const display = String(displayName || email || "");
  const member = teamMemberForEmail(email);
  return { name: member?.name ?? display, displayName: display };
}

// Whether a name is one of the team's names (how assignees, owners and collaborators are stored).
export function isTeamName(name: unknown): name is string {
  return typeof name === "string" && teamDirectory().some((m) => m.name === name);
}
