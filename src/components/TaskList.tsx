import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ExternalLink, LifeBuoy, Link2, MessageSquare, Plus, Trash2, Users, Wrench } from "lucide-react";
import { copyLink, projectPath, queryParam, setUrl, taskPath } from "../lib/router";
import { ItemGone } from "./NoAccess";
import { clsx } from "clsx";
import { API } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";
import { Skeleton } from "./Skeleton";
import { G, TEAM, TEAM_ALPHABETICAL } from "../lib/constants";
import { fmtDay } from "../lib/utils";
import { isTechRole, useRole } from "../lib/contexts";
import type { CamsTaskMessage, MaintenanceItem, Subcontractor, Task, TaskPriority, TaskStatus } from "../types";
import { solidFill, themed } from "../lib/contrast";

// The CAMS request's chat with the client (CAMS FEAT-005), as comments. Read-only here.
export function CamsMessages({ projectId, task }: { projectId: string; task: Task }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<CamsTaskMessage[] | null>(null);
  useEffect(() => {
    if (open && !items) API.tasks.camsMessages(projectId, task.id).then(setItems).catch(() => toast.error("Could not load the messages"));
  }, [open, items, projectId, task.id]);
  const n = task.cams?.messages || 0;
  if (!n) return null;
  return (
    <div className="text-meta" onClick={(e) => e.stopPropagation()}>
      <button onClick={() => setOpen(!open)} className="font-bold px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer" style={{ background: "rgba(6,182,212,0.15)", color: "var(--color-c-cyan-400)" }}>
        <MessageSquare className="w-2.5 h-2.5" /> {n} {n === 1 ? "message" : "messages"} in CAMS {open ? "▴" : "▾"}
      </button>
      {open && (
        <div className="mt-1.5 rounded-lg p-2 space-y-1.5" style={G.subtle}>
          {!items ? <Skeleton className="h-4 w-40" /> : items.map((m) => (
            <div key={m.id}>
              <p className="text-fg whitespace-pre-wrap break-words">{m.comment}</p>
              <p className="text-muted">{[m.author, m.at ? new Date(m.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null].filter(Boolean).join(" · ")}</p>
            </div>
          ))}
          {task.cams?.url && <a href={task.cams.url} target="_blank" rel="noreferrer" className="text-c-link hover:underline flex items-center gap-0.5">Reply in CAMS <ExternalLink className="w-2.5 h-2.5" /></a>}
        </div>
      )}
    </div>
  );
}

// A CAMS service request task (F26): the SR, who raised it, and whether closing it in CAMS went through.
export function CamsBadge({ task, admin, onRetry }: { task: Task; admin: boolean; onRetry: () => void }) {
  const c = task.cams!;
  // CAMS statuses that matter while the task is open: E-Tech asked the client a question, or the request is on hold.
  const camsHold = !c.syncStatus && (c.camsStatus === "Waiting on client" || c.camsStatus === "Pending")
    ? { text: c.camsStatus === "Pending" ? "On hold in CAMS" : "Waiting on client in CAMS", color: "var(--color-c-amber-400)" } : null;
  const sync = c.syncStatus === "pending" ? { text: "Closing in CAMS…", color: "var(--color-c-amber-400)" }
    : c.syncStatus === "failed" ? { text: `CAMS close failed (${c.syncAttempts} ${c.syncAttempts === 1 ? "try" : "tries"}), retrying`, color: "var(--color-c-red-400)" }
    : c.syncStatus === "done" ? { text: "Closed in CAMS", color: "var(--color-c-emerald-400)" }
    : c.syncStatus === "closed_in_cams" ? { text: `${c.camsStatus || "Closed"} in CAMS`, color: "var(--color-c-emerald-400)" } : null;
  return (
    <span className="flex items-center gap-2 flex-wrap text-meta" onClick={(e) => e.stopPropagation()}>
      <span className="font-bold px-1.5 py-0.5 rounded flex items-center gap-1" style={{ background: "rgba(6,182,212,0.15)", color: "var(--color-c-cyan-400)" }}><LifeBuoy className="w-2.5 h-2.5" /> CAMS {c.srCode || `#${c.requestId}`}</span>
      {c.requester && <span className="text-muted">from {c.requester}</span>}
      {c.url && <a href={c.url} target="_blank" rel="noreferrer" className="text-c-link hover:underline flex items-center gap-0.5">Open in CAMS <ExternalLink className="w-2.5 h-2.5" /></a>}
      {camsHold && <span className="font-bold" style={{ color: themed(camsHold.color) }}>{camsHold.text}</span>}
      {sync && <span className="font-bold" style={{ color: themed(sync.color) }} title={c.syncError || undefined}>{sync.text}</span>}
      {admin && c.syncStatus === "failed" && <button onClick={onRetry} className="text-c-link hover:underline cursor-pointer">Retry now</button>}
    </span>
  );
}

// A maintenance visit booked from CAMS Service Due (INT-3): its devices, ticked off as they are serviced.
// Each tick resets that device's Next Service Due in CAMS.
export function MaintenanceChecklist({ projectId, task, onChanged }: { projectId: string; task: Task; onChanged: (serviced: number, total: number) => void }) {
  const m = task.maintenance!;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MaintenanceItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => API.tasks.maintenance(projectId, task.id).then(setItems).catch(() => toast.error("Could not load the devices")), [projectId, task.id]);
  useEffect(() => { if (open && !items) load(); }, [open, items, load]);
  const tick = async (ids: string[], serviced: boolean) => {
    setBusy(true);
    try { const next = await API.tasks.setServiced(projectId, task.id, ids, serviced); setItems(next); onChanged(next.filter((it) => it.servicedAt).length, next.length); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not update"); }
    finally { setBusy(false); }
  };
  const done = m.total > 0 && m.serviced >= m.total;
  return (
    <div className="text-meta" onClick={(e) => e.stopPropagation()}>
      <button onClick={() => setOpen(!open)} className="font-bold px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer" style={{ background: done ? "rgba(16,185,129,0.15)" : "rgba(245,158,11,0.15)", color: done ? "#34d399" : "#fbbf24" }}>
        <Wrench className="w-2.5 h-2.5" /> Maintenance · {m.serviced}/{m.total} serviced {open ? "▴" : "▾"}
      </button>
      {m.clientAnswer && (
        <p className="mt-1 font-bold" style={{ color: m.clientAnswer.status === "confirmed" ? "#34d399" : "#fbbf24" }}>
          {m.clientAnswer.status === "confirmed" ? `Client confirmed this date (${m.clientAnswer.by}, via CAMS)` : `Client asked for ${m.clientAnswer.date ? fmtDay(m.clientAnswer.date) : "another date"} (${m.clientAnswer.by}, via CAMS)`}
          {m.clientAnswer.note && <span className="font-normal text-muted"> · {m.clientAnswer.note}</span>}
        </p>
      )}
      {open && (
        <div className="mt-1.5 rounded-lg p-2 space-y-1" style={G.subtle}>
          {!items ? <Skeleton className="h-4 w-40" /> : items.length === 0 ? <p className="text-muted">No devices on this visit.</p> : (
            <>
              {items.map((it) => (
                <label key={it.id} className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" disabled={busy} checked={!!it.servicedAt} onChange={(e) => tick([it.id], e.target.checked)} className="cursor-pointer" />
                  <span className={it.servicedAt ? "text-muted line-through" : "text-fg"}>{it.name}</span>
                  <span className="text-muted">{[it.type, it.zone].filter(Boolean).join(" · ")}</span>
                  {!it.servicedAt && it.dueDate && <span className="text-muted">due {fmtDay(it.dueDate)}</span>}
                  {it.servicedAt && <span className="text-muted">by {it.servicedBy}{it.syncedToCams ? " · updated in CAMS" : " · updating CAMS…"}</span>}
                </label>
              ))}
              {items.some((it) => !it.servicedAt) && (
                <button disabled={busy} onClick={() => tick(items.filter((it) => !it.servicedAt).map((it) => it.id), true)} className="text-c-link hover:underline cursor-pointer">Mark all serviced</button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function TaskList({ projectId }: { projectId: string }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [subcontractors, setSubcontractors] = useState<Subcontractor[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newAssignee, setNewAssignee] = useState("");
  const [newSubcontractorId, setNewSubcontractorId] = useState("");
  const [newPriority, setNewPriority] = useState<TaskPriority>("medium");
  const [newDueDate, setNewDueDate] = useState("");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  // Completing a CAMS task asks for closing notes, which go to CAMS with the request's close.
  const [closing, setClosing] = useState<Task | null>(null);
  const [closingNotes, setClosingNotes] = useState("");
  const admin = !isTechRole(useRole());

  const fetchTasks = useCallback(async () => { setLoading(true); try { const data = await API.tasks.list(projectId); setTasks(data); } catch { setTasks([]); } finally { setLoading(false); } }, [projectId]);
  useEffect(() => { fetchTasks(); }, [fetchTasks]);
  // A task link (?task=<id>) opens that task once the list loads (EEST-004).
  const [linkedTask, setLinkedTask] = useState(() => queryParam("task"));
  const [goneTask, setGoneTask] = useState(false);
  useEffect(() => {
    if (!linkedTask || loading) return;
    const t = tasks.find((x) => x.id === linkedTask);
    if (t) { setStatusFilter("all"); setEditingTask(t); setTimeout(() => document.getElementById(`task-${t.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50); }
    else setGoneTask(true);
    setLinkedTask(null);
  }, [linkedTask, loading, tasks]);
  useEffect(() => { API.subcontractors.list(projectId).then(setSubcontractors).catch(() => setSubcontractors([])); }, [projectId]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "t" || e.key === "T") { if (!(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLSelectElement)) { setShowNew(prev => !prev); } } };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleCreate = async () => {
    if (!newTitle.trim()) return;
    try {
      const dueDate = newDueDate || undefined;
      const created = await API.tasks.create(projectId, { title: newTitle.trim(), description: newDescription.trim() || undefined, assignee: newAssignee || undefined, subcontractorId: newSubcontractorId || undefined, priority: newPriority, dueDate, status: "todo" });
      setTasks(prev => [created, ...prev]);
      setNewTitle(""); setNewDescription(""); setNewAssignee(""); setNewSubcontractorId(""); setNewPriority("medium"); setNewDueDate(""); setShowNew(false);
      toast.success("Task added");
    } catch { toast.error("Failed to create task"); }
  };

  const handleStatusChange = async (taskId: string, status: TaskStatus, completionNotes?: string) => {
    const task = tasks.find(t => t.id === taskId);
    if (status === "complete" && task?.cams && completionNotes === undefined) { setClosing(task); setClosingNotes(""); return; }
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, status } : t));
    try { const saved = await API.tasks.update(projectId, taskId, { status, ...(completionNotes !== undefined ? { completionNotes } : {}) }); setTasks(prev => prev.map(t => t.id === taskId ? saved : t)); }
    catch { toast.error("Failed to update task status"); fetchTasks(); }
  };
  const retryCams = async (taskId: string) => { try { await API.cams.retryClose(taskId); } catch { toast.error("CAMS didn't accept it"); } fetchTasks(); };

  const handleDelete = async (taskId: string) => { setTasks(prev => prev.filter(t => t.id !== taskId)); try { await API.tasks.delete(projectId, taskId); toast.success("Task deleted"); } catch { toast.error("Failed to delete task"); fetchTasks(); } setConfirmDelete(null); };

  const handleEditSave = async () => {
    if (!editingTask || !editingTask.title.trim()) return;
    setTasks(prev => prev.map(t => t.id === editingTask.id ? editingTask : t));
    try { await API.tasks.update(projectId, editingTask.id, editingTask); toast.success("Task updated"); } catch { toast.error("Failed to update task"); fetchTasks(); }
    setEditingTask(null);
  };

  const filteredTasks = statusFilter === "all" ? tasks : tasks.filter(t => t.status === statusFilter);
  const priorityColors: Record<TaskPriority, string> = { low: "#94a3b8", medium: "#fbbf24", high: "#f87171", urgent: "#e11d48" };

  if (loading) return <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>;
      {goneTask && <ItemGone what="task" actionLabel="Open the project" onAction={() => { setGoneTask(false); setUrl(projectPath(projectId, "tasks"), "replace"); }} />}

  return (
    <div className="space-y-3">
      {closing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }} onClick={() => setClosing(null)}>
          <div className="w-full max-w-md rounded-2xl p-4 space-y-3" style={{ ...G.card, background: "var(--color-surface)" }} onClick={(e) => e.stopPropagation()}>
            <p className="text-ink font-bold text-[15px]">Complete and close {closing.cams?.srCode || "the request"} in CAMS</p>
            <p className="text-muted text-meta">CAMS marks the request Resolved with your name and these notes, and emails the client as usual.</p>
            <textarea autoFocus value={closingNotes} onChange={(e) => setClosingNotes(e.target.value)} placeholder="What was done (optional)" rows={3} className="w-full rounded-lg px-2.5 py-2 text-body text-fg resize-none focus:outline-none" style={G.input} />
            <div className="flex justify-end gap-2">
              <button onClick={() => setClosing(null)} className="h-8 px-3 rounded-lg text-meta font-bold cursor-pointer text-fg" style={G.btn}>Cancel</button>
              <button onClick={() => { const t = closing; setClosing(null); handleStatusChange(t.id, "complete", closingNotes); }} className="h-8 px-3 rounded-lg text-meta font-extrabold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}>Complete</button>
            </div>
          </div>
        </div>
      )}
      {confirmDelete && <ConfirmDialog open={true} title="Delete Task" message="Are you sure you want to delete this task?" onConfirm={() => handleDelete(confirmDelete)} onCancel={() => setConfirmDelete(null)} />}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          {(["all","todo","in-progress","review","complete"] as const).map(s => (
            <button key={s} onClick={() => setStatusFilter(s)} className={clsx("h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer", statusFilter === s ? "text-ink" : "text-muted")} style={statusFilter === s ? { background: "rgba(var(--ink),0.10)" } : G.btn}>{s === "all" ? "All" : s === "in-progress" ? "In Progress" : s.charAt(0).toUpperCase() + s.slice(1)}</button>
          ))}
        </div>
        <button onClick={() => setShowNew(!showNew)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-bold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Plus className="w-3 h-3" /> Add Task <span className="text-meta text-on-solid ml-1">(T)</span></button>
      </div>
      {showNew && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="rounded-xl p-3 space-y-2" style={G.card}>
          <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Task title..." className="w-full h-8 rounded-lg px-2.5 text-body text-fg focus:outline-none" style={G.input} />
          <textarea value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder="Description (optional)" rows={2} className="w-full rounded-lg px-2.5 py-2 text-body text-fg focus:outline-none resize-none" style={G.input} />
          <div className="flex gap-2 flex-wrap">
            <select value={newAssignee} onChange={(e) => setNewAssignee(e.target.value)} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="">Assignee</option>
              {TEAM_ALPHABETICAL.map(t => <option key={t.name} value={t.name} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>● {t.name}</option>)}
            </select>
            <select value={newSubcontractorId} onChange={(e) => setNewSubcontractorId(e.target.value)} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="">Subcontractor</option>
              {subcontractors.map(s => <option key={s.id} value={s.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{s.name}{s.trade ? ` (${s.trade})` : ""}</option>)}
            </select>
            <select value={newPriority} onChange={(e) => setNewPriority(e.target.value as TaskPriority)} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="low" style={{ background: "var(--color-canvas)", color: "var(--color-c-slate-400)" }}>● Low</option>
              <option value="medium" style={{ background: "var(--color-canvas)", color: "var(--color-c-amber-400)" }}>● Medium</option>
              <option value="high" style={{ background: "var(--color-canvas)", color: "var(--color-c-red-400)" }}>● High</option>
            </select>
            <input type="date" value={newDueDate} onChange={(e) => setNewDueDate(e.target.value)} className="h-7 rounded-lg px-2 text-meta" style={{ ...G.input, colorScheme: "var(--scheme)", background: "var(--color-canvas)", color: "var(--color-fg)" }} />
            <button onClick={handleCreate} className="h-7 px-3 rounded-lg text-meta font-extrabold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}>Save</button>
          </div>
        </motion.div>
      )}
      {editingTask && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="rounded-xl p-3 space-y-2" style={{ ...G.card, border: "1px solid rgba(59,130,246,0.35)" }}>
          <input value={editingTask.title} onChange={(e) => setEditingTask({ ...editingTask, title: e.target.value })} className="w-full h-8 rounded-lg px-2.5 text-body text-fg" style={G.input} />
          <textarea value={editingTask.description || ""} onChange={(e) => setEditingTask({ ...editingTask, description: e.target.value })} rows={2} className="w-full rounded-lg px-2.5 py-2 text-body text-fg resize-none" style={G.input} />
          <div className="flex gap-2 flex-wrap">
            <select value={editingTask.assignee || ""} onChange={(e) => setEditingTask({ ...editingTask, assignee: e.target.value })} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="">Assignee</option>
              {TEAM_ALPHABETICAL.map(t => <option key={t.name} value={t.name} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{t.name}</option>)}
            </select>
            <select value={editingTask.subcontractorId || ""} onChange={(e) => setEditingTask({ ...editingTask, subcontractorId: e.target.value || undefined })} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="">Subcontractor</option>
              {subcontractors.map(s => <option key={s.id} value={s.id} style={{ background: "var(--color-canvas)", color: "var(--color-fg)" }}>{s.name}{s.trade ? ` (${s.trade})` : ""}</option>)}
            </select>
            <select value={editingTask.priority} onChange={(e) => setEditingTask({ ...editingTask, priority: e.target.value as TaskPriority })} className="h-7 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
            </select>
            <input type="date" value={editingTask.dueDate?.split("T")[0] || ""} onChange={(e) => setEditingTask({ ...editingTask, dueDate: e.target.value })} className="h-7 rounded-lg px-2 text-meta" style={{ ...G.input, colorScheme: "var(--scheme)", background: "var(--color-canvas)", color: "var(--color-fg)" }} />
            <button onClick={handleEditSave} className="h-7 px-3 rounded-lg text-meta font-extrabold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}>Update</button>
            <button onClick={() => setEditingTask(null)} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer" style={G.btn}>Cancel</button>
          </div>
        </motion.div>
      )}
      {filteredTasks.length === 0 ? (
        <div className="text-center py-6"><p className="text-muted text-body">{statusFilter === "all" ? "No tasks yet" : `No ${statusFilter} tasks`}</p></div>
      ) : (
        <div className="space-y-1.5">
          <AnimatePresence mode="popLayout">
            {filteredTasks.map(task => {
              const assignee = TEAM.find(t => t.name === task.assignee);
              const subcontractor = subcontractors.find(s => s.id === task.subcontractorId);
              return (
                <motion.div key={task.id} id={`task-${task.id}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -20 }} onClick={() => setEditingTask(task)} className="flex items-center gap-3 px-3 py-2.5 rounded-xl group hover:bg-ink/[0.03] cursor-pointer" style={G.subtle}>
                  <button onClick={(e) => { e.stopPropagation(); handleStatusChange(task.id, task.status === "complete" ? "todo" : task.status === "todo" ? "in-progress" : task.status === "in-progress" ? "review" : "complete"); }} className={clsx("w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 cursor-pointer", task.status === "complete" ? "bg-emerald-500 border-emerald-500" : "border-faint-2 hover:border-ink/50")}>{task.status === "complete" && <CheckCircle2 className="w-3 h-3 text-ink" />}</button>
                  <div className="flex-1 min-w-0">
                    <p className={clsx("text-body font-bold", task.status === "complete" ? "text-muted line-through" : "text-ink")}>{task.title}</p>
                    {task.description && <p className="text-muted text-meta mt-0.5 truncate">{task.description}</p>}
                    <div className="flex items-center gap-2 mt-1">
                      {assignee && <span className="text-muted text-meta flex items-center gap-1"><div className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[9px] font-extrabold text-on-solid" style={{ background: solidFill(assignee.color) }}>{assignee.initials}</div><span className="text-fg">{assignee.name}</span></span>}
                      {subcontractor && <span className="text-meta font-bold px-1.5 py-0.5 rounded flex items-center gap-1" style={{ background: "rgba(139,92,246,0.15)", color: "var(--color-c-violet-400)" }}><Users className="w-2.5 h-2.5" /> {subcontractor.name}</span>}
                      <span className="text-meta font-extrabold" style={{ color: themed(priorityColors[task.priority]) }}>{task.priority}</span>
                      {task.dueDate && <span className="text-muted text-meta">{fmtDay(task.dueDate)}</span>}
                    </div>
                    {task.cams && <div className="mt-1"><CamsBadge task={task} admin={admin} onRetry={() => retryCams(task.id)} /></div>}
                    {task.cams && <div className="mt-1"><CamsMessages projectId={projectId} task={task} /></div>}
                    {task.maintenance && <div className="mt-1"><MaintenanceChecklist projectId={projectId} task={task} onChanged={(serviced, total) => setTasks((ts) => ts.map((t) => t.id === task.id ? { ...t, maintenance: { ...t.maintenance, serviced, total } } : t))} /></div>}
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); copyLink(taskPath(projectId, task.id)); }} title="Copy a link to this task" className="opacity-0 group-hover:opacity-100 w-6 h-6 rounded-lg hover:bg-ink/[0.06] flex items-center justify-center cursor-pointer"><Link2 className="w-3 h-3 text-muted" /></button>
                  <button onClick={(e) => { e.stopPropagation(); setConfirmDelete(task.id); }} className="opacity-0 group-hover:opacity-100 w-6 h-6 rounded-lg hover:bg-rose-500/10 flex items-center justify-center cursor-pointer"><Trash2 className="w-3 h-3 text-rose-400" /></button>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
