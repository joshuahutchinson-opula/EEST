import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Lock, Plus, Trash2, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { useAutoTutorial, useSessionUser } from "../../lib/contexts";
import { goTo, taskPath } from "../../lib/router";
import { fmtDay } from "../../lib/utils";
import { Skeleton } from "../../components/Skeleton";
import { TaskDetailsPanel } from "../../components/tasks/TaskDetails";
import { DUE_GROUPS, PRIORITY, PROGRESS, dueGroup, isOverdue, priorityOf, progressOf, selectCls, selectStyle } from "../../components/tasks/taskPlanUtils";
import { ClosingNotesDialog } from "../../components/tasks/taskPlanUi";
import type { MyTask, MyTasksData, MyTasksHome as HomeData, Page, PrivateTask, Subcontractor, Task, TaskPlan, TaskPriority, TaskStatus, TutorialStep } from "../../types";
import { MyTasksHome } from "./MyTasksHome";
import { type HomeFilter, type Row, filterLabel, hasSide, inFilter } from "./homeUtils";
import { themed } from "../../lib/contrast";

// My Tasks (EEST-019), for technicians only: every task assigned to them across projects, the tasks
// they created, and their private tasks (personal to-dos, seen only by them), grouped by due date.

export const MY_TASKS_STEPS: TutorialStep[] = [
  { target: "mt-views", title: "Your Tasks in One Place", description: "Assigned to me has every task assigned to you across your projects, plus your private tasks. Created by me has the tasks you made for others. Important has the Urgent and Important ones." },
  { target: "mt-add", title: "Quick Add", description: "Type a to-do and press Enter. These are private: only you see them, and they aren't on any project." },
  { target: "mt-groups", title: "Grouped by Due Date", description: "Overdue, Today, Tomorrow, This week, Next week, Later and No date. Tick the circle to complete a task; click it to open its details without leaving the page." },
];

type View = "assigned" | "created" | "important";
const isPrivate = (r: Row): r is PrivateTask => r.private === true;

export function MyTasksPage(_props: { navigate: (p: Page) => void }) {
  useAutoTutorial("my-tasks", MY_TASKS_STEPS);
  const [data, setData] = useState<MyTasksData | null>(null);
  const [view, setView] = useState<View>("assigned");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [closing, setClosing] = useState<MyTask | null>(null);
  const [openPrivate, setOpenPrivate] = useState<string | null>(null);
  const [openTask, setOpenTask] = useState<{ projectId: string; task: Task; plan: TaskPlan; subs: Subcontractor[] } | null>(null);

  // EEST-032: the home sections above the list (read only), and the tile / day filter on the list.
  const [home, setHome] = useState<HomeData | null>(null);
  const [filter, setFilter] = useState<HomeFilter | null>(null);
  // Where the right column sticks on wide screens: under the top bar (56px), and under the
  // "Viewing as Tech" banner (32px) when it shows (EEST-031), with a 16px gap.
  const stickyTop = useSessionUser().canSwitchView ? "104px" : "72px";
  const load = useCallback(() => {
    API.myTasks.home().then(setHome).catch(() => {});
    return API.myTasks.list().then(setData).catch((e) => toast.error(e instanceof Error ? e.message : "Could not load your tasks"));
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows: Row[] = useMemo(() => {
    if (!data) return [];
    const important = (p: TaskPriority) => p === "urgent" || p === "high";
    const tasks = data.tasks.filter((t) => (view === "created" ? t.createdByMe : view === "important" ? t.assignedToMe && important(t.priority) : t.assignedToMe));
    const mine = view === "created" ? [] : data.private.filter((t) => view !== "important" || important(t.priority));
    return [...tasks, ...mine];
  }, [data, view]);
  const open = rows.filter((r) => r.status !== "complete" && (!filter || inFilter(r, filter)));
  const done = rows.filter((r) => r.status === "complete");
  const filteredDone = filter?.kind === "done" ? done.filter((r) => inFilter(r, filter)) : null;
  const mine: Row[] = useMemo(() => (data ? [...data.tasks.filter((t) => t.assignedToMe), ...data.private] : []), [data]);

  const addPrivate = async () => {
    if (!title.trim()) return;
    try { const t = await API.myTasks.addPrivate({ title: title.trim(), dueDate: due || null }); setData((d) => d && { ...d, private: [...d.private, t] }); setTitle(""); setDue(""); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add it"); }
  };
  const setPrivate = async (id: string, change: Partial<PrivateTask>) => {
    setData((d) => d && { ...d, private: d.private.map((t) => (t.id === id ? { ...t, ...change } : t)) });
    try { const t = await API.myTasks.updatePrivate(id, change); setData((d) => d && { ...d, private: d.private.map((x) => (x.id === id ? t : x)) }); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not save"); load(); }
  };
  const removePrivate = async (id: string) => {
    const before = data;
    setData((d) => d && { ...d, private: d.private.filter((t) => t.id !== id) }); setOpenPrivate(null);
    let undone = false;
    toast("Task deleted", { duration: 6000, action: { label: "Undo", onClick: () => { undone = true; setData(before); } } });
    setTimeout(() => { if (!undone) API.myTasks.deletePrivate(id).catch(() => { toast.error("Could not delete"); load(); }); }, 6000);
  };
  // One click: complete (a CAMS request asks for closing notes) or reopen.
  const toggle = async (r: Row, notes?: string) => {
    const status: TaskStatus = r.status === "complete" ? "todo" : "complete";
    if (isPrivate(r)) return setPrivate(r.id, { status });
    if (status === "complete" && r.cams && notes === undefined) { setClosing(r); return; }
    setData((d) => d && { ...d, tasks: d.tasks.map((t) => (t.id === r.id ? { ...t, status } : t)) });
    try {
      const saved = await API.tasks.update(r.projectId, r.id, { status, ...(notes !== undefined ? { completionNotes: notes } : {}) });
      if (saved.nextTask) toast.success(`It repeats: the next one is due ${fmtDay(saved.nextTask.dueDate)}`);
      load();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not update the task"); load(); }
  };
  const openProjectTask = async (r: MyTask) => {
    try {
      const [ts, plan, subs] = await Promise.all([API.tasks.list(r.projectId), API.tasks.plan(r.projectId), API.subcontractors.list(r.projectId).catch(() => [])]);
      const task = ts.find((t) => t.id === r.id);
      if (!task) { toast.error("That task is gone"); load(); return; }
      setOpenTask({ projectId: r.projectId, task, plan, subs });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not open the task"); }
  };
  const goToProject = (projectId: string, taskId: string) => goTo(taskPath(projectId, taskId));

  const row = (r: Row) => {
    const pr = priorityOf(r.priority);
    return (
      <div key={`${isPrivate(r) ? "p" : "t"}:${r.id}`} onClick={() => (isPrivate(r) ? setOpenPrivate(r.id) : openProjectTask(r))} className="flex items-center gap-3 px-3 py-2 rounded-xl cursor-pointer hover:bg-ink/[0.03] group" style={G.subtle}>
        <button title={r.status === "complete" ? "Mark not complete" : "Complete"} onClick={(e) => { e.stopPropagation(); toggle(r); }} className={clsx("w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 cursor-pointer", r.status === "complete" ? "bg-emerald-500 border-emerald-500" : "border-faint-2 hover:border-ink/50")}>{r.status === "complete" && <CheckCircle2 className="w-3 h-3 text-ink" />}</button>
        <div className="flex-1 min-w-0">
          <p className={clsx("text-body font-bold truncate", r.status === "complete" ? "text-muted line-through" : "text-ink")}>{r.title}</p>
          <p className="text-meta text-muted truncate">
            {isPrivate(r) ? <span className="inline-flex items-center gap-1"><Lock className="w-2.5 h-2.5" /> Private</span> : r.projectName}
            {!isPrivate(r) && view === "created" && r.assignees.length > 0 && ` · for ${r.assignees.join(", ")}`}
          </p>
        </div>
        {(r.priority === "urgent" || r.priority === "high") && <span className="text-meta font-extrabold" style={{ color: themed(pr.color) }}>{pr.label}</span>}
        {r.dueDate && <span className={clsx("text-meta whitespace-nowrap", isOverdue(r) ? "text-rose-400 font-bold" : "text-muted")}>{fmtDay(r.dueDate)}</span>}
      </div>
    );
  };
  const privateTask = openPrivate ? data?.private.find((t) => t.id === openPrivate) : null;

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1440px] mx-auto w-full pb-24 space-y-4">
      {closing && <ClosingNotesDialog onCancel={() => setClosing(null)} onComplete={(notes) => { const r = closing; setClosing(null); toggle(r, notes); }} />}
      <div><h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">My Tasks</h1><p className="text-muted text-body mt-0.5">{data ? `${data.name} · ${open.length} open` : "Your tasks across projects"}</p></div>
      {data && <MyTasksHome part="top" name={data.name} mine={mine} rows={rows} home={home} filter={filter} setFilter={setFilter} onComplete={(r) => toggle(r)} onOpen={(r) => (isPrivate(r) ? setOpenPrivate(r.id) : openProjectTask(r))} />}
      {/* Two columns from lg (Today's plan and the list left, the side sections right, sticking under the
          top bar); below lg one column in the same order: Today's plan, the side sections, the list. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-3 lg:grid-rows-[auto_1fr] lg:gap-x-6 lg:gap-y-4 lg:items-start" style={{ "--mt-top": stickyTop } as React.CSSProperties}>
        {data && <div className="lg:col-span-2 lg:col-start-1 lg:row-start-1 space-y-4"><MyTasksHome part="today" name={data.name} mine={mine} rows={rows} home={home} filter={filter} setFilter={setFilter} onComplete={(r) => toggle(r)} onOpen={(r) => (isPrivate(r) ? setOpenPrivate(r.id) : openProjectTask(r))} /></div>}
        {data && hasSide(home) && <aside className="space-y-4 lg:col-start-3 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-[var(--mt-top)] lg:max-h-[calc(100vh_-_var(--mt-top)_-_16px)] lg:overflow-y-auto"><MyTasksHome part="side" name={data.name} mine={mine} rows={rows} home={home} filter={filter} setFilter={setFilter} onComplete={(r) => toggle(r)} onOpen={(r) => (isPrivate(r) ? setOpenPrivate(r.id) : openProjectTask(r))} /></aside>}
        <div className="min-w-0 space-y-4 lg:col-span-2 lg:col-start-1 lg:row-start-2">
        <div className="flex items-center gap-1" data-tour="mt-views">
          {([["assigned", "Assigned to me"], ["created", "Created by me"], ["important", "Important"]] as const).map(([v, label]) => (
            <button key={v} onClick={() => setView(v)} className={clsx("h-8 px-3 rounded-lg text-meta font-bold cursor-pointer", view === v ? "text-ink" : "text-muted")} style={view === v ? { background: "rgba(var(--ink),0.10)" } : G.btn}>{label}</button>
          ))}
        </div>
        <div className="flex gap-2" data-tour="mt-add">
          <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addPrivate()} placeholder="Add a private to-do, then Enter" className="flex-1 h-9 rounded-lg px-3 text-body text-fg focus:outline-none" style={G.input} />
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} title="Due date (optional)" className="h-9 rounded-lg px-2 text-meta" style={{ ...G.input, colorScheme: "var(--scheme)", color: "var(--color-fg)" }} />
          <button onClick={addPrivate} className="h-9 px-3 rounded-lg text-meta font-bold text-on-solid cursor-pointer flex items-center gap-1" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3.5 h-3.5" /> Add</button>
        </div>
        {!data ? <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div> : (
          <div className="space-y-4" data-tour="mt-groups">
            {filter && (
              <div className="flex items-center gap-2 text-meta">
                <span className="text-fg-2 font-bold">Showing: {filterLabel(filter)}</span>
                <button onClick={() => setFilter(null)} className="text-blue-400 hover:text-blue-300 font-bold cursor-pointer">Clear</button>
              </div>
            )}
            {filteredDone ? (filteredDone.length ? <section className="space-y-1.5">{filteredDone.map(row)}</section> : <p className="text-center py-8 text-muted text-body">Nothing completed this week in this view.</p>) : <>
            {filter && rows.length > 0 && open.length === 0 && <p className="text-center py-8 text-muted text-body">Nothing matches this filter in this view.</p>}
            {rows.length === 0 && <p className="text-center py-8 text-muted text-body">{view === "created" ? "You haven't created any tasks in the last 14 days that are still around." : view === "important" ? "Nothing Urgent or Important. Nice." : "No tasks assigned to you."}</p>}
            {DUE_GROUPS.map((g) => {
              const list = open.filter((r) => dueGroup(r.dueDate) === g).sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || "") || PRIORITY.findIndex((p) => p.id === a.priority) - PRIORITY.findIndex((p) => p.id === b.priority));
              if (!list.length) return null;
              return (
                <section key={g} className="space-y-1.5">
                  <h2 className={clsx("text-label font-extrabold uppercase tracking-wide", g === "Overdue" ? "text-rose-400" : "text-muted")}>{g} · {list.length}</h2>
                  {list.map(row)}
                </section>
              );
            })}
            {!filter && done.length > 0 && (
              <section className="space-y-1.5">
                <button onClick={() => setShowDone(!showDone)} className="text-label font-extrabold uppercase tracking-wide text-muted hover:text-ink cursor-pointer">{showDone ? "▾" : "▸"} Completed in the last 14 days · {done.length}</button>
                {showDone && done.map(row)}
              </section>
            )}
            </>}
          </div>
        )}
        </div>
      </div>

      {privateTask && (
        <div className="fixed inset-0 z-[60] flex justify-end" style={{ background: "rgba(0,0,0,0.45)" }} onClick={() => setOpenPrivate(null)}>
          <div className="h-full w-full max-w-[480px] overflow-y-auto p-4 space-y-3" style={{ ...G.panel, background: "var(--color-canvas)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-muted" /><span className="text-meta text-muted flex-1">Private: only you see this</span>
              <button title="Delete" onClick={() => removePrivate(privateTask.id)} className="w-7 h-7 rounded-lg hover:bg-rose-500/10 flex items-center justify-center cursor-pointer"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
              <button title="Close" onClick={() => setOpenPrivate(null)} className="w-7 h-7 rounded-lg hover:bg-ink/[0.06] flex items-center justify-center cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
            </div>
            <input key={`t${privateTask.id}`} defaultValue={privateTask.title} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== privateTask.title && setPrivate(privateTask.id, { title: e.target.value.trim() })} className="w-full h-9 rounded-lg px-2.5 text-ink font-extrabold text-[16px] focus:outline-none" style={G.input} />
            <div className="grid grid-cols-3 gap-2">
              <label className="text-meta text-muted font-bold">Progress
                <select value={progressOf(privateTask.status)} onChange={(e) => setPrivate(privateTask.id, { status: e.target.value as TaskStatus })} className={clsx(selectCls, "w-full mt-1")} style={selectStyle}>{PROGRESS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
              </label>
              <label className="text-meta text-muted font-bold">Priority
                <select value={privateTask.priority} onChange={(e) => setPrivate(privateTask.id, { priority: e.target.value as TaskPriority })} className={clsx(selectCls, "w-full mt-1")} style={selectStyle}>{PRIORITY.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
              </label>
              <label className="text-meta text-muted font-bold">Due date
                <input type="date" value={privateTask.dueDate || ""} onChange={(e) => setPrivate(privateTask.id, { dueDate: e.target.value || null })} className={clsx(selectCls, "w-full mt-1")} style={{ ...selectStyle, colorScheme: "var(--scheme)" }} />
              </label>
            </div>
            <label className="block text-meta text-muted font-bold">Notes
              <textarea key={`n${privateTask.id}`} defaultValue={privateTask.description} onBlur={(e) => e.target.value !== privateTask.description && setPrivate(privateTask.id, { description: e.target.value })} rows={6} className="w-full mt-1 rounded-lg px-2.5 py-2 text-body text-fg focus:outline-none font-normal" style={G.input} />
            </label>
          </div>
        </div>
      )}

      {openTask && (
        <>
          <TaskDetailsPanel projectId={openTask.projectId} task={openTask.task} plan={openTask.plan} subcontractors={openTask.subs}
            onChange={(t) => setOpenTask((o) => o && { ...o, task: { ...o.task, ...t } })}
            onStatus={async (t, s) => {
              const mt = data?.tasks.find((x) => x.id === t.id);
              if (s === "complete" && t.cams && mt) { setOpenTask(null); setClosing(mt); return; }
              try { const saved = await API.tasks.update(openTask.projectId, t.id, { status: s }); setOpenTask((o) => o && { ...o, task: saved }); if (saved.nextTask) toast.success(`It repeats: the next one is due ${fmtDay(saved.nextTask.dueDate)}`); load(); }
              catch (e) { toast.error(e instanceof Error ? e.message : "Could not update the task"); }
            }}
            onCreated={() => load()} onMoved={() => { setOpenTask(null); load(); }}
            onDelete={(t) => {
              const pid = openTask.projectId; setOpenTask(null);
              setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== t.id) });
              let undone = false;
              toast("Task deleted", { duration: 6000, action: { label: "Undo", onClick: () => { undone = true; load(); } } });
              setTimeout(() => { if (!undone) API.tasks.delete(pid, t.id).then(load).catch(() => { toast.error("Could not delete"); load(); }); }, 6000);
            }}
            onPlanChange={(plan) => setOpenTask((o) => o && { ...o, plan })} onClose={() => { setOpenTask(null); load(); }} />
          <button onClick={() => goToProject(openTask.projectId, openTask.task.id)} className="fixed bottom-4 right-4 z-[61] h-8 px-3 rounded-lg text-meta font-bold text-on-solid cursor-pointer flex items-center gap-1" style={{ background: "var(--color-solid-blue)" }}><ExternalLink className="w-3 h-3" /> Open in the project</button>
        </>
      )}
    </div>
  );
}
