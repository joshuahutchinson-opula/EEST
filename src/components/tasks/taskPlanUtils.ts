import { G, TEAM } from "../../lib/constants";
import { localDay } from "../../lib/utils";
import type { TaskPriority, TaskRepeat, TaskStatus } from "../../types";

// Shared by the project planner, the task details panel and My Tasks (EEST-019).

// Progress: the stored statuses are unchanged; "review" shows as In progress. Colours are theme
// tokens (EEST-055): as before in Dark and Jet Black, darker in Light so they stay readable.
export const PROGRESS: { id: "todo" | "in-progress" | "complete"; label: string; color: string }[] = [
  { id: "todo", label: "Not started", color: "var(--color-c-slate-400)" },
  { id: "in-progress", label: "In progress", color: "var(--color-c-blue-500)" },
  { id: "complete", label: "Completed", color: "var(--color-c-emerald-500)" },
];
export const progressOf = (s: TaskStatus): "todo" | "in-progress" | "complete" => (s === "review" ? "in-progress" : s);
export const progressLabel = (s: TaskStatus) => PROGRESS.find((p) => p.id === progressOf(s))!.label;

export const PRIORITY: { id: TaskPriority; label: string; color: string }[] = [
  { id: "urgent", label: "Urgent", color: "var(--color-c-rose-600)" },
  { id: "high", label: "Important", color: "var(--color-c-red-400)" },
  { id: "medium", label: "Medium", color: "var(--color-c-amber-400)" },
  { id: "low", label: "Low", color: "var(--color-c-slate-400)" },
];
export const priorityOf = (p: TaskPriority) => PRIORITY.find((x) => x.id === p) ?? PRIORITY[2];

export const REPEAT_OPTIONS: { id: TaskRepeat["freq"]; label: string }[] = [
  { id: "daily", label: "Daily" }, { id: "weekdays", label: "Weekdays" }, { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" }, { id: "yearly", label: "Yearly" }, { id: "custom", label: "Custom" },
];
export function repeatText(r: TaskRepeat | null | undefined): string {
  if (!r) return "Does not repeat";
  if (r.freq === "custom") return `Every ${r.every ?? 1} ${r.unit}${(r.every ?? 1) > 1 ? "s" : ""}`;
  return REPEAT_OPTIONS.find((o) => o.id === r.freq)?.label ?? r.freq;
}

// Dates as YYYY-MM-DD in local time.
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const todayYmd = () => ymd(new Date());
export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const isOverdue = (t: { dueDate?: string | null; status: TaskStatus }) => !!t.dueDate && t.status !== "complete" && t.dueDate.slice(0, 10) < todayYmd();

// Due-date groups (weeks end on Sunday). "Overdue", never "Late".
export const DUE_GROUPS = ["Overdue", "Today", "Tomorrow", "This week", "Next week", "Later", "No date"] as const;
export type DueGroup = (typeof DUE_GROUPS)[number];
export function dueGroup(due: string | null | undefined): DueGroup {
  const d = localDay(due);
  if (!d) return "No date";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return "Overdue";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  const toSunday = (7 - today.getDay()) % 7;
  if (days <= toSunday) return "This week";
  if (days <= toSunday + 7) return "Next week";
  return "Later";
}
// The due date a task gets when dropped into a due-date group (null = no change for Overdue).
export function dueForGroup(g: DueGroup): string | null | undefined {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const toSunday = (7 - today.getDay()) % 7;
  switch (g) {
    case "Today": return ymd(today);
    case "Tomorrow": return ymd(addDays(today, 1));
    case "This week": return ymd(addDays(today, Math.max(toSunday, 2)));
    case "Next week": return ymd(addDays(today, toSunday + 1));
    case "Later": return ymd(addDays(today, toSunday + 8));
    case "No date": return null;
    default: return undefined;
  }
}

export const memberOf = (name: string) => TEAM.find((t) => t.name === name);

export const selectCls = "h-7 rounded-lg px-2 text-meta cursor-pointer";
export const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" } as React.CSSProperties;
