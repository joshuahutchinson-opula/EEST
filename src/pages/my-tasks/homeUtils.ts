import { addDays, dueGroup, todayYmd, ymd } from "../../components/tasks/taskPlanUtils";
import type { MyTask, PrivateTask } from "../../types";

// EEST-032: the My Tasks home's filters (tiles and the 7-day strip) and date helpers.

export type Row = (MyTask & { private?: false }) | PrivateTask;
export type HomeFilter = { kind: "overdue" | "today" | "week" | "done" } | { kind: "day"; day: string };

export const sameFilter = (a: HomeFilter | null, b: HomeFilter) => !!a && a.kind === b.kind && (a.kind !== "day" || (b.kind === "day" && a.day === b.day));

// Weeks run Monday to Sunday, as the due-date groups do (they end on Sunday).
export function weekStart(): Date {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  return addDays(d, -((d.getDay() + 6) % 7));
}
export const nextSevenDays = (): string[] => { const d = new Date(); d.setHours(0, 0, 0, 0); return Array.from({ length: 7 }, (_, i) => ymd(addDays(d, i))); };

const dueDay = (r: Row) => (r.dueDate || "").slice(0, 10);
const THIS_WEEK = ["Today", "Tomorrow", "This week"];

export function inFilter(r: Row, f: HomeFilter): boolean {
  if (f.kind === "done") return r.status === "complete" && !!r.completedAt && new Date(r.completedAt) >= weekStart();
  if (r.status === "complete") return false;
  if (f.kind === "overdue") return dueGroup(r.dueDate) === "Overdue";
  if (f.kind === "today") return dueDay(r) === todayYmd();
  if (f.kind === "week") return THIS_WEEK.includes(dueGroup(r.dueDate));
  return f.kind === "day" && dueDay(r) === f.day;
}

export const filterLabel = (f: HomeFilter): string =>
  f.kind === "overdue" ? "Overdue" : f.kind === "today" ? "Due today" : f.kind === "week" ? "Due this week" : f.kind === "done" ? "Done this week"
    : new Date(`${(f as { day: string }).day}T00:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });

export const greetingWord = (hour = new Date().getHours()) => (hour < 12 ? "Morning" : hour < 17 ? "Afternoon" : "Evening");
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const mapsLink = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

// Whether the home's side sections (projects, devices, service requests and visits, mentions) have anything.
export const hasSide = (h: { projects: unknown[]; devicesToInstall: unknown[]; serviceRequests: unknown[]; visits: unknown[]; mentions: unknown[]; waitingOnOthers?: unknown[] } | null) =>
  !!h && (h.projects.length > 0 || h.devicesToInstall.length > 0 || h.serviceRequests.length > 0 || h.visits.length > 0 || h.mentions.length > 0 || (h.waitingOnOthers?.length ?? 0) > 0);
