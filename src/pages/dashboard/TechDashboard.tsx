import { useEffect, useRef, useState } from "react";
import { setUrl } from "../../lib/router";
import { clsx } from "clsx";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { useSessionUser } from "../../lib/contexts";
import { fmtDay, localDay } from "../../lib/utils";
import { daysUntil } from "./shared";
import type { Page, Subcontractor, Task, TaskStatus } from "../../types";
import { type DashTab, DashTabs, ProjectsTab, SupportTab, useDashboardCharts } from "./DashboardTabs";

const TASK_STATUS_LABELS: Record<TaskStatus, string> = { "todo": "To Do", "in-progress": "In Progress", "review": "Review", "complete": "Complete" };
const TASK_STATUS_COLORS: Record<TaskStatus, string> = { "todo": "#8b949e", "in-progress": "#3b82f6", "review": "#f59e0b", "complete": "#10b981" };
const MY_ROWS = 5;

// The technician's dashboard (F36): the same Projects and Support tabs as admins, without money
// (the server leaves it out), with the technician's own tasks highlighted. Their task list follows.
export function TechDashboard({ navigate }: { navigate: (p: Page) => void }) {
  const { name: myName, email: myEmail } = useSessionUser();
  const { data, animate } = useDashboardCharts();
  const [tab, setTab] = useState<DashTab>(() => (localStorage.getItem("tech_dashboard_tab") === "support" ? "support" : "projects"));
  const firstTab = useRef(true);
  useEffect(() => { localStorage.setItem("tech_dashboard_tab", tab); setUrl(tab === "projects" ? "/" : `/?tab=${tab}`, firstTab.current ? "replace" : "push"); firstTab.current = false; }, [tab]);
  const [myTasks, setMyTasks] = useState<(Task & { projectName: string })[] | null>(null);
  const [mySubTasks, setMySubTasks] = useState<(Task & { projectName: string })[]>([]);
  const [showAll, setShowAll] = useState<null | "tasks" | "sub">(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const projects = (await API.projects.list().catch(() => [])).filter((p) => p.pipelineType === "project");
      const projectName = new Map(projects.map((p) => [p.id, p.name]));
      const allTasks = (await Promise.all(projects.map((p) => API.tasks.list(p.id).catch(() => [] as Task[])))).flat();
      if (!alive) return;
      setMyTasks(allTasks.filter((t) => t.assignee === myName).map((t) => ({ ...t, projectName: projectName.get(t.projectId) || "—" })));
      // A technician's own subcontractor-assigned tasks, if their email matches a Subcontractor record.
      if (myEmail) {
        const subs = (await Promise.all(projects.map((p) => API.subcontractors.list(p.id).catch(() => [] as Subcontractor[])))).flat();
        const ids = new Set(subs.filter((s) => s.email && s.email.toLowerCase() === myEmail.toLowerCase()).map((s) => s.id));
        if (alive && ids.size) setMySubTasks(allTasks.filter((t) => t.subcontractorId && ids.has(t.subcontractorId)).map((t) => ({ ...t, projectName: projectName.get(t.projectId) || "—" })));
      }
    })();
    return () => { alive = false; };
  }, [myName, myEmail]);

  const byDue = (list: (Task & { projectName: string })[]) => [...list].sort((a, b) => {
    if ((a.status === "complete") !== (b.status === "complete")) return a.status === "complete" ? 1 : -1;
    return (localDay(a.dueDate)?.getTime() ?? Infinity) - (localDay(b.dueDate)?.getTime() ?? Infinity);
  });
  const openTask = (t: Task) => { localStorage.setItem("active_project_id", t.projectId); localStorage.setItem("pd_tab", "tasks"); navigate("project-detail"); };

  const taskList = (title: string, key: "tasks" | "sub", list: (Task & { projectName: string })[]) => {
    const sorted = byDue(list);
    const open = list.filter((t) => t.status !== "complete").length;
    const shown = showAll === key ? sorted : sorted.slice(0, MY_ROWS);
    return (
      <section className="rounded-xl p-[14px]" style={G.card}>
        <header className="h-5 flex items-center gap-2">
          <h3 className="text-[#8b949e] text-[12px] font-extrabold uppercase tracking-wide">{title}</h3>
          <span className="flex-1" />
          {sorted.length > MY_ROWS && <button onClick={() => setShowAll(showAll === key ? null : key)} className="text-[#58a6ff] text-[12px] font-bold hover:underline cursor-pointer">{showAll === key ? "Show fewer" : `View all (${sorted.length})`}</button>}
          <span className="text-white text-[13px] font-bold tabular-nums">{open} open</span>
        </header>
        {sorted.length === 0 ? <p className="text-[#8b949e] text-[13px] text-center py-4">No tasks assigned to you right now</p> : (
          <ul className="mt-2 flex flex-col gap-0.5">
            {shown.map((t) => {
              const overdue = t.status !== "complete" && t.dueDate && daysUntil(t.dueDate) < 0;
              return (
                <li key={t.id}>
                  <button onClick={() => openTask(t)} className="w-full h-[34px] px-1.5 rounded-md flex items-center gap-2 text-left hover:bg-white/[0.04] cursor-pointer min-w-0">
                    <span className="text-[11px] font-extrabold px-1.5 rounded-full flex-shrink-0 w-[5.5rem] text-center" style={{ background: `${TASK_STATUS_COLORS[t.status]}20`, color: TASK_STATUS_COLORS[t.status] }}>{TASK_STATUS_LABELS[t.status]}</span>
                    <span className="flex-1 min-w-0 truncate text-[12px]"><span className="text-white font-bold">{t.title}</span> <span className="text-[#8b949e]">· {t.projectName}</span></span>
                    {t.dueDate && <span className={clsx("text-[11px] tabular-nums whitespace-nowrap", overdue ? "text-rose-400 font-extrabold" : "text-[#8b949e]")}>{fmtDay(t.dueDate)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  };

  return (
    <div className="px-3 md:px-5 py-3 md:py-4 max-w-[1440px] mx-auto w-full space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-white font-extrabold text-xl md:text-2xl tracking-tight">My Dashboard</h1>
        <DashTabs tabs={["projects", "support"]} value={tab} onChange={setTab} />
      </div>
      {tab === "projects" ? <ProjectsTab data={data} navigate={navigate} animate={animate} me={myName} /> : <SupportTab data={data} navigate={navigate} animate={animate} me={myName} />}
      {myTasks == null ? <section className="h-[120px] rounded-xl animate-pulse" style={G.card} /> : taskList("My tasks", "tasks", myTasks)}
      {mySubTasks.length > 0 && taskList("My subcontractor assignments", "sub", mySubTasks)}
    </div>
  );
}
