import { toast } from "sonner";
import type { Page } from "../types";

// Addresses for every page and tab (EEST-004). The address bar is the source of truth: on load and on
// Back/Forward it is read here into the page plus the item ids the pages already read from
// localStorage (active_project_id, pd_tab, active_client_id, …), and navigating writes it back.
// Plain History API: `serve -s` already sends every path to the app. Portal paths (/portal…) are
// handled before this in App.tsx and never reach here.

// The address a signed-out visitor asked for, restored after Microsoft sign-in (which returns to "/").
export const PENDING_PATH_KEY = "pending_path";

// Signals a page that its address changed under it without a remount (e.g. a query change).
export const ROUTE_CHANGED = "route-changed";

const UUID = "[0-9a-f-]{36}";

export interface Location { page: Page | null; redirect?: string }

// Reads an address into a page, storing the ids it names where the pages look for them.
// page null = an address that isn't an EEST page.
export function readLocation(pathname = window.location.pathname, search = window.location.search): Location {
  const path = pathname.replace(/\/+$/, "") || "/";
  const q = new URLSearchParams(search);
  let m: RegExpExecArray | null;
  if (path === "/") {
    const t = q.get("tab");
    if (t === "sales" || t === "projects" || t === "support") { localStorage.setItem("dashboard_tab", t); if (t !== "sales") localStorage.setItem("tech_dashboard_tab", t); }
    else { localStorage.setItem("dashboard_tab", "sales"); localStorage.setItem("tech_dashboard_tab", "projects"); }
    return { page: "ops-dashboard" };
  }
  if (path === "/pipeline") return { page: "pipeline" };
  // FEAT-016: CAMS's "Edit in Operations Center" opens a client (?view=clients) or, for one not yet linked, Clients › CAMS (?view=cams).
  const view = q.get("view");
  if (path.startsWith("/clients") && (view === "clients" || view === "cams")) localStorage.setItem("clients_view", view);
  if (path === "/clients") { localStorage.removeItem("active_client_id"); return { page: "clients" }; }
  if ((m = new RegExp(`^/clients/(${UUID})$`, "i").exec(path))) {
    localStorage.setItem("active_client_id", m[1]);
    // CAMS links to a client's Portal users (INT-8).
    if (q.get("tab") === "users") { localStorage.setItem("client_tab", "users"); localStorage.setItem("clients_view", "clients"); }
    return { page: "clients" };
  }
  if (path === "/install") {
    // A notification link (EEST-008): open that project's install list at that device.
    const project = q.get("project");
    if (project) localStorage.setItem("install_expand_project_id", project);
    const device = q.get("device");
    if (device) localStorage.setItem("install_focus_device", device); else localStorage.removeItem("install_focus_device");
    // EEST-032: from My Tasks, only the devices assigned to you.
    if (q.get("mine") === "1") localStorage.setItem("install_mine_only", "1"); else localStorage.removeItem("install_mine_only");
    return { page: "install-tracker" };
  }
  if (path === "/inventory") return { page: "inventory" };
  if (path === "/my-tasks") return { page: "my-tasks" };
  if (path === "/procurement") { localStorage.removeItem("procurement_open_order"); return { page: "procurement" }; }
  if ((m = new RegExp(`^/procurement/(${UUID})$`, "i").exec(path))) { localStorage.setItem("procurement_open_order", m[1]); return { page: "procurement" }; }
  if (path === "/devices") return { page: "device-library" };
  if (path === "/workbook") return { page: "workbook" };
  if ((m = new RegExp(`^/workbook/(${UUID})$`, "i").exec(path))) { localStorage.setItem("wb_last_project", m[1]); return { page: "workbook" }; }
  // Old project links (/project/<id>) keep working.
  if ((m = new RegExp(`^/project/(${UUID})$`, "i").exec(path))) { localStorage.setItem("active_project_id", m[1]); localStorage.setItem("pd_tab", "overview"); return { page: "project-detail", redirect: `/projects/${m[1]}${search}` }; }
  if ((m = new RegExp(`^/projects/(${UUID})(?:/([a-z-]+))?(?:/([a-z-]+))?$`, "i").exec(path))) {
    const tab = (m[3] ? `${m[2]}/${m[3]}` : (m[2] || "overview")).toLowerCase();
    // EEST-039: an old Commissioning link opens the project on the Installation page.
    if (COMMISSIONING_TABS.has(tab)) {
      localStorage.setItem("install_expand_project_id", m[1]);
      localStorage.removeItem("install_focus_device"); localStorage.removeItem("install_mine_only");
      return { page: "install-tracker", redirect: `/install?project=${m[1]}` };
    }
    localStorage.setItem("active_project_id", m[1]);
    localStorage.setItem("pd_tab", tab);
    return { page: "project-detail" };
  }
  return { page: null };
}

// The address of a page, from the ids the pages keep in localStorage.
export function pathFor(page: Page): string {
  switch (page) {
    case "ops-dashboard": return "/";
    case "pipeline": return "/pipeline";
    case "clients": { const id = localStorage.getItem("active_client_id"); return id ? `/clients/${id}` : "/clients"; }
    case "install-tracker": return "/install";
    case "inventory": return "/inventory";
    case "my-tasks": return "/my-tasks";
    case "procurement": { const id = localStorage.getItem("procurement_open_order"); return id ? `/procurement/${id}` : "/procurement"; }
    case "device-library": return "/devices";
    case "workbook": { const id = localStorage.getItem("wb_last_project"); return id ? `/workbook/${id}` : "/workbook"; }
    case "project-detail": return projectPath(localStorage.getItem("active_project_id") || "", localStorage.getItem("pd_tab") || "overview");
    default: return "/";
  }
}

// Project tabs (EEST-005): five tabs, four with sub-tabs. A sub-tab's id is the old flat tab id
// (still what pd_tab and the pages use); its address is /projects/<id>/<group>/<sub>.
export const PROJECT_TAB_GROUPS: { id: string; label: string; subs: { id: string; seg: string; label: string }[] }[] = [
  { id: "overview", label: "Overview", subs: [{ id: "overview", seg: "", label: "Overview" }] },
  { id: "work", label: "Work", subs: [{ id: "tasks", seg: "tasks", label: "Tasks" }] },
  // EEST-040: one Equipment list (it replaced the Assets, Inventory and Procurement sub-tabs).
  { id: "equipment", label: "Equipment", subs: [{ id: "equipment", seg: "", label: "Equipment" }] },
  { id: "documents", label: "Documents", subs: [{ id: "documents", seg: "files", label: "Files" }, { id: "change-orders", seg: "change-orders", label: "Change orders" }, { id: "exports", seg: "exports", label: "Exports" }] },
  { id: "people", label: "People & history", subs: [{ id: "subcontractors", seg: "subcontractors", label: "Subcontractors" }, { id: "audit-log", seg: "audit-log", label: "Audit log" }] },
];
export const groupOfTab = (tab: string) => PROJECT_TAB_GROUPS.find((g) => g.subs.some((s) => s.id === tab)) ?? PROJECT_TAB_GROUPS[0];
// Tabs that were removed, and the tab their old links and remembered values open instead
// (EEST-038: Work › Schedule opens Work › Tasks). Commissioning links open the Installation page
// (readLocation); a remembered Commissioning tab opens Tasks.
const MOVED_TABS: Record<string, string> = { gantt: "tasks", schedule: "tasks", "work/schedule": "tasks", "work/gantt": "tasks", commissioning: "tasks", "work/commissioning": "tasks",
  // EEST-040: the Assets, Inventory and Procurement sub-tabs open the Equipment list.
  assets: "equipment", inventory: "equipment", procurement: "equipment", "equipment/assets": "equipment", "equipment/inventory": "equipment", "equipment/procurement": "equipment" };
// EEST-039: commissioning moved onto the Installation page.
const COMMISSIONING_TABS = new Set(["commissioning", "work/commissioning"]);
// A tab id from what pd_tab or an address holds: "work/tasks", an old flat id ("assets"), or a group ("work").
export function tabFromSegment(value: string | null | undefined): string {
  const v = (value || "overview").toLowerCase();
  if (MOVED_TABS[v]) return MOVED_TABS[v];
  const [g, sub] = v.split("/");
  const group = PROJECT_TAB_GROUPS.find((x) => x.id === g);
  if (group && sub) return group.subs.find((s) => s.seg === sub || s.id === sub)?.id ?? group.subs[0].id;
  if (group) {
    const remembered = localStorage.getItem(`pd_sub:${group.id}`);
    if (remembered && group.subs.some((s) => s.id === remembered)) return remembered;
    return (remembered && MOVED_TABS[remembered]) || group.subs[0].id;
  }
  for (const x of PROJECT_TAB_GROUPS) { const s = x.subs.find((s) => s.id === v || s.seg === v); if (s) return s.id; }
  return "overview";
}
export function projectPath(projectId: string, tab = "overview") {
  const id = tabFromSegment(tab);
  if (id === "overview") return `/projects/${projectId}`;
  const g = groupOfTab(id);
  const seg = g.subs.find((s) => s.id === id)!.seg;
  return seg ? `/projects/${projectId}/${g.id}/${seg}` : `/projects/${projectId}/${g.id}`;
}
// A task, opened: its project's Tasks tab with ?task=<id>.
export const taskPath = (projectId: string, taskId: string) => `${projectPath(projectId, "tasks")}?task=${taskId}`;

// Puts an address in the bar. keepQuery: when only the path is given and it already matches, keep the
// current query (e.g. ?task=…) rather than adding a history step.
export function setUrl(path: string, mode: "push" | "replace" = "push", opts: { keepQuery?: boolean } = {}) {
  const current = window.location.pathname + window.location.search;
  if (current === path) return;
  if (opts.keepQuery && !path.includes("?") && window.location.pathname === path) return;
  if (mode === "push") window.history.pushState({}, "", path);
  else window.history.replaceState({}, "", path);
}

// The current address's query value, e.g. queryParam("task").
export const queryParam = (name: string) => new URLSearchParams(window.location.search).get(name);

// Copies a full link to an EEST address.
export async function copyLink(path: string) {
  const url = window.location.origin + path;
  try { await navigator.clipboard.writeText(url); toast.success("Link copied"); }
  catch { window.prompt("Copy this link", url); }
}

// Opens an EEST address from anywhere (components without navigate): a history step, then the app
// reads it as it does Back/Forward.
export function goTo(path: string) {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
