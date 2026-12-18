import { useState } from "react";
import { toast } from "sonner";
import { AtSign, CheckCircle2, ExternalLink, FolderKanban, Lock, Navigation, Send, Wrench } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { goTo, projectPath, taskPath } from "../../lib/router";
import { fmtDay } from "../../lib/utils";
import { PRIORITY, todayYmd, ymd } from "../../components/tasks/taskPlanUtils";
import type { MyTasksHome as HomeData } from "../../types";
import { type HomeFilter, type Row, greetingWord, inFilter, mapsLink, nextSevenDays, plural, sameFilter } from "./homeUtils";

// EEST-032: the top of My Tasks, a technician's home: greeting, tiles, the next 7 days, today's plan,
// their projects, devices to install, their CAMS service requests and visits, and @mentions.
// Everything here is read-only except Complete and the reply box; the task list stays below.

const isPrivate = (r: Row) => r.private === true;
const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="text-label font-extrabold uppercase tracking-wide text-[#8b949e]">{children}</h2>;
// A link that opens an Operations Center address in place (and still works with a middle click).
const AppLink = ({ to, className, children, title }: { to: string; className?: string; children: React.ReactNode; title?: string }) => (
  <a href={to} title={title} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); goTo(to); }} className={className}>{children}</a>
);

export function MyTasksHome({ part, name, mine, rows, home, filter, setFilter, onComplete, onOpen }: {
  part: "top" | "today" | "side";
  name: string;
  mine: Row[]; // tasks assigned to you, and your private tasks
  rows: Row[]; // the list's rows in the current view (what the tiles and days filter)
  home: HomeData | null;
  filter: HomeFilter | null;
  setFilter: (f: HomeFilter | null) => void;
  onComplete: (r: Row) => void;
  onOpen: (r: Row) => void;
}) {
  const toggleFilter = (f: HomeFilter) => setFilter(sameFilter(filter, f) ? null : f);
  const first = name.trim().split(/\s+/)[0] || name;
  const openMine = mine.filter((r) => r.status !== "complete");
  const today = todayYmd();
  const dueToday = openMine.filter((r) => inFilter(r, { kind: "today" }));
  const overdue = openMine.filter((r) => inFilter(r, { kind: "overdue" }));
  const priorityRank = (r: Row) => PRIORITY.findIndex((p) => p.id === r.priority);
  // Tasks carry a due date, not a time, so none is timed: today's plan runs by priority, then title.
  const plan = [...dueToday].sort((a, b) => priorityRank(a) - priorityRank(b) || a.title.localeCompare(b.title));
  const tiles: { f: HomeFilter; label: string; tone?: string }[] = [
    { f: { kind: "overdue" }, label: "Overdue", tone: "text-rose-400" },
    { f: { kind: "today" }, label: "Due today" },
    { f: { kind: "week" }, label: "This week" },
    { f: { kind: "done" }, label: "Done this week", tone: "text-emerald-400" },
  ];
  const days = nextSevenDays();
  const busy = new Set(rows.filter((r) => r.status !== "complete" && r.dueDate).map((r) => r.dueDate!.slice(0, 10)));
  const place = (r: Row) => (isPrivate(r) ? null : home?.places[r.id] ?? null);
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const reply = async (m: HomeData["mentions"][number]) => {
    const body = (replies[m.id] || "").trim();
    if (!body) return;
    setSending(m.id);
    try { await API.tasks.comment(m.projectId, m.taskId, body); setReplies((r) => ({ ...r, [m.id]: "" })); toast.success("Reply posted"); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not post the reply"); }
    finally { setSending(null); }
  };
  const byProject = (home?.devicesToInstall ?? []).reduce<{ projectId: string; projectName: string; zones: { zoneName: string; count: number }[] }[]>((out, d) => {
    let p = out.find((x) => x.projectId === d.projectId);
    if (!p) { p = { projectId: d.projectId, projectName: d.projectName, zones: [] }; out.push(p); }
    p.zones.push({ zoneName: d.zoneName, count: d.count });
    return out;
  }, []);
  const installLink = (projectId: string, mineOnly: boolean) => `/install?project=${encodeURIComponent(projectId)}${mineOnly ? "&mine=1" : ""}`;

  // My Tasks lays these out (EEST-032 layout): the top full width; Today's plan above the list; the
  // side sections in the right column on wide screens, between Today's plan and the list below lg.
  if (part === "top") return (
    <div className="space-y-4" data-tour="mt-home">
      {/* 1. Greeting */}
      <p className="text-white text-[16px] font-bold">{greetingWord()}, {first}. {plural(dueToday.length, "task")} today, {overdue.length} overdue.</p>

      {/* 2. Tiles: each filters the list; again clears it. */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {tiles.map((t) => {
          const on = sameFilter(filter, t.f);
          return (
            <button key={t.label} aria-pressed={on} onClick={() => toggleFilter(t.f)} className="rounded-xl px-3 py-2.5 text-left cursor-pointer transition-colors" style={on ? { ...G.subtle, background: "rgba(59,130,246,0.18)", border: "1px solid rgba(59,130,246,0.55)" } : G.subtle}>
              <p className={clsx("text-[1.4rem] font-extrabold leading-none", t.tone ?? "text-white")}>{rows.filter((r) => inFilter(r, t.f)).length}</p>
              <p className="text-meta text-[#8b949e] mt-1">{t.label}</p>
            </button>
          );
        })}
      </div>

      {/* 3. The next 7 days: a dot where something is due; a day filters the list. */}
      <div className="grid grid-cols-7 gap-1.5">
        {days.map((d) => {
          const f: HomeFilter = { kind: "day", day: d };
          const on = sameFilter(filter, f);
          const date = new Date(`${d}T00:00:00`);
          return (
            <button key={d} aria-pressed={on} onClick={() => toggleFilter(f)} title={busy.has(d) ? "Something is due" : "Nothing due"} className="rounded-xl py-2 flex flex-col items-center cursor-pointer" style={on ? { ...G.subtle, background: "rgba(59,130,246,0.18)", border: "1px solid rgba(59,130,246,0.55)" } : G.subtle}>
              <span className="text-meta text-[#8b949e]">{d === today ? "Today" : date.toLocaleDateString("en-GB", { weekday: "short" })}</span>
              <span className="text-white font-extrabold text-[15px]">{date.getDate()}</span>
              <span className="w-1.5 h-1.5 rounded-full mt-0.5" style={{ background: busy.has(d) ? "#3b82f6" : "transparent" }} />
            </button>
          );
        })}
      </div>

    </div>
  );
  if (part === "today") return (
    <>
      {/* 4. Today's plan */}
      <section className="space-y-1.5">
        <H2>Today's plan · {plan.length}</H2>
        {plan.length === 0 ? <p className="text-meta text-[#8b949e]">Nothing due today.</p> : plan.map((r) => {
          const pl = place(r);
          return (
            <div key={`${isPrivate(r) ? "p" : "t"}:${r.id}`} className="flex items-center gap-3 px-3 py-2 rounded-xl" style={G.subtle}>
              <button onClick={() => onOpen(r)} className="flex-1 min-w-0 text-left cursor-pointer">
                <p className="text-body font-bold text-white truncate">{r.title}</p>
                <p className="text-meta text-[#8b949e] truncate">{isPrivate(r) ? <span className="inline-flex items-center gap-1"><Lock className="w-2.5 h-2.5" /> Private</span> : pl?.siteName ? `${(r as { projectName: string }).projectName} · ${pl.siteName}` : (r as { projectName: string }).projectName}</p>
              </button>
              {pl?.address && <a href={mapsLink(pl.address)} target="_blank" rel="noopener noreferrer" title={pl.address} className="h-8 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] hover:text-white flex items-center gap-1 flex-shrink-0" style={G.btn}><Navigation className="w-3 h-3" /> Directions</a>}
              <button onClick={() => onComplete(r)} className="h-8 px-2.5 rounded-lg text-meta font-bold text-white flex items-center gap-1 cursor-pointer flex-shrink-0" style={{ background: "#10b981" }}><CheckCircle2 className="w-3 h-3" /> Complete</button>
            </div>
          );
        })}
      </section>

    </>
  );
  return (
    <>
      {/* 6. Your projects */}
      {home && home.projects.length > 0 && (
        <section className="space-y-1.5">
          <H2>Your projects · {home.projects.length}</H2>
          <div className="grid md:grid-cols-2 lg:grid-cols-1 gap-2">
            {home.projects.map((p) => (
              <div key={p.id} className="rounded-xl px-3 py-2.5 space-y-1.5" style={G.subtle}>
                <div className="min-w-0"><p className="text-body font-extrabold text-white truncate">{p.name}</p><p className="text-meta text-[#8b949e] truncate">{p.client}</p></div>
                {p.devices > 0 ? (
                  <div>
                    <div className="flex justify-between text-meta"><span className="text-[#c9d1d9]">{Math.round((p.installed / p.devices) * 100)}% of your devices installed</span><span className="text-[#8b949e]">{p.installed}/{p.devices}</span></div>
                    <div className="h-1.5 rounded-full mt-1" style={{ background: "rgba(255,255,255,0.07)" }}><div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round((p.installed / p.devices) * 100)}%` }} /></div>
                  </div>
                ) : <p className="text-meta text-[#8b949e]">No devices assigned to you</p>}
                <p className="text-meta text-[#8b949e]">{plural(p.openTasks, "open task")} · {p.nextDue ? `next due ${fmtDay(p.nextDue)}` : "no due dates"} · Lead: {p.lead || "not set"}</p>
                <div className="flex gap-1.5">
                  <AppLink to={projectPath(p.id)} className="h-7 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] hover:text-white flex items-center gap-1" ><FolderKanban className="w-3 h-3" /> Project</AppLink>
                  <AppLink to={installLink(p.id, false)} className="h-7 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] hover:text-white flex items-center gap-1"><Wrench className="w-3 h-3" /> Installation</AppLink>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 7. Devices to install */}
      {byProject.length > 0 && (
        <section className="space-y-1.5">
          <H2>Devices to install · {byProject.reduce((n, p) => n + p.zones.reduce((m, z) => m + z.count, 0), 0)}</H2>
          {byProject.map((p) => (
            <AppLink key={p.projectId} to={installLink(p.projectId, true)} title="Open the Install Tracker with only your devices" className="block px-3 py-2 rounded-xl hover:bg-white/[0.03]">
              <span className="text-body font-bold text-white">{p.projectName}</span>
              <span className="block text-meta text-[#8b949e]">{p.zones.map((z) => `${z.zoneName}: ${z.count}`).join(" · ")}</span>
            </AppLink>
          ))}
        </section>
      )}

      {/* INT-13: Waiting on others: your devices blocked by an open constraint */}
      {home && (home.waitingOnOthers?.length ?? 0) > 0 && (
        <section className="space-y-1.5">
          <H2>Waiting on others · {home.waitingOnOthers!.reduce((n, w) => n + w.devices, 0)}</H2>
          {home.waitingOnOthers!.map((w) => (
            <AppLink key={w.constraintId} to={installLink(w.projectId, true)} title="Open the Install Tracker with only your devices" className="block px-3 py-2 rounded-xl hover:bg-white/[0.03]">
              <span className="text-body font-bold text-white">{w.title}</span>
              <span className="block text-meta text-[#8b949e]">{w.projectName}{w.siteName ? ` · ${w.siteName}` : ""} · {w.devices} of your device{w.devices === 1 ? "" : "s"} · needed from {w.neededFrom === "client" ? "the client" : w.neededFrom === "etech" ? "E-Tech" : "a contractor"}{w.neededBy ? ` by ${fmtDay(w.neededBy)}` : ""}{w.status === "arranged" ? " · arranged" : ""}</span>
            </AppLink>
          ))}
        </section>
      )}

      {/* 8. Your CAMS service requests (read only) and maintenance visits */}
      {home && (home.serviceRequests.length > 0 || home.visits.length > 0) && (
        <section className="space-y-1.5">
          <H2>Your CAMS service requests</H2>
          <p className="text-meta text-[#8b949e]">Service requests are managed in CAMS; this list is read only.</p>
          {home.serviceRequests.map((s) => (
            <div key={s.taskId} className="flex items-center gap-3 px-3 py-2 rounded-xl" style={G.subtle}>
              <div className="flex-1 min-w-0">
                <p className="text-body font-bold text-white truncate">{s.srCode}{s.clientCode ? ` · ${s.clientCode}` : ""}</p>
                <p className="text-meta text-[#8b949e] truncate">{s.status ? `CAMS status: ${s.status}` : "No CAMS status yet"}</p>
              </div>
              {s.url && <a href={s.url} target="_blank" rel="noopener noreferrer" className="h-8 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] hover:text-white flex items-center gap-1 flex-shrink-0" style={G.btn}><ExternalLink className="w-3 h-3" /> Open in CAMS</a>}
            </div>
          ))}
          {home.visits.length > 0 && <p className="text-meta font-bold text-[#c9d1d9] pt-1">Your next maintenance visits</p>}
          {home.visits.map((v) => (
            <AppLink key={v.taskId} to={taskPath(v.projectId, v.taskId)} className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/[0.03]">
              <span className="flex-1 min-w-0 text-body text-white truncate">{v.title}</span>
              <span className="text-meta text-[#8b949e] whitespace-nowrap">{v.dueDate ? fmtDay(v.dueDate) : "No date"}</span>
            </AppLink>
          ))}
        </section>
      )}

      {/* 9. Mentions */}
      {home && home.mentions.length > 0 && (
        <section className="space-y-1.5">
          <H2>Mentions · {home.mentions.length}</H2>
          {home.mentions.map((m) => (
            <div key={m.id} className="px-3 py-2 rounded-xl space-y-1.5" style={G.subtle}>
              <AppLink to={taskPath(m.projectId, m.taskId)} className="block">
                <p className="text-meta text-[#8b949e]"><AtSign className="w-3 h-3 inline -mt-0.5" /> {m.author || "Someone"} on <span className="text-white font-bold">{m.taskTitle}</span> · {m.projectName} · {fmtDay(ymd(new Date(m.createdAt)))}</p>
                <p className="text-body text-[#e6edf3] line-clamp-3 whitespace-pre-wrap">{m.body}</p>
              </AppLink>
              <div className="flex gap-1.5">
                <input value={replies[m.id] || ""} onChange={(e) => setReplies((r) => ({ ...r, [m.id]: e.target.value }))} onKeyDown={(e) => e.key === "Enter" && reply(m)} placeholder="Reply…" className="flex-1 h-8 rounded-lg px-2.5 text-meta text-[#e6edf3] focus:outline-none" style={G.input} />
                <button disabled={sending === m.id || !(replies[m.id] || "").trim()} onClick={() => reply(m)} className="h-8 px-2.5 rounded-lg text-meta font-bold text-white flex items-center gap-1 cursor-pointer disabled:opacity-50" style={{ background: "#3b82f6" }}><Send className="w-3 h-3" /> Reply</button>
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
