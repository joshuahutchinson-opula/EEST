import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, BarChart3, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Columns3, Filter, LayoutGrid, LifeBuoy, ListChecks, MessageSquare, Paperclip, Pencil, Plus, Repeat, Tag, Trash2, Users, Wrench } from "lucide-react";
import { clsx } from "clsx";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { API } from "../../api";
import { G, TEAM_ALPHABETICAL } from "../../lib/constants";
import { fmtDay, localDay } from "../../lib/utils";
import { projectPath, queryParam, setUrl } from "../../lib/router";
import { ItemGone } from "../NoAccess";
import { Skeleton } from "../Skeleton";
import { BentoGrid, CHART, LegendDot, Widget, axisProps, tooltipProps } from "../charts";
import type { Subcontractor, Task, TaskBulkAction, TaskPlan, TaskPriority, TaskStatus } from "../../types";
import { TaskDetailsPanel } from "./TaskDetails";
import { Avatars, ClosingNotesDialog } from "./taskPlanUi";
import { DUE_GROUPS, PRIORITY, PROGRESS, addDays, dueForGroup, dueGroup, isOverdue, priorityOf, progressLabel, progressOf, selectCls, selectStyle, todayYmd, ymd, type DueGroup } from "./taskPlanUtils";

// A project's tasks as a plan, like Microsoft Planner (EEST-019): buckets, Board / Grid / Schedule /
// Charts views, filters on every view, bulk actions and a details panel. Replaces the plain list on
// the project's Work → Tasks tab (Sales deals keep their simple task list).

type View = "board" | "grid" | "schedule" | "charts";
type GroupBy = "bucket" | "progress" | "due" | "assignee" | "priority" | "label";
interface Filters { q: string; due: "" | "overdue" | "today" | "week" | "none"; priority: "" | TaskPriority; label: string; assignee: string; bucket: string }
interface Group { key: string; label: string; color?: string; tasks: Task[] }
const NONE = "__none";
const NO_FILTERS: Filters = { q: "", due: "", priority: "", label: "", assignee: "", bucket: "" };
const GROUP_LABEL: Record<GroupBy, string> = { bucket: "Bucket", progress: "Progress", due: "Due date", assignee: "Assigned to", priority: "Priority", label: "Labels" };
const namesOf = (t: Task) => t.assignees ?? (t.assignee ? [t.assignee] : []);
const order = (a: Task, b: Task) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || b.createdAt.localeCompare(a.createdAt);

export function TaskPlanner({ projectId }: { projectId: string }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [plan, setPlan] = useState<TaskPlan>({ buckets: [], labels: [], labelColors: [] });
  const [subcontractors, setSubcontractors] = useState<Subcontractor[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setViewState] = useState<View>(() => (localStorage.getItem("task_view") as View) || "board");
  const [groupBy, setGroupByState] = useState<GroupBy>(() => (localStorage.getItem("task_group") as GroupBy) || "bucket");
  const setView = (v: View) => { setViewState(v); localStorage.setItem("task_view", v); };
  const setGroupBy = (g: GroupBy) => { setGroupByState(g); localStorage.setItem("task_group", g); };
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ task: Task } | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const [ts, p] = await Promise.all([API.tasks.list(projectId), API.tasks.plan(projectId)]);
      setTasks(ts); setPlan(p);
    } catch { toast.error("Could not load the tasks"); }
    finally { setLoading(false); }
  }, [projectId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { API.subcontractors.list(projectId).then(setSubcontractors).catch(() => setSubcontractors([])); }, [projectId]);

  // A task link (?task=<id>) opens that task once the list loads (EEST-004).
  const [linkedTask, setLinkedTask] = useState(() => queryParam("task"));
  const [goneTask, setGoneTask] = useState(false);
  useEffect(() => {
    if (!linkedTask || loading) return;
    if (tasks.some((x) => x.id === linkedTask)) setOpenId(linkedTask); else setGoneTask(true);
    setLinkedTask(null);
  }, [linkedTask, loading, tasks]);

  const replace = (t: Task) => setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, ...t } : x)));
  const added = (t: Task) => setTasks((ts) => (ts.some((x) => x.id === t.id) ? ts : [t, ...ts]));

  const patch = async (task: Task, data: Partial<Task>) => {
    replace({ ...task, ...data });
    try { const saved = await API.tasks.update(projectId, task.id, data); replace(saved); if (saved.nextTask) repeated(saved.nextTask); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not save"); load(); }
  };
  const repeated = (next: Task) => { added(next); toast.success(`It repeats: the next one is due ${fmtDay(next.dueDate)}`); };
  // Completing a CAMS service request task asks for closing notes first.
  const changeStatus = async (task: Task, status: TaskStatus, completionNotes?: string) => {
    if (status === "complete" && task.status !== "complete" && task.cams && completionNotes === undefined) { setClosing({ task }); return; }
    replace({ ...task, status });
    try {
      const saved = await API.tasks.update(projectId, task.id, { status, ...(completionNotes !== undefined ? { completionNotes } : {}) });
      replace(saved);
      if (saved.nextTask) repeated(saved.nextTask);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not update the task"); load(); }
  };

  // Delete with undo: the tasks disappear at once and are deleted after a few seconds unless undone.
  const pending = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>());
  const deleteTasks = (ids: string[]) => {
    const key = ids.join(",");
    setHidden((h) => new Set([...h, ...ids])); setSelected(new Set()); setOpenId(null);
    const run = () => {
      pending.current.delete(key);
      (ids.length === 1 ? API.tasks.delete(projectId, ids[0]) : API.tasks.bulk(projectId, ids, "delete"))
        .then(() => setTasks((ts) => ts.filter((t) => !ids.includes(t.id))))
        .catch(() => { toast.error("Could not delete"); setHidden((h) => new Set([...h].filter((x) => !ids.includes(x)))); });
    };
    const timer = setTimeout(run, 6000);
    pending.current.set(key, { timer, run });
    toast(ids.length === 1 ? "Task deleted" : `${ids.length} tasks deleted`, {
      duration: 6000,
      action: { label: "Undo", onClick: () => { clearTimeout(timer); pending.current.delete(key); setHidden((h) => new Set([...h].filter((x) => !ids.includes(x)))); } },
    });
  };
  useEffect(() => {
    const p = pending.current;
    return () => { for (const { timer, run } of [...p.values()]) { clearTimeout(timer); run(); } };
  }, []);

  // Filters (every view).
  const visible = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const today = todayYmd();
    return tasks.filter((t) => {
      if (hidden.has(t.id)) return false;
      if (q && !`${t.title} ${t.description || ""}`.toLowerCase().includes(q)) return false;
      if (filters.priority && t.priority !== filters.priority) return false;
      if (filters.label && !(t.labelIds ?? []).includes(filters.label)) return false;
      if (filters.assignee === NONE ? namesOf(t).length > 0 : filters.assignee && !namesOf(t).includes(filters.assignee)) return false;
      if (filters.bucket && (t.bucketId ?? plan.buckets[0]?.id) !== filters.bucket) return false;
      const due = t.dueDate?.slice(0, 10);
      if (filters.due === "overdue" && !isOverdue(t)) return false;
      if (filters.due === "today" && due !== today) return false;
      if (filters.due === "week" && !(due && ["Today", "Tomorrow", "This week"].includes(dueGroup(due)))) return false;
      if (filters.due === "none" && due) return false;
      return true;
    });
  }, [tasks, hidden, filters, plan.buckets]);
  const filterCount = Object.values(filters).filter(Boolean).length;

  // Board groups.
  const groups: Group[] = useMemo(() => {
    const first = plan.buckets[0]?.id;
    const sorted = [...visible].sort(order);
    switch (groupBy) {
      case "bucket": return plan.buckets.map((b) => ({ key: b.id, label: b.name, tasks: sorted.filter((t) => (t.bucketId ?? first) === b.id) }));
      case "progress": return PROGRESS.map((p) => ({ key: p.id, label: p.label, color: p.color, tasks: sorted.filter((t) => progressOf(t.status) === p.id) }));
      case "priority": return PRIORITY.map((p) => ({ key: p.id, label: p.label, color: p.color, tasks: sorted.filter((t) => t.priority === p.id) }));
      case "due": return DUE_GROUPS.map((g): Group => ({ key: g, label: g, color: g === "Overdue" ? "#f87171" : undefined, tasks: sorted.filter((t) => t.status !== "complete" && dueGroup(t.dueDate) === g) }))
        .concat([{ key: "Completed", label: "Completed", color: "#10b981", tasks: sorted.filter((t) => t.status === "complete") }]);
      case "assignee": {
        const names = TEAM_ALPHABETICAL.map((m) => m.name).filter((n) => sorted.some((t) => namesOf(t).includes(n)));
        return [{ key: NONE, label: "Unassigned", tasks: sorted.filter((t) => !namesOf(t).length) }, ...names.map((n) => ({ key: n, label: n, tasks: sorted.filter((t) => namesOf(t).includes(n)) }))];
      }
      case "label": return [{ key: NONE, label: "No label", tasks: sorted.filter((t) => !(t.labelIds ?? []).length) },
        ...plan.labels.map((l) => ({ key: l.id, label: l.name, color: l.color, tasks: sorted.filter((t) => (t.labelIds ?? []).includes(l.id)) }))];
    }
  }, [visible, groupBy, plan]);

  // What a task gets when it lands in a group (by drag and drop or quick add).
  const fieldsFor = (g: string, task?: Task, from?: string): Partial<Task> | null => {
    switch (groupBy) {
      case "bucket": return { bucketId: g };
      case "progress": return { status: g as TaskStatus };
      case "priority": return { priority: g as TaskPriority };
      case "due": {
        if (g === "Completed") return { status: "complete" };
        const d = dueForGroup(g as DueGroup);
        return d === undefined ? null : { dueDate: d as string, ...(task?.status === "complete" ? { status: "todo" as TaskStatus } : {}) };
      }
      case "assignee": {
        const cur = task ? namesOf(task).filter((n) => n !== from) : [];
        return { assignees: g === NONE ? (task ? cur : []) : [...new Set([...cur, g])] };
      }
      case "label": {
        const cur = task ? (task.labelIds ?? []).filter((l) => l !== from) : [];
        return { labelIds: g === NONE ? cur : [...new Set([...cur, g])] };
      }
    }
  };

  // Drag and drop: onto a card puts it before that card; onto a column's free space, at the end.
  const [drag, setDrag] = useState<{ id: string; from: string } | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const drop = (groupKey: string, beforeId: string | null) => {
    const d = drag; setDrag(null); setOverGroup(null);
    if (!d) return;
    const task = tasks.find((t) => t.id === d.id); if (!task) return;
    const list = (groups.find((g) => g.key === groupKey)?.tasks ?? []).filter((t) => t.id !== d.id);
    const at = beforeId ? Math.max(0, list.findIndex((t) => t.id === beforeId)) : list.length;
    const prev = list[at - 1]?.sortOrder ?? null; const next = list[at]?.sortOrder ?? null;
    const sortOrder = prev === null && next === null ? 0 : prev === null ? next! - 1 : next === null ? prev + 1 : (prev + next) / 2;
    const change = groupKey !== d.from ? fieldsFor(groupKey, task, d.from) : {};
    if (change === null) { toast.error("Pick a date instead: tasks can't be made overdue"); return; }
    const { status, ...rest } = change;
    if (status && status !== task.status) { patch(task, { ...rest, sortOrder }).then(() => changeStatus({ ...task, ...rest, sortOrder }, status)); }
    else patch(task, { ...rest, sortOrder });
  };

  // Quick add at the top of a column (T opens it on the first column).
  const [quickAdd, setQuickAdd] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState("");
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.key === "t" || e.key === "T") && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLSelectElement) && !openId) {
        e.preventDefault(); setView("board"); setQuickAdd(groups[0]?.key ?? null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });
  const createIn = async (groupKey: string) => {
    const title = quickTitle.trim(); if (!title) return;
    const fields = fieldsFor(groupKey) ?? {};
    const top = groups.find((g) => g.key === groupKey)?.tasks[0]?.sortOrder;
    try {
      const t = await API.tasks.create(projectId, { title, status: "todo", priority: "medium", ...fields, ...(groupBy !== "bucket" && top != null ? { sortOrder: top - 1 } : {}) });
      added(t); setQuickTitle("");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the task"); }
  };

  // Buckets.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newBucket, setNewBucket] = useState("");
  const [deletingBucket, setDeletingBucket] = useState<{ id: string; moveTo: string } | null>(null);
  const addBucket = async () => {
    if (!newBucket.trim()) return;
    try { const b = await API.tasks.addBucket(projectId, newBucket.trim()); setPlan((p) => ({ ...p, buckets: [...p.buckets, b] })); setNewBucket(""); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the bucket"); }
  };
  const renameBucket = async (id: string, name: string) => {
    setRenaming(null);
    if (!name.trim() || plan.buckets.find((b) => b.id === id)?.name === name.trim()) return;
    setPlan((p) => ({ ...p, buckets: p.buckets.map((b) => (b.id === id ? { ...b, name: name.trim() } : b)) }));
    try { await API.tasks.renameBucket(projectId, id, name.trim()); } catch (e) { toast.error(e instanceof Error ? e.message : "Could not rename"); load(); }
  };
  const moveBucket = async (id: string, dir: -1 | 1) => {
    const list = [...plan.buckets]; const i = list.findIndex((b) => b.id === id); const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setPlan((p) => ({ ...p, buckets: list }));
    try { await API.tasks.orderBuckets(projectId, list.map((b) => b.id)); } catch { toast.error("Could not reorder"); load(); }
  };
  const deleteBucket = async () => {
    if (!deletingBucket) return;
    const { id, moveTo } = deletingBucket; setDeletingBucket(null);
    try { await API.tasks.deleteBucket(projectId, id, moveTo); load(); toast.success("Bucket deleted; its tasks moved"); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not delete the bucket"); }
  };

  // Labels.
  const [showLabels, setShowLabels] = useState(false);
  const [labelName, setLabelName] = useState("");
  const addLabel = async () => {
    if (!labelName.trim()) return;
    try { const l = await API.tasks.addLabel(projectId, labelName.trim(), plan.labelColors[plan.labels.length % plan.labelColors.length]); setPlan((p) => ({ ...p, labels: [...p.labels, l] })); setLabelName(""); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the label"); }
  };
  const updateLabel = async (id: string, data: { name?: string; color?: string }) => {
    setPlan((p) => ({ ...p, labels: p.labels.map((l) => (l.id === id ? { ...l, ...data } : l)) }));
    try { await API.tasks.updateLabel(projectId, id, data); } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save the label"); load(); }
  };
  const deleteLabel = async (id: string) => {
    setPlan((p) => ({ ...p, labels: p.labels.filter((l) => l.id !== id) }));
    setTasks((ts) => ts.map((t) => ({ ...t, labelIds: (t.labelIds ?? []).filter((x) => x !== id) })));
    try { await API.tasks.deleteLabel(projectId, id); } catch { toast.error("Could not delete the label"); load(); }
  };

  // Bulk actions.
  const bulk = async (action: TaskBulkAction, value?: unknown) => {
    const ids = [...selected];
    if (!ids.length) return;
    if (action === "delete") { deleteTasks(ids); return; }
    try { await API.tasks.bulk(projectId, ids, action, value); toast.success(`${ids.length} ${ids.length === 1 ? "task" : "tasks"} updated`); setSelected(new Set()); load(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not update the tasks"); }
  };
  const toggleSelect = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const open = openId ? tasks.find((t) => t.id === openId) : null;
  const card = (t: Task, groupKey: string) => (
    <TaskCard key={`${groupKey}:${t.id}`} task={t} plan={plan} subcontractors={subcontractors} selected={selected.has(t.id)} selecting={selected.size > 0}
      onSelect={() => toggleSelect(t.id)} onOpen={() => setOpenId(t.id)} onStatus={(s) => changeStatus(t, s)}
      onTick={async (itemId, done) => { try { await API.tasks.updateChecklistItem(projectId, t.id, itemId, { done }); const ts = await API.tasks.list(projectId); setTasks(ts); } catch { toast.error("Could not save"); } }}
      draggable onDragStart={() => setDrag({ id: t.id, from: groupKey })} onDragEnd={() => { setDrag(null); setOverGroup(null); }}
      onDropBefore={() => drop(groupKey, t.id)} dragging={drag?.id === t.id} />
  );

  if (loading) return <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>;

  return (
    <div className="space-y-3" data-tour="task-planner">
      {goneTask && <ItemGone what="task" actionLabel="Open the project" onAction={() => { setGoneTask(false); setUrl(projectPath(projectId, "tasks"), "replace"); }} />}
      {closing && <ClosingNotesDialog srCode={closing.task.cams?.srCode} onCancel={() => setClosing(null)} onComplete={(notes) => { const t = closing.task; setClosing(null); changeStatus(t, "complete", notes); }} />}
      {deletingBucket && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }} onClick={() => setDeletingBucket(null)}>
          <div className="w-full max-w-sm rounded-2xl p-4 space-y-3" style={{ ...G.card, background: "#161b22" }} onClick={(e) => e.stopPropagation()}>
            <p className="text-white font-bold text-[15px]">Delete "{plan.buckets.find((b) => b.id === deletingBucket.id)?.name}"</p>
            <p className="text-[#8b949e] text-meta">Its tasks move to:</p>
            <select value={deletingBucket.moveTo} onChange={(e) => setDeletingBucket({ ...deletingBucket, moveTo: e.target.value })} className={clsx(selectCls, "w-full")} style={selectStyle}>
              {plan.buckets.filter((b) => b.id !== deletingBucket.id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <div className="flex justify-end gap-2">
              <button onClick={() => setDeletingBucket(null)} className="h-8 px-3 rounded-lg text-meta font-bold cursor-pointer text-[#e6edf3]" style={G.btn}>Cancel</button>
              <button onClick={deleteBucket} className="h-8 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer" style={{ background: "#e11d48" }}>Delete bucket</button>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          {([["board", "Board", Columns3], ["grid", "Grid", LayoutGrid], ["schedule", "Schedule", CalendarDays], ["charts", "Charts", BarChart3]] as const).map(([v, label, Icon]) => (
            <button key={v} onClick={() => setView(v)} className={clsx("h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer flex items-center gap-1", view === v ? "text-white" : "text-[#8b949e]")} style={view === v ? { background: "rgba(255,255,255,0.10)" } : G.btn}><Icon className="w-3 h-3" /> {label}</button>
          ))}
        </div>
        {view === "board" && (
          <label className="flex items-center gap-1.5 text-meta text-[#8b949e]">Group by
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} className={selectCls} style={selectStyle}>
              {(Object.keys(GROUP_LABEL) as GroupBy[]).map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}
            </select>
          </label>
        )}
        <span className="flex-1" />
        <input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder="Filter by keyword" className="h-7 w-40 rounded-lg px-2.5 text-meta text-[#e6edf3] focus:outline-none" style={G.input} />
        <button onClick={() => setShowFilters(!showFilters)} className={clsx("h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer flex items-center gap-1", filterCount ? "text-white" : "text-[#e6edf3]")} style={filterCount ? { background: "rgba(59,130,246,0.25)" } : G.btn}><Filter className="w-3 h-3" /> Filter{filterCount ? ` (${filterCount})` : ""}</button>
        <button onClick={() => setShowLabels(!showLabels)} className="h-7 px-2.5 rounded-lg text-meta font-bold text-[#e6edf3] cursor-pointer flex items-center gap-1" style={G.btn}><Tag className="w-3 h-3" /> Labels</button>
        <button onClick={() => { setView("board"); setQuickAdd(groups[0]?.key ?? null); }} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-bold text-white cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add task <span className="text-meta text-blue-200 ml-1">(T)</span></button>
      </div>

      {showFilters && (
        <div className="flex items-center gap-2 flex-wrap rounded-xl p-2" style={G.subtle}>
          <select value={filters.due} onChange={(e) => setFilters({ ...filters, due: e.target.value as Filters["due"] })} className={selectCls} style={selectStyle}>
            <option value="">Any due date</option><option value="overdue">Overdue</option><option value="today">Due today</option><option value="week">Due this week</option><option value="none">No date</option>
          </select>
          <select value={filters.priority} onChange={(e) => setFilters({ ...filters, priority: e.target.value as Filters["priority"] })} className={selectCls} style={selectStyle}>
            <option value="">Any priority</option>{PRIORITY.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <select value={filters.label} onChange={(e) => setFilters({ ...filters, label: e.target.value })} className={selectCls} style={selectStyle}>
            <option value="">Any label</option>{plan.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <select value={filters.assignee} onChange={(e) => setFilters({ ...filters, assignee: e.target.value })} className={selectCls} style={selectStyle}>
            <option value="">Anyone</option><option value={NONE}>Unassigned</option>{TEAM_ALPHABETICAL.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
          <select value={filters.bucket} onChange={(e) => setFilters({ ...filters, bucket: e.target.value })} className={selectCls} style={selectStyle}>
            <option value="">Any bucket</option>{plan.buckets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          {filterCount > 0 && <button onClick={() => setFilters(NO_FILTERS)} className="text-meta text-[#58a6ff] hover:underline cursor-pointer">Clear filters</button>}
          <span className="text-meta text-[#8b949e]">{visible.length} of {tasks.length - hidden.size} tasks</span>
        </div>
      )}

      {showLabels && (
        <div className="rounded-xl p-3 space-y-2" style={G.subtle}>
          <p className="text-meta text-[#8b949e]">Labels for this project (up to 25). Click a colour to change it.</p>
          {plan.labels.map((l) => (
            <div key={l.id} className="flex items-center gap-2 flex-wrap">
              <input defaultValue={l.name} onBlur={(e) => e.target.value.trim() && e.target.value !== l.name && updateLabel(l.id, { name: e.target.value.trim() })} className="h-7 w-40 rounded-lg px-2 text-meta font-bold focus:outline-none" style={{ ...G.input, color: l.color }} />
              <div className="flex gap-0.5 flex-wrap">{plan.labelColors.map((c) => <button key={c} title={c} onClick={() => updateLabel(l.id, { color: c })} className={clsx("w-4 h-4 rounded cursor-pointer", l.color === c && "ring-2 ring-white")} style={{ background: c }} />)}</div>
              <button title="Delete label" onClick={() => deleteLabel(l.id)} className="cursor-pointer"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
            </div>
          ))}
          {plan.labels.length < 25 && <input value={labelName} onChange={(e) => setLabelName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addLabel()} placeholder="+ New label (Enter)" className="h-7 w-48 rounded-lg px-2 text-meta text-[#e6edf3] focus:outline-none" style={G.input} />}
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex items-center gap-2 flex-wrap rounded-xl px-3 py-2 sticky top-16 z-20" style={{ ...G.panel }}>
          <span className="text-white text-meta font-bold">{selected.size} selected</span>
          <select value="" onChange={(e) => e.target.value && bulk("bucket", e.target.value)} className={selectCls} style={selectStyle}><option value="">Move to bucket</option>{plan.buckets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <select value="" onChange={(e) => e.target.value && bulk("assign", e.target.value === NONE ? [] : [e.target.value])} className={selectCls} style={selectStyle}><option value="">Assign to</option><option value={NONE}>Nobody</option>{TEAM_ALPHABETICAL.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}</select>
          <label className="flex items-center gap-1 text-meta text-[#8b949e]">Due<input type="date" onChange={(e) => bulk("due", e.target.value || null)} className={selectCls} style={{ ...selectStyle, colorScheme: "dark" }} /></label>
          <select value="" onChange={(e) => e.target.value && bulk("priority", e.target.value)} className={selectCls} style={selectStyle}><option value="">Set priority</option>{PRIORITY.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          {plan.labels.length > 0 && <select value="" onChange={(e) => e.target.value && bulk("label", e.target.value)} className={selectCls} style={selectStyle}><option value="">Add label</option>{plan.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>}
          <button onClick={() => bulk("complete")} className="h-7 px-2.5 rounded-lg text-meta font-bold text-white cursor-pointer" style={{ background: "#10b981" }}>Complete</button>
          <button onClick={() => bulk("delete")} className="h-7 px-2.5 rounded-lg text-meta font-bold text-white cursor-pointer" style={{ background: "#e11d48" }}>Delete</button>
          <button onClick={() => setSelected(new Set())} className="text-meta text-[#58a6ff] hover:underline cursor-pointer">Clear</button>
        </div>
      )}

      {view === "board" && (
        <div className="flex gap-3 overflow-x-auto pb-2 items-start">
          {groups.map((g, gi) => {
            const open = g.tasks.filter((t) => t.status !== "complete" || groupBy === "progress" || g.key === "Completed");
            const done = g.tasks.filter((t) => !open.includes(t));
            const bucket = groupBy === "bucket";
            return (
              <div key={g.key} onDragOver={(e) => { e.preventDefault(); setOverGroup(g.key); }} onDrop={() => drop(g.key, null)}
                className={clsx("w-[280px] flex-shrink-0 rounded-xl p-2 space-y-1.5", overGroup === g.key && drag && "ring-1 ring-blue-400/60")} style={G.subtle}>
                <div className="flex items-center gap-1.5 px-1 h-7">
                  {g.color && <span className="w-2 h-2 rounded-full" style={{ background: g.color }} />}
                  {bucket && renaming === g.key
                    ? <input autoFocus defaultValue={g.label} onBlur={(e) => renameBucket(g.key, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(null); }} className="flex-1 h-6 rounded px-1.5 text-body font-bold text-white focus:outline-none" style={G.input} />
                    : <span onDoubleClick={() => bucket && setRenaming(g.key)} className="flex-1 truncate text-white text-body font-extrabold">{g.label}</span>}
                  <span className="text-meta text-[#8b949e]">{g.tasks.length}</span>
                  {bucket && (
                    <>
                      <button title="Rename" onClick={() => setRenaming(g.key)} className="cursor-pointer"><Pencil className="w-3 h-3 text-[#8b949e] hover:text-white" /></button>
                      {gi > 0 && <button title="Move left" onClick={() => moveBucket(g.key, -1)} className="cursor-pointer"><ChevronLeft className="w-3.5 h-3.5 text-[#8b949e] hover:text-white" /></button>}
                      {gi < groups.length - 1 && <button title="Move right" onClick={() => moveBucket(g.key, 1)} className="cursor-pointer"><ChevronRight className="w-3.5 h-3.5 text-[#8b949e] hover:text-white" /></button>}
                      {groups.length > 1 && <button title="Delete bucket" onClick={() => setDeletingBucket({ id: g.key, moveTo: groups.find((x) => x.key !== g.key)!.key })} className="cursor-pointer"><Trash2 className="w-3 h-3 text-[#8b949e] hover:text-rose-400" /></button>}
                    </>
                  )}
                </div>
                {!(groupBy === "due" && (g.key === "Overdue" || g.key === "Completed")) && (quickAdd === g.key ? (
                  <input autoFocus value={quickTitle} onChange={(e) => setQuickTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") createIn(g.key); if (e.key === "Escape") { setQuickAdd(null); setQuickTitle(""); } }} onBlur={() => { if (!quickTitle.trim()) setQuickAdd(null); }}
                    placeholder="Type a title, then Enter" className="w-full h-8 rounded-lg px-2.5 text-body text-[#e6edf3] focus:outline-none" style={G.input} />
                ) : (
                  <button onClick={() => { setQuickAdd(g.key); setQuickTitle(""); }} className="w-full h-7 rounded-lg text-meta font-bold text-[#8b949e] hover:text-white cursor-pointer flex items-center justify-center gap-1" style={G.btn}><Plus className="w-3 h-3" /> Add task</button>
                ))}
                {open.map((t) => card(t, g.key))}
                {done.length > 0 && <CompletedSection count={done.length}>{done.map((t) => card(t, g.key))}</CompletedSection>}
              </div>
            );
          })}
          {groupBy === "bucket" && (
            <div className="w-[240px] flex-shrink-0 rounded-xl p-2" style={G.subtle}>
              <input value={newBucket} onChange={(e) => setNewBucket(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addBucket()} placeholder="+ Add new bucket" className="w-full h-8 rounded-lg px-2.5 text-body text-[#e6edf3] focus:outline-none" style={G.input} />
            </div>
          )}
        </div>
      )}

      {view === "grid" && <GridView tasks={visible} plan={plan} selected={selected} setSelected={setSelected} onOpen={setOpenId} onStatus={changeStatus} />}
      {view === "schedule" && <ScheduleView tasks={visible} onOpen={setOpenId} onMove={(t, due) => {
        const old = localDay(t.dueDate); const nd = localDay(due);
        const shift = old && nd && t.startDate ? Math.round((nd.getTime() - old.getTime()) / 86_400_000) : 0;
        patch(t, { dueDate: due, ...(shift && t.startDate ? { startDate: ymd(addDays(localDay(t.startDate)!, shift)) } : {}) });
      }} />}
      {view === "charts" && <ChartsView tasks={visible} plan={plan} />}
      {visible.length === 0 && view !== "board" && <p className="text-center py-6 text-[#8b949e] text-body">{tasks.length ? "No tasks match the filters" : "No tasks yet"}</p>}

      {open && (
        <TaskDetailsPanel projectId={projectId} task={open} plan={plan} subcontractors={subcontractors}
          onChange={replace} onStatus={(t, s) => changeStatus(t, s)} onCreated={added} onMoved={(id) => { setTasks((ts) => ts.filter((t) => t.id !== id)); setOpenId(null); }}
          onDelete={(t) => deleteTasks([t.id])} onPlanChange={setPlan} onClose={() => { setOpenId(null); if (queryParam("task")) setUrl(projectPath(projectId, "tasks"), "replace"); }} />
      )}
    </div>
  );
}

function CompletedSection({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen(!open)} className="text-meta text-[#8b949e] hover:text-white font-bold cursor-pointer px-1">{open ? "▾" : "▸"} Completed ({count})</button>
      {open && <div className="space-y-1.5 mt-1.5">{children}</div>}
    </div>
  );
}

function TaskCard({ task, plan, subcontractors, selected, selecting, onSelect, onOpen, onStatus, onTick, draggable, onDragStart, onDragEnd, onDropBefore, dragging }: {
  task: Task; plan: TaskPlan; subcontractors: Subcontractor[]; selected: boolean; selecting: boolean; onSelect: () => void; onOpen: () => void; onStatus: (s: TaskStatus) => void;
  onTick: (itemId: string, done: boolean) => void; draggable?: boolean; onDragStart?: () => void; onDragEnd?: () => void; onDropBefore?: () => void; dragging?: boolean;
}) {
  const names = namesOf(task);
  const labels = plan.labels.filter((l) => (task.labelIds ?? []).includes(l.id));
  const sub = subcontractors.find((s) => s.id === task.subcontractorId);
  const pr = priorityOf(task.priority);
  const overdue = isOverdue(task);
  const preview = task.preview;
  const isImage = preview && preview.kind === "file" && (preview.fileType ?? "").startsWith("image/");
  return (
    <div id={`task-${task.id}`} draggable={draggable} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; onDragStart?.(); }} onDragEnd={onDragEnd}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.stopPropagation(); onDropBefore?.(); }}
      onClick={onOpen} className={clsx("rounded-lg p-2 space-y-1.5 cursor-pointer group hover:bg-white/[0.04]", dragging && "opacity-40", selected && "ring-1 ring-blue-400")} style={G.card}>
      {labels.length > 0 && <div className="flex flex-wrap gap-1">{labels.map((l) => <span key={l.id} className="h-4 px-1.5 rounded text-[10px] font-bold text-white leading-4" style={{ background: l.color }}>{l.name}</span>)}</div>}
      {preview && (isImage ? <img src={preview.url} alt="" className="w-full max-h-32 object-cover rounded" /> : <p className="text-meta text-[#58a6ff] truncate flex items-center gap-1"><Paperclip className="w-3 h-3" />{preview.name}</p>)}
      <div className="flex items-start gap-2">
        <input type="checkbox" checked={selected} onClick={(e) => e.stopPropagation()} onChange={onSelect} title="Select" className={clsx("mt-1 cursor-pointer", !selecting && !selected && "opacity-0 group-hover:opacity-100")} />
        <button title={task.status === "complete" ? "Mark not complete" : "Complete"} onClick={(e) => { e.stopPropagation(); onStatus(task.status === "complete" ? "todo" : "complete"); }} className={clsx("mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 cursor-pointer", task.status === "complete" ? "bg-emerald-500 border-emerald-500" : "border-[#484f58] hover:border-white/50")}>{task.status === "complete" && <CheckCircle2 className="w-2.5 h-2.5 text-white" />}</button>
        <p className={clsx("flex-1 text-body font-bold break-words", task.status === "complete" ? "text-[#8b949e] line-through" : "text-white")}>{task.title}</p>
      </div>
      {task.showChecklist && task.checklist?.items && task.checklist.items.length > 0 && (
        <div className="space-y-0.5 pl-6" onClick={(e) => e.stopPropagation()}>
          {task.checklist.items.map((c) => <label key={c.id} className="flex items-center gap-1.5 text-meta cursor-pointer"><input type="checkbox" checked={c.done} onChange={(e) => onTick(c.id, e.target.checked)} /><span className={c.done ? "text-[#8b949e] line-through" : "text-[#e6edf3]"}>{c.text}</span></label>)}
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap text-meta pl-6">
        {(task.priority === "urgent" || task.priority === "high") && <span className="font-extrabold" style={{ color: pr.color }}>{pr.label}</span>}
        {task.dueDate && <span className={overdue ? "text-rose-400 font-bold" : "text-[#8b949e]"}>{task.startDate ? `${fmtDay(task.startDate)} – ` : ""}{fmtDay(task.dueDate)}</span>}
        {task.repeat && <Repeat className="w-3 h-3 text-[#8b949e]" />}
        {task.checklist && task.checklist.total > 0 && <span className={clsx("flex items-center gap-0.5", task.checklist.done === task.checklist.total ? "text-emerald-400" : "text-[#8b949e]")}><ListChecks className="w-3 h-3" />{task.checklist.done}/{task.checklist.total}</span>}
        {!!task.attachmentCount && <span className="flex items-center gap-0.5 text-[#8b949e]"><Paperclip className="w-3 h-3" />{task.attachmentCount}</span>}
        {!!task.commentCount && <span className="flex items-center gap-0.5 text-[#8b949e]"><MessageSquare className="w-3 h-3" />{task.commentCount}</span>}
        {task.cams && <span className="flex items-center gap-0.5 font-bold" style={{ color: "#22d3ee" }}><LifeBuoy className="w-3 h-3" />CAMS {task.cams.srCode || `#${task.cams.requestId}`}</span>}
        {task.maintenance && <span className="flex items-center gap-0.5 font-bold text-amber-300"><Wrench className="w-3 h-3" />{task.maintenance.serviced}/{task.maintenance.total}</span>}
        {sub && <span className="flex items-center gap-0.5 font-bold" style={{ color: "#a78bfa" }}><Users className="w-3 h-3" />{sub.name}</span>}
        <span className="flex-1" />
        {names.length > 0 && <Avatars names={names} />}
      </div>
    </div>
  );
}

type SortKey = "title" | "bucket" | "progress" | "priority" | "assignee" | "start" | "due";
function GridView({ tasks, plan, selected, setSelected, onOpen, onStatus }: { tasks: Task[]; plan: TaskPlan; selected: Set<string>; setSelected: (s: Set<string>) => void; onOpen: (id: string) => void; onStatus: (t: Task, s: TaskStatus) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "due", dir: 1 });
  const bucketName = (t: Task) => plan.buckets.find((b) => b.id === t.bucketId)?.name ?? plan.buckets[0]?.name ?? "";
  const prRank = (p: TaskPriority) => PRIORITY.findIndex((x) => x.id === p);
  const value = (t: Task): string | number => {
    switch (sort.key) {
      case "title": return t.title.toLowerCase();
      case "bucket": return plan.buckets.findIndex((b) => b.id === t.bucketId);
      case "progress": return PROGRESS.findIndex((p) => p.id === progressOf(t.status));
      case "priority": return prRank(t.priority);
      case "assignee": return namesOf(t).join(", ") || "~";
      case "start": return t.startDate || "9999";
      case "due": return t.dueDate || "9999";
    }
  };
  const rows = [...tasks].sort((a, b) => { const x = value(a), y = value(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  const head = (key: SortKey, label: string) => (
    <th className="text-left font-bold px-2 py-1.5 cursor-pointer select-none whitespace-nowrap" onClick={() => setSort({ key, dir: sort.key === key ? (sort.dir === 1 ? -1 : 1) : 1 })}>
      <span className="inline-flex items-center gap-0.5">{label}{sort.key === key && (sort.dir === 1 ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}</span>
    </th>
  );
  const all = rows.length > 0 && rows.every((t) => selected.has(t.id));
  return (
    <div className="overflow-x-auto rounded-xl" style={G.subtle}>
      <table className="w-full text-meta">
        <thead className="text-[#8b949e]">
          <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
            <th className="px-2 w-6"><input type="checkbox" checked={all} onChange={() => setSelected(all ? new Set() : new Set(rows.map((t) => t.id)))} /></th>
            {head("title", "Task")}{head("bucket", "Bucket")}{head("progress", "Progress")}{head("priority", "Priority")}{head("assignee", "Assigned to")}{head("start", "Start")}{head("due", "Due")}
            <th className="text-left font-bold px-2 py-1.5">Labels</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const pr = priorityOf(t.priority);
            return (
              <tr key={t.id} onClick={() => onOpen(t.id)} className="cursor-pointer hover:bg-white/[0.03]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <td className="px-2" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={selected.has(t.id)} onChange={() => { const n = new Set(selected); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); setSelected(n); }} /></td>
                <td className="px-2 py-1.5">
                  <span className="flex items-center gap-2">
                    <button onClick={(e) => { e.stopPropagation(); onStatus(t, t.status === "complete" ? "todo" : "complete"); }} className={clsx("w-4 h-4 rounded-full border-2 flex-shrink-0 cursor-pointer flex items-center justify-center", t.status === "complete" ? "bg-emerald-500 border-emerald-500" : "border-[#484f58]")}>{t.status === "complete" && <CheckCircle2 className="w-2.5 h-2.5 text-white" />}</button>
                    <span className={clsx("font-bold", t.status === "complete" ? "text-[#8b949e] line-through" : "text-white")}>{t.title}</span>
                  </span>
                </td>
                <td className="px-2 text-[#e6edf3] whitespace-nowrap">{bucketName(t)}</td>
                <td className="px-2 text-[#e6edf3] whitespace-nowrap">{progressLabel(t.status)}</td>
                <td className="px-2 font-bold whitespace-nowrap" style={{ color: pr.color }}>{pr.label}</td>
                <td className="px-2 text-[#e6edf3]">{namesOf(t).join(", ")}</td>
                <td className="px-2 text-[#8b949e] whitespace-nowrap">{t.startDate ? fmtDay(t.startDate) : ""}</td>
                <td className={clsx("px-2 whitespace-nowrap", isOverdue(t) ? "text-rose-400 font-bold" : "text-[#8b949e]")}>{t.dueDate ? fmtDay(t.dueDate) : ""}</td>
                <td className="px-2"><span className="flex flex-wrap gap-1">{plan.labels.filter((l) => (t.labelIds ?? []).includes(l.id)).map((l) => <span key={l.id} className="px-1.5 rounded text-[10px] font-bold text-white" style={{ background: l.color }}>{l.name}</span>)}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Month or week calendar by due date (start–due spans show on each day); drag a task to another day
// to reschedule it (its start date moves with it).
function ScheduleView({ tasks, onOpen, onMove }: { tasks: Task[]; onOpen: (id: string) => void; onMove: (t: Task, due: string) => void }) {
  const [mode, setMode] = useState<"month" | "week">("month");
  const [cursor, setCursor] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; });
  const [dragId, setDragId] = useState<string | null>(null);
  const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
  const start = mode === "month" ? monday(new Date(cursor.getFullYear(), cursor.getMonth(), 1)) : monday(cursor);
  const days = Array.from({ length: mode === "month" ? 42 : 7 }, (_, i) => addDays(start, i));
  const today = todayYmd();
  const on = (day: string) => tasks.filter((t) => { const due = t.dueDate?.slice(0, 10); if (!due) return false; const s = t.startDate && t.startDate <= due ? t.startDate : due; return day >= s && day <= due; });
  const undated = tasks.filter((t) => !t.dueDate && t.status !== "complete");
  const step = (n: number) => setCursor((c) => (mode === "month" ? new Date(c.getFullYear(), c.getMonth() + n, 1) : addDays(c, 7 * n)));
  const dropOn = (day: string) => { const t = tasks.find((x) => x.id === dragId); setDragId(null); if (t && t.dueDate?.slice(0, 10) !== day) onMove(t, day); };
  const chip = (t: Task) => (
    <button key={t.id} draggable onDragStart={() => setDragId(t.id)} onClick={() => onOpen(t.id)} title={t.title}
      className={clsx("w-full text-left truncate rounded px-1 py-0.5 text-[11px] font-bold cursor-pointer", t.status === "complete" && "line-through opacity-60")}
      style={{ background: isOverdue(t) ? "rgba(244,63,94,0.2)" : "rgba(59,130,246,0.18)", color: isOverdue(t) ? "#fda4af" : "#bfdbfe" }}>{t.title}</button>
  );
  return (
    <div className="flex gap-3 items-start">
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-2">
          <button onClick={() => step(-1)} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}><ChevronLeft className="w-3.5 h-3.5 text-[#e6edf3]" /></button>
          <button onClick={() => setCursor(new Date())} className="h-7 px-2.5 rounded-lg text-meta font-bold text-[#e6edf3] cursor-pointer" style={G.btn}>Today</button>
          <button onClick={() => step(1)} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer" style={G.btn}><ChevronRight className="w-3.5 h-3.5 text-[#e6edf3]" /></button>
          <span className="text-white text-body font-extrabold">{mode === "month" ? cursor.toLocaleDateString("en-US", { month: "long", year: "numeric" }) : `Week of ${fmtDay(ymd(start))}`}</span>
          <span className="flex-1" />
          {(["month", "week"] as const).map((m) => <button key={m} onClick={() => setMode(m)} className={clsx("h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer", mode === m ? "text-white" : "text-[#8b949e]")} style={mode === m ? { background: "rgba(255,255,255,0.10)" } : G.btn}>{m === "month" ? "Month" : "Week"}</button>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="text-meta text-[#8b949e] font-bold px-1">{d}</div>)}
          {days.map((d) => {
            const day = ymd(d); const items = on(day); const other = mode === "month" && d.getMonth() !== cursor.getMonth();
            return (
              <div key={day} onDragOver={(e) => e.preventDefault()} onDrop={() => dropOn(day)} className={clsx("rounded-lg p-1 space-y-0.5 overflow-y-auto", mode === "month" ? "h-24" : "h-64", other && "opacity-40")} style={{ ...G.subtle, ...(day === today ? { border: "1px solid rgba(59,130,246,0.6)" } : {}) }}>
                <p className={clsx("text-[11px] font-bold", day === today ? "text-blue-300" : "text-[#8b949e]")}>{d.getDate()}</p>
                {items.map(chip)}
              </div>
            );
          })}
        </div>
        <p className="text-meta text-[#8b949e]">Drag a task to another day to change its due date. The Schedule tab keeps the Gantt timeline.</p>
      </div>
      <div className="w-48 flex-shrink-0 rounded-xl p-2 space-y-1" style={G.subtle}>
        <p className="text-meta text-[#8b949e] font-bold">No date ({undated.length})</p>
        {undated.map(chip)}
      </div>
    </div>
  );
}

// Counts by progress, bucket, priority and member, with overdue highlighted.
function ChartsView({ tasks, plan }: { tasks: Task[]; plan: TaskPlan }) {
  const count = (list: Task[]) => ({ overdue: list.filter(isOverdue).length, open: list.filter((t) => t.status !== "complete" && !isOverdue(t)).length, done: list.filter((t) => t.status === "complete").length });
  const progress = PROGRESS.map((p) => ({ name: p.label, n: tasks.filter((t) => progressOf(t.status) === p.id).length, color: p.color }));
  const overdue = tasks.filter(isOverdue).length;
  const byBucket = plan.buckets.map((b) => ({ name: b.name, ...count(tasks.filter((t) => (t.bucketId ?? plan.buckets[0]?.id) === b.id)) }));
  const byPriority = PRIORITY.map((p) => ({ name: p.label, ...count(tasks.filter((t) => t.priority === p.id)) }));
  const members = TEAM_ALPHABETICAL.map((m) => m.name).filter((n) => tasks.some((t) => namesOf(t).includes(n)));
  const byMember = [...members.map((n) => ({ name: n, ...count(tasks.filter((t) => namesOf(t).includes(n))) })), ...(tasks.some((t) => !namesOf(t).length) ? [{ name: "Unassigned", ...count(tasks.filter((t) => !namesOf(t).length)) }] : [])];
  const legend = <><LegendDot color={CHART.lost} label="Overdue" /><LegendDot color={CHART.series1} label="Open" /><LegendDot color="#475569" label="Completed" /></>;
  const bars = (data: { name: string; overdue: number; open: number; done: number }[]) => (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ left: 4, right: 12, top: 4, bottom: 4 }}>
        <CartesianGrid horizontal={false} stroke={CHART.grid} />
        <XAxis type="number" allowDecimals={false} {...axisProps} />
        <YAxis type="category" dataKey="name" width={96} {...axisProps} />
        <Tooltip {...tooltipProps} />
        <Bar dataKey="overdue" name="Overdue" stackId="a" fill={CHART.lost} />
        <Bar dataKey="open" name="Open" stackId="a" fill={CHART.series1} />
        <Bar dataKey="done" name="Completed" stackId="a" fill="#475569" radius={[0, 4, 4, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {progress.map((p) => <div key={p.name} className="rounded-xl p-3" style={G.card}><p className="text-[#8b949e] text-label font-extrabold uppercase tracking-wide">{p.name}</p><p className="text-white text-[22px] font-extrabold tabular-nums" style={{ color: p.color }}>{p.n}</p></div>)}
        <div className="rounded-xl p-3" style={G.card}><p className="text-[#8b949e] text-label font-extrabold uppercase tracking-wide">Overdue</p><p className="text-[22px] font-extrabold tabular-nums" style={{ color: overdue ? CHART.lost : "#e6edf3" }}>{overdue}</p></div>
      </div>
      <BentoGrid>
        <Widget span={6} size="medium" title="By bucket" legend={legend} empty={!tasks.length}>{bars(byBucket)}</Widget>
        <Widget span={6} size="medium" title="By priority" legend={legend} empty={!tasks.length}>{bars(byPriority)}</Widget>
        <Widget span={12} size="medium" title="By member" legend={legend} empty={!byMember.length}>{bars(byMember)}</Widget>
      </BentoGrid>
    </div>
  );
}
