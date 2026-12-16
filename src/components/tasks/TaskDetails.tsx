import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Bold, CheckCircle2, Copy, ExternalLink, FileText, GripVertical, Italic, Link2, List, MoveRight, Paperclip, Send, Star, Trash2, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { G, TEAM_ALPHABETICAL } from "../../lib/constants";
import { copyLink, taskPath } from "../../lib/router";
import { isTechRole, useRole } from "../../lib/contexts";
import { Skeleton } from "../Skeleton";
import { CamsBadge, CamsMessages, MaintenanceChecklist } from "../TaskList";
import type { Project, Subcontractor, Task, TaskDetails as Details, TaskPlan, TaskPriority, TaskRepeat, TaskStatus } from "../../types";
import { PRIORITY, PROGRESS, REPEAT_OPTIONS, progressOf, selectCls, selectStyle } from "./taskPlanUtils";
import { Avatars, RichText } from "./taskPlanUi";

// A task's details, like Planner's (EEST-019): every field saves as it changes.
export function TaskDetailsPanel({ projectId, task, plan, subcontractors, onChange, onStatus, onCreated, onMoved, onDelete, onPlanChange, onClose }: {
  projectId: string; task: Task; plan: TaskPlan; subcontractors: Subcontractor[];
  onChange: (t: Task) => void; onStatus: (t: Task, status: TaskStatus) => void; onCreated: (t: Task) => void; onMoved: (taskId: string) => void;
  onDelete: (t: Task) => void; onPlanChange: (p: TaskPlan) => void; onClose: () => void;
}) {
  const admin = !isTechRole(useRole());
  const [details, setDetails] = useState<Details | null>(null);
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.description || "");
  const [editingNotes, setEditingNotes] = useState(false);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setTitle(task.title); setNotes(task.description || ""); }, [task.id, task.title, task.description]);
  useEffect(() => {
    let live = true;
    setDetails(null);
    API.tasks.details(projectId, task.id).then((d) => live && setDetails(d)).catch(() => toast.error("Could not load the task"));
    return () => { live = false; };
  }, [projectId, task.id]);
  const reloadDetails = () => API.tasks.details(projectId, task.id).then(setDetails).catch(() => {});

  const save = async (data: Partial<Task>) => {
    onChange({ ...task, ...data });
    try { const saved = await API.tasks.update(projectId, task.id, data); onChange(saved); reloadDetails(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not save"); onChange(task); }
  };
  const assignees = task.assignees ?? (task.assignee ? [task.assignee] : []);
  const labels = task.labelIds ?? [];

  // Notes: simple rich text (**bold**, *italic*, "- " bullets).
  const wrap = (before: string, after = before) => {
    const el = notesRef.current; if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const next = notes.slice(0, s) + before + notes.slice(s, e) + after + notes.slice(e);
    setNotes(next);
    setTimeout(() => { el.focus(); el.setSelectionRange(s + before.length, e + before.length); }, 0);
  };
  const bullet = () => {
    const el = notesRef.current; if (!el) return;
    const s = notes.lastIndexOf("\n", el.selectionStart - 1) + 1;
    setNotes(notes.slice(0, s) + "- " + notes.slice(s));
    setTimeout(() => el.focus(), 0);
  };

  // Labels: toggle, or add a new one (up to 25 per project).
  const [newLabel, setNewLabel] = useState("");
  const addLabel = async () => {
    if (!newLabel.trim()) return;
    try {
      const color = plan.labelColors[plan.labels.length % plan.labelColors.length];
      const l = await API.tasks.addLabel(projectId, newLabel.trim(), color);
      onPlanChange({ ...plan, labels: [...plan.labels, l] });
      setNewLabel("");
      save({ labelIds: [...labels, l.id] });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the label"); }
  };

  // Checklist.
  const [newItem, setNewItem] = useState("");
  const [dragItem, setDragItem] = useState<string | null>(null);
  const refreshTask = async () => { const all = await API.tasks.list(projectId); const t = all.find((x) => x.id === task.id); if (t) onChange(t); };
  const addItem = async () => {
    if (!newItem.trim() || !details) return;
    try { const it = await API.tasks.addChecklistItem(projectId, task.id, newItem.trim()); setDetails({ ...details, checklist: [...details.checklist, it] }); setNewItem(""); refreshTask(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the item"); }
  };
  const tickItem = async (id: string, done: boolean) => {
    if (!details) return;
    setDetails({ ...details, checklist: details.checklist.map((c) => c.id === id ? { ...c, done } : c) });
    try { await API.tasks.updateChecklistItem(projectId, task.id, id, { done }); refreshTask(); } catch { toast.error("Could not save"); reloadDetails(); }
  };
  const renameItem = async (id: string, text: string) => { if (!text.trim()) return; try { await API.tasks.updateChecklistItem(projectId, task.id, id, { text }); refreshTask(); } catch { toast.error("Could not save"); } };
  const removeItem = async (id: string) => {
    if (!details) return;
    setDetails({ ...details, checklist: details.checklist.filter((c) => c.id !== id) });
    try { await API.tasks.deleteChecklistItem(projectId, task.id, id); refreshTask(); } catch { toast.error("Could not remove it"); reloadDetails(); }
  };
  const promoteItem = async (id: string) => {
    try { const t = await API.tasks.promoteChecklistItem(projectId, task.id, id); onCreated(t); reloadDetails(); refreshTask(); toast.success(`"${t.title}" is now its own task`); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not make it a task"); }
  };
  const dropItem = async (targetId: string) => {
    if (!details || !dragItem || dragItem === targetId) return;
    const list = details.checklist.filter((c) => c.id !== dragItem);
    const at = list.findIndex((c) => c.id === targetId);
    list.splice(at, 0, details.checklist.find((c) => c.id === dragItem)!);
    setDetails({ ...details, checklist: list }); setDragItem(null);
    try { await API.tasks.orderChecklist(projectId, task.id, list.map((c) => c.id)); refreshTask(); } catch { toast.error("Could not reorder"); reloadDetails(); }
  };

  // Attachments.
  const fileRef = useRef<HTMLInputElement>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const attach = async (files: File[]) => {
    if (!files.length || !details) return;
    setUploading(true);
    try { const added = await API.tasks.attachFiles(projectId, task.id, files); setDetails({ ...details, attachments: [...details.attachments, ...added] }); refreshTask(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not attach"); }
    finally { setUploading(false); }
  };
  const addLink = async () => {
    if (!linkUrl.trim() || !details) return;
    try { const added = await API.tasks.attachLink(projectId, task.id, linkUrl.trim()); setDetails({ ...details, attachments: [...details.attachments, ...added] }); setLinkUrl(""); refreshTask(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the link"); }
  };
  const removeAttachment = async (id: string) => {
    if (!details) return;
    setDetails({ ...details, attachments: details.attachments.filter((a) => a.id !== id) });
    try { await API.tasks.deleteAttachment(projectId, task.id, id); refreshTask(); } catch { toast.error("Could not remove it"); reloadDetails(); }
  };

  // Comments with @mentions.
  const [comment, setComment] = useState("");
  const [mention, setMention] = useState<string | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const onCommentChange = (v: string) => { setComment(v); const m = /@(\w*)$/.exec(v.slice(0, commentRef.current?.selectionStart ?? v.length)); setMention(m ? m[1].toLowerCase() : null); };
  const pickMention = (name: string) => {
    const el = commentRef.current; const pos = el?.selectionStart ?? comment.length;
    const before = comment.slice(0, pos).replace(/@(\w*)$/, `@${name} `);
    setComment(before + comment.slice(pos)); setMention(null);
    setTimeout(() => el?.focus(), 0);
  };
  const sendComment = async () => {
    if (!comment.trim() || !details) return;
    try { const c = await API.tasks.comment(projectId, task.id, comment.trim()); setDetails({ ...details, comments: [...details.comments, c] }); setComment(""); refreshTask(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not add the comment"); }
  };

  // Copy / move to another project.
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [copyMove, setCopyMove] = useState<"copy" | "move" | null>(null);
  const [target, setTarget] = useState("");
  useEffect(() => { if (copyMove && !projects) API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project"))).catch(() => setProjects([])); }, [copyMove, projects]);
  const doCopyMove = async () => {
    try {
      if (copyMove === "copy") { const t = await API.tasks.copy(projectId, task.id, target || projectId); if (t.projectId === projectId) onCreated(t); toast.success(t.projectId === projectId ? "Copied" : "Copied to the other project"); }
      else { await API.tasks.move(projectId, task.id, target); onMoved(task.id); toast.success("Moved to the other project"); }
      setCopyMove(null); setTarget("");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not do that"); }
  };

  const repeat = task.repeat ?? null;
  const setRepeat = (freq: string) => save({ repeat: freq ? (freq === "custom" ? { freq: "custom", every: 2, unit: "week" } : { freq: freq as TaskRepeat["freq"] }) : null });
  const field = "text-[#8b949e] text-meta font-bold mb-1";
  const mentionList = mention !== null ? TEAM_ALPHABETICAL.filter((m) => m.name.toLowerCase().startsWith(mention)).slice(0, 6) : [];

  return (
    <div className="fixed inset-0 z-[60] flex justify-end" style={{ background: "rgba(0,0,0,0.45)" }} onClick={onClose}>
      <div className="h-full w-full max-w-[560px] overflow-y-auto p-4 space-y-4" style={{ ...G.panel, background: "#0d1117" }} onClick={(e) => e.stopPropagation()} data-tour="task-details">
        <div className="flex items-start gap-2">
          <button title={task.status === "complete" ? "Mark not complete" : "Complete"} onClick={() => onStatus(task, task.status === "complete" ? "todo" : "complete")} className={clsx("mt-1.5 w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 cursor-pointer", task.status === "complete" ? "bg-emerald-500 border-emerald-500" : "border-[#484f58] hover:border-white/50")}>{task.status === "complete" && <CheckCircle2 className="w-3 h-3 text-white" />}</button>
          <textarea value={title} rows={1} onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title.trim() && title.trim() !== task.title) save({ title: title.trim() }); else setTitle(task.title); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }} className="flex-1 bg-transparent text-white font-extrabold text-[17px] resize-none focus:outline-none rounded px-1" />
          <button title="Copy a link to this task" onClick={() => copyLink(taskPath(projectId, task.id))} className="w-7 h-7 rounded-lg hover:bg-white/[0.06] flex items-center justify-center cursor-pointer"><Link2 className="w-3.5 h-3.5 text-[#8b949e]" /></button>
          <button title="Copy task" onClick={() => { setCopyMove("copy"); setTarget(projectId); }} className="w-7 h-7 rounded-lg hover:bg-white/[0.06] flex items-center justify-center cursor-pointer"><Copy className="w-3.5 h-3.5 text-[#8b949e]" /></button>
          {!task.cams && !task.maintenance && <button title="Move to another project" onClick={() => { setCopyMove("move"); setTarget(""); }} className="w-7 h-7 rounded-lg hover:bg-white/[0.06] flex items-center justify-center cursor-pointer"><MoveRight className="w-3.5 h-3.5 text-[#8b949e]" /></button>}
          <button title="Delete" onClick={() => onDelete(task)} className="w-7 h-7 rounded-lg hover:bg-rose-500/10 flex items-center justify-center cursor-pointer"><Trash2 className="w-3.5 h-3.5 text-rose-400" /></button>
          <button title="Close" onClick={onClose} className="w-7 h-7 rounded-lg hover:bg-white/[0.06] flex items-center justify-center cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>

        {copyMove && (
          <div className="rounded-xl p-3 space-y-2" style={G.subtle}>
            <p className="text-white text-body font-bold">{copyMove === "copy" ? "Copy this task (not started, checklist unticked)" : "Move this task to another project"}</p>
            {copyMove === "move" && <p className="text-[#8b949e] text-meta">Its labels and contractor company stay behind: they belong to this project.</p>}
            <select value={target} onChange={(e) => setTarget(e.target.value)} className={clsx(selectCls, "w-full")} style={selectStyle}>
              {copyMove === "move" ? <option value="">Choose a project</option> : <option value={projectId}>This project</option>}
              {(projects ?? []).filter((p) => p.id !== projectId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <div className="flex justify-end gap-2">
              <button onClick={() => setCopyMove(null)} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer text-[#e6edf3]" style={G.btn}>Cancel</button>
              <button disabled={copyMove === "move" && !target} onClick={doCopyMove} className="h-7 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer disabled:opacity-40" style={{ background: "#3b82f6" }}>{copyMove === "copy" ? "Copy" : "Move"}</button>
            </div>
          </div>
        )}

        {task.cams && <div className="space-y-1"><CamsBadge task={task} admin={admin} onRetry={() => API.cams.retryClose(task.id).catch(() => toast.error("CAMS didn't accept it")).finally(refreshTask)} /><CamsMessages projectId={projectId} task={task} /></div>}
        {task.maintenance && <MaintenanceChecklist projectId={projectId} task={task} onChanged={(serviced, total) => onChange({ ...task, maintenance: { ...task.maintenance, serviced, total } })} />}

        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <p className={field}>Assigned to</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {assignees.map((n) => (
                <span key={n} className="flex items-center gap-1 h-6 pl-1 pr-1.5 rounded-full text-meta text-[#e6edf3]" style={G.btn}><Avatars names={[n]} size={16} />{n}<button title={`Remove ${n}`} onClick={() => save({ assignees: assignees.filter((x) => x !== n) })} className="cursor-pointer text-[#8b949e] hover:text-white"><X className="w-3 h-3" /></button></span>
              ))}
              <select value="" onChange={(e) => e.target.value && save({ assignees: [...assignees, e.target.value] })} className={selectCls} style={selectStyle}>
                <option value="">+ Assign</option>
                {TEAM_ALPHABETICAL.filter((m) => !assignees.includes(m.name)).map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
            </div>
          </div>
          <div>
            <p className={field}>Contractor company</p>
            <select value={task.subcontractorId || ""} onChange={(e) => save({ subcontractorId: e.target.value || (null as unknown as undefined) })} className={clsx(selectCls, "w-full")} style={selectStyle}>
              <option value="">None</option>
              {subcontractors.map((s) => <option key={s.id} value={s.id}>{s.name}{s.trade ? ` (${s.trade})` : ""}</option>)}
            </select>
          </div>
          <div>
            <p className={field}>Bucket</p>
            <select value={task.bucketId || ""} onChange={(e) => save({ bucketId: e.target.value })} className={clsx(selectCls, "w-full")} style={selectStyle}>
              {plan.buckets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          <div>
            <p className={field}>Progress</p>
            <select value={progressOf(task.status)} onChange={(e) => onStatus(task, e.target.value as TaskStatus)} className={clsx(selectCls, "w-full")} style={selectStyle}>
              {PROGRESS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <div>
            <p className={field}>Priority</p>
            <select value={task.priority} onChange={(e) => save({ priority: e.target.value as TaskPriority })} className={clsx(selectCls, "w-full")} style={selectStyle}>
              {PRIORITY.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <div>
            <p className={field}>Start date</p>
            <input type="date" value={task.startDate || ""} onChange={(e) => save({ startDate: e.target.value || null })} className={clsx(selectCls, "w-full")} style={{ ...selectStyle, colorScheme: "dark" }} />
          </div>
          <div>
            <p className={field}>Due date</p>
            <input type="date" value={task.dueDate?.slice(0, 10) || ""} onChange={(e) => save({ dueDate: e.target.value || (null as unknown as undefined) })} className={clsx(selectCls, "w-full")} style={{ ...selectStyle, colorScheme: "dark" }} />
          </div>
          <div className="col-span-2">
            <p className={field}>Repeat</p>
            <div className="flex items-center gap-2 flex-wrap">
              <select value={repeat?.freq || ""} onChange={(e) => setRepeat(e.target.value)} className={selectCls} style={selectStyle}>
                <option value="">Does not repeat</option>
                {REPEAT_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              {repeat?.freq === "custom" && (
                <>
                  <span className="text-meta text-[#8b949e]">every</span>
                  <input type="number" min={1} max={99} value={repeat.every ?? 1} onChange={(e) => save({ repeat: { ...repeat, every: Math.max(1, Number(e.target.value) || 1) } })} className={clsx(selectCls, "w-14")} style={selectStyle} />
                  <select value={repeat.unit} onChange={(e) => save({ repeat: { ...repeat, unit: e.target.value as TaskRepeat["unit"] } })} className={selectCls} style={selectStyle}>
                    <option value="day">days</option><option value="week">weeks</option><option value="month">months</option><option value="year">years</option>
                  </select>
                </>
              )}
              {repeat && <span className="text-meta text-[#8b949e]">Completing it adds the next one.</span>}
            </div>
          </div>
          <div className="col-span-2">
            <p className={field}>Labels</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {plan.labels.map((l) => {
                const on = labels.includes(l.id);
                return <button key={l.id} onClick={() => save({ labelIds: on ? labels.filter((x) => x !== l.id) : [...labels, l.id] })} className="h-6 px-2 rounded-full text-meta font-bold cursor-pointer" style={on ? { background: l.color, color: "#fff" } : { border: `1px solid ${l.color}`, color: l.color }}>{l.name}</button>;
              })}
              {plan.labels.length < 25 && <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addLabel()} placeholder="+ New label" className="h-6 w-28 rounded-full px-2 text-meta text-[#e6edf3] focus:outline-none" style={G.input} />}
            </div>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <p className={field}>Notes</p>
            <label className="flex items-center gap-1.5 text-meta text-[#8b949e] cursor-pointer" title="Internal notes are never shown in the contractor portal">
              <input type="checkbox" checked={!!task.notesInternal} onChange={(e) => save({ notesInternal: e.target.checked })} /> Internal (hidden from the contractor)
            </label>
          </div>
          {editingNotes ? (
            <div className="space-y-1">
              <div className="flex gap-1">
                <button title="Bold" onClick={() => wrap("**")} className="w-6 h-6 rounded flex items-center justify-center cursor-pointer" style={G.btn}><Bold className="w-3 h-3 text-[#e6edf3]" /></button>
                <button title="Italic" onClick={() => wrap("*")} className="w-6 h-6 rounded flex items-center justify-center cursor-pointer" style={G.btn}><Italic className="w-3 h-3 text-[#e6edf3]" /></button>
                <button title="Bullet" onClick={bullet} className="w-6 h-6 rounded flex items-center justify-center cursor-pointer" style={G.btn}><List className="w-3 h-3 text-[#e6edf3]" /></button>
              </div>
              <textarea ref={notesRef} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} rows={5} className="w-full rounded-lg px-2.5 py-2 text-body text-[#e6edf3] focus:outline-none" style={G.input} />
              <div className="flex justify-end gap-2">
                <button onClick={() => { setNotes(task.description || ""); setEditingNotes(false); }} className="h-7 px-3 rounded-lg text-meta font-bold cursor-pointer text-[#e6edf3]" style={G.btn}>Cancel</button>
                <button onClick={() => { setEditingNotes(false); if (notes !== (task.description || "")) save({ description: notes }); }} className="h-7 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer" style={{ background: "#10b981" }}>Save notes</button>
              </div>
            </div>
          ) : (
            <div onClick={() => setEditingNotes(true)} className="rounded-lg px-2.5 py-2 cursor-text min-h-[44px]" style={G.subtle}>
              {notes ? <RichText text={notes} /> : <p className="text-[#8b949e] text-body">Add notes</p>}
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <p className={field}>Checklist {details && details.checklist.length > 0 && `${details.checklist.filter((c) => c.done).length}/${details.checklist.length}`}</p>
            <label className="flex items-center gap-1.5 text-meta text-[#8b949e] cursor-pointer"><input type="checkbox" checked={!!task.showChecklist} onChange={(e) => save({ showChecklist: e.target.checked })} /> Show on card</label>
          </div>
          {!details ? <Skeleton className="h-6 w-full" /> : (
            <div className="space-y-1">
              {details.checklist.map((c) => (
                <div key={c.id} draggable onDragStart={() => setDragItem(c.id)} onDragOver={(e) => e.preventDefault()} onDrop={() => dropItem(c.id)} className={clsx("flex items-center gap-2 group rounded px-1", dragItem === c.id && "opacity-50")}>
                  <GripVertical className="w-3 h-3 text-[#484f58] cursor-grab" />
                  <input type="checkbox" checked={c.done} onChange={(e) => tickItem(c.id, e.target.checked)} className="cursor-pointer" />
                  <input defaultValue={c.text} onBlur={(e) => e.target.value !== c.text && renameItem(c.id, e.target.value)} className={clsx("flex-1 bg-transparent text-body focus:outline-none", c.done ? "text-[#8b949e] line-through" : "text-[#e6edf3]")} />
                  <button title="Make it its own task" onClick={() => promoteItem(c.id)} className="opacity-0 group-hover:opacity-100 text-meta text-[#58a6ff] hover:underline cursor-pointer">Make task</button>
                  <button title="Remove" onClick={() => removeItem(c.id)} className="opacity-0 group-hover:opacity-100 cursor-pointer"><X className="w-3 h-3 text-[#8b949e]" /></button>
                </div>
              ))}
              <input value={newItem} onChange={(e) => setNewItem(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addItem()} placeholder="+ Add an item" className="w-full h-7 rounded-lg px-2.5 text-body text-[#e6edf3] focus:outline-none" style={G.input} />
            </div>
          )}
        </div>

        <div>
          <p className={field}>Attachments</p>
          {!details ? <Skeleton className="h-6 w-full" /> : (
            <div className="space-y-1.5">
              {details.attachments.map((a) => {
                const isPreview = task.previewAttachmentId === a.id || task.preview?.id === a.id;
                return (
                  <div key={a.id} className="flex items-center gap-2 group">
                    {a.kind === "link" ? <ExternalLink className="w-3.5 h-3.5 text-[#58a6ff]" /> : <FileText className="w-3.5 h-3.5 text-[#8b949e]" />}
                    <a href={a.url} target="_blank" rel="noreferrer" className="flex-1 min-w-0 truncate text-body text-[#58a6ff] hover:underline">{a.name}</a>
                    <button onClick={() => save({ previewAttachmentId: isPreview ? null : a.id })} className={clsx("text-meta flex items-center gap-0.5 cursor-pointer", isPreview ? "text-amber-300" : "text-[#8b949e] opacity-0 group-hover:opacity-100")}><Star className="w-3 h-3" /> {isPreview ? "Card preview" : "Show on card"}</button>
                    <button title="Remove" onClick={() => removeAttachment(a.id)} className="opacity-0 group-hover:opacity-100 cursor-pointer"><X className="w-3 h-3 text-[#8b949e]" /></button>
                  </div>
                );
              })}
              <div className="flex gap-2">
                <input ref={fileRef} type="file" multiple hidden onChange={(e) => { attach(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
                <button disabled={uploading} onClick={() => fileRef.current?.click()} className="h-7 px-2.5 rounded-lg text-meta font-bold text-[#e6edf3] cursor-pointer flex items-center gap-1 disabled:opacity-50" style={G.btn}><Paperclip className="w-3 h-3" /> {uploading ? "Uploading…" : "Attach files"}</button>
                <input value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addLink()} placeholder="Or paste a link (https://…)" className="flex-1 h-7 rounded-lg px-2.5 text-meta text-[#e6edf3] focus:outline-none" style={G.input} />
              </div>
              <p className="text-meta text-[#8b949e]">Files go in the project's SharePoint folder, Documents/Tasks.</p>
            </div>
          )}
        </div>

        <div>
          <p className={field}>Comments</p>
          {!details ? <Skeleton className="h-6 w-full" /> : (
            <div className="space-y-2">
              {details.comments.map((c) => (
                <div key={c.id} className="rounded-lg px-2.5 py-1.5" style={G.subtle}>
                  <p className="text-meta text-[#8b949e]"><span className="text-[#e6edf3] font-bold">{c.author}</span> · {new Date(c.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</p>
                  <p className="text-body text-[#e6edf3] whitespace-pre-wrap break-words">{c.body.split(/(@\w+)/g).map((part, i) => part.startsWith("@") ? <span key={i} className="text-[#58a6ff] font-bold">{part}</span> : part)}</p>
                </div>
              ))}
              <div className="relative">
                <textarea ref={commentRef} value={comment} onChange={(e) => onCommentChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendComment(); }} rows={2} placeholder="Add a comment. Type @ to mention someone." className="w-full rounded-lg px-2.5 py-2 pr-9 text-body text-[#e6edf3] resize-none focus:outline-none" style={G.input} />
                <button title="Send (Ctrl+Enter)" onClick={sendComment} className="absolute right-2 bottom-3 cursor-pointer"><Send className="w-4 h-4 text-[#58a6ff]" /></button>
                {mentionList.length > 0 && (
                  <div className="absolute left-2 bottom-full mb-1 rounded-lg py-1 z-10 min-w-[160px]" style={{ ...G.panel, background: "#161b22" }}>
                    {mentionList.map((m) => <button key={m.name} onClick={() => pickMention(m.name)} className="w-full text-left px-2.5 py-1 text-body text-[#e6edf3] hover:bg-white/[0.06] cursor-pointer flex items-center gap-2"><Avatars names={[m.name]} size={16} />{m.name}</button>)}
                  </div>
                )}
              </div>
              <p className="text-meta text-[#8b949e]">Comments are for E-Tech only: contractors never see them.</p>
            </div>
          )}
        </div>

        <details>
          <summary className={clsx(field, "cursor-pointer")}>Activity</summary>
          {!details ? <Skeleton className="h-6 w-full" /> : details.activity.length === 0 ? <p className="text-meta text-[#8b949e]">Nothing yet.</p> : (
            <div className="space-y-0.5 mt-1">
              {details.activity.map((a, i) => <p key={i} className="text-meta text-[#8b949e]"><span className="text-[#e6edf3]">{a.user}</span> {a.action} · {new Date(a.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</p>)}
            </div>
          )}
        </details>
      </div>
    </div>
  );
}
