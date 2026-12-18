import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Paperclip, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../api";
import { G } from "../lib/constants";
import { isTechRole, useRole } from "../lib/contexts";
import { fmtDay } from "../lib/utils";
import type { ConstraintNeededFrom, InstallZone, ProjectConstraint } from "../types";

// Constraints, "Needs from client" (INT-13): what a project is waiting on, e.g. "Manlift required at
// Main Warehouse by Jan 12". Raised on the project page and on Installation by admins and techs;
// only an admin can show one to the client (a tech's stays internal until an admin shows it). Open,
// Arranged (the client marked it arranged in CAMS) or Resolved (staff).

export const NEEDED_FROM_LABEL: Record<ConstraintNeededFrom, string> = { client: "Client", etech: "E-Tech", contractor: "Contractor" };
const STATUS_STYLE: Record<ProjectConstraint["status"], { label: string; cls: string }> = {
  open: { label: "Open", cls: "bg-amber-500/15 text-amber-300" },
  arranged: { label: "Arranged", cls: "bg-sky-500/15 text-sky-300" },
  resolved: { label: "Resolved", cls: "bg-emerald-500/15 text-emerald-300" },
};
const chip = "text-label font-extrabold px-1.5 py-0.5 rounded-full whitespace-nowrap";

// The add/edit form.
export function ConstraintForm({ projectId, existing, onClose, onSaved }: {
  projectId: string; existing?: ProjectConstraint; onClose: () => void; onSaved: (c: ProjectConstraint) => void;
}) {
  const tech = isTechRole(useRole());
  const [title, setTitle] = useState(existing?.title ?? "");
  const [details, setDetails] = useState(existing?.details ?? "");
  const [neededFrom, setNeededFrom] = useState<ConstraintNeededFrom>(existing?.neededFrom ?? "client");
  const [siteId, setSiteId] = useState(existing?.siteId ?? "");
  const [neededBy, setNeededBy] = useState(existing?.neededBy ?? "");
  const [blocks, setBlocks] = useState<"none" | "site" | "devices">(existing?.blocksSite ? "site" : existing?.deviceIds.length ? "devices" : "none");
  const [deviceIds, setDeviceIds] = useState<string[]>(existing?.deviceIds ?? []);
  // On by default for a client constraint (admins); a tech's is always internal.
  const [show, setShow] = useState<boolean | null>(existing ? existing.showToClient : null);
  const showValue = tech ? (existing?.showToClient ?? false) : show ?? neededFrom === "client";
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const [zones, setZones] = useState<InstallZone[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    API.install.clientSites(projectId).then(setSites).catch(() => setSites([]));
    API.install.zones().then((z) => setZones(z.filter((x) => x.projectId === projectId))).catch(() => setZones([]));
  }, [projectId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Devices to pick from: the chosen site's, or every device on the project.
  const pickable = zones.filter((z) => !siteId || z.siteId === siteId);
  const save = async () => {
    if (!title.trim()) return toast.error("Give the constraint a title");
    if (blocks === "site" && !siteId) return toast.error("Pick the site it blocks");
    setSaving(true);
    const data = {
      title: title.trim(), details: details.trim(), neededFrom, siteId: siteId || null, neededBy: neededBy || null,
      blocksSite: blocks === "site", deviceIds: blocks === "devices" ? deviceIds : [], ...(tech ? {} : { showToClient: showValue }),
    };
    try {
      const saved = existing ? await API.constraints.update(existing.id, data) : await API.constraints.create(projectId, data);
      toast.success(existing ? "Constraint updated" : "Constraint added");
      onSaved(saved);
    } catch (err) {
      toast.error((err as Error).message || "Couldn't save the constraint");
    } finally {
      setSaving(false);
    }
  };
  const input = "mt-1 w-full h-9 rounded-lg px-3 text-body text-white";
  const selectStyle = { ...G.input, background: "#0d1117", colorScheme: "dark" as const };
  const label = "text-[#8b949e] text-meta font-bold";
  // Into <body>: a card's backdrop blur would otherwise hold the fixed overlay inside the card.
  return createPortal(
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={existing ? "Edit constraint" : "Add a constraint"}
        className="relative z-10 w-full max-w-[520px] max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-3" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-white text-[16px] font-extrabold">{existing ? "Edit constraint" : "Add a constraint"}</h3><p className="text-[#8b949e] text-meta">Something this project is waiting on.</p></div>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        <label className="block"><span className={label}>Title</span><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Manlift required" className={input} style={G.input} /></label>
        <label className="block"><span className={label}>Details</span><textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} maxLength={4000} placeholder="What's needed, where and why" className="mt-1 w-full rounded-lg px-3 py-2 text-body text-white resize-none" style={G.input} /></label>
        <div>
          <span className={label}>Needed from</span>
          <div className="mt-1 grid grid-cols-3 gap-1.5">
            {(Object.keys(NEEDED_FROM_LABEL) as ConstraintNeededFrom[]).map((k) => (
              <button key={k} type="button" onClick={() => setNeededFrom(k)} className={clsx("h-9 rounded-lg text-body font-bold cursor-pointer", neededFrom === k ? "text-white bg-blue-500/25 ring-1 ring-blue-400/50" : "text-[#c9d1d9]")} style={neededFrom === k ? undefined : G.btn}>{NEEDED_FROM_LABEL[k]}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className={label}>Site (optional)</span>
            <select value={siteId} onChange={(e) => { setSiteId(e.target.value); setDeviceIds([]); }} className={input} style={selectStyle}>
              <option value="">No particular site</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="block"><span className={label}>Needed by (optional)</span><input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} className={input} style={{ ...G.input, colorScheme: "dark" }} /></label>
        </div>
        <div>
          <span className={label}>What it blocks</span>
          <div className="mt-1 flex flex-wrap gap-3 text-body text-[#c9d1d9]">
            <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" checked={blocks === "none"} onChange={() => setBlocks("none")} /> Nothing specific</label>
            <label className={clsx("flex items-center gap-1.5", siteId ? "cursor-pointer" : "opacity-50")} title={siteId ? undefined : "Pick a site first"}><input type="radio" disabled={!siteId} checked={blocks === "site"} onChange={() => setBlocks("site")} /> The whole site</label>
            <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" checked={blocks === "devices"} onChange={() => setBlocks("devices")} /> Some devices</label>
          </div>
          {blocks === "devices" && (
            <div className="mt-2 max-h-44 overflow-y-auto rounded-lg p-2 space-y-2" style={G.subtle}>
              {pickable.every((z) => z.devices.length === 0) && <p className="text-meta text-[#8b949e]">No devices {siteId ? "at this site" : "on this project"} yet.</p>}
              {pickable.filter((z) => z.devices.length).map((z) => (
                <div key={z.id}>
                  <p className="text-label font-extrabold uppercase tracking-widest text-[#8b949e]">{z.name}</p>
                  {z.devices.map((d) => (
                    <label key={d.id} className="flex items-center gap-2 py-0.5 text-body text-[#c9d1d9] cursor-pointer">
                      <input type="checkbox" checked={deviceIds.includes(d.id)} onChange={() => setDeviceIds((ids) => (ids.includes(d.id) ? ids.filter((x) => x !== d.id) : [...ids, d.id]))} />
                      <span className="truncate">{d.name}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
        <label className={clsx("flex items-start gap-2 rounded-lg p-2.5 text-body", tech ? "opacity-70" : "cursor-pointer")} style={G.subtle}>
          <input type="checkbox" disabled={tech} checked={showValue} onChange={(e) => setShow(e.target.checked)} className="mt-0.5" />
          <span><span className="text-white font-bold">Show to client</span><span className="block text-meta text-[#8b949e]">{tech ? "Only an admin can show a constraint to the client. Yours stays internal until an admin shows it." : "The client sees it in CAMS; a client constraint is emailed to them when shown and 3 days before it's needed."}</span></span>
        </label>
        <div className="flex gap-2 pt-1">
          <button onClick={save} disabled={saving} className="flex-1 h-10 rounded-xl text-white text-body font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "#3b82f6" }}>{saving ? "Saving…" : existing ? "Save" : "Add constraint"}</button>
          <button onClick={onClose} className="h-10 px-4 rounded-xl text-[#c9d1d9] text-body font-bold cursor-pointer" style={G.btn}>Cancel</button>
        </div>
      </motion.div>
    </div>,
    document.body
  );
}

// One constraint's row: what, who it's needed from, site, date, what it blocks, the client's answer,
// and the actions (Edit, Resolve/Reopen, Show to client for admins).
function ConstraintRow({ c, onChange, onEdit }: { c: ProjectConstraint; onChange: (c: ProjectConstraint) => void; onEdit: () => void }) {
  const tech = isTechRole(useRole());
  const [busy, setBusy] = useState(false);
  const act = async (data: Parameters<typeof API.constraints.update>[1], done: string) => {
    setBusy(true);
    try { onChange(await API.constraints.update(c.id, data)); toast.success(done); }
    catch (err) { toast.error((err as Error).message || "Couldn't update it"); }
    finally { setBusy(false); }
  };
  const st = STATUS_STYLE[c.status];
  const blocked = c.blockedDeviceIds.length;
  return (
    <div className="rounded-xl px-3 py-2.5 space-y-1.5" style={{ ...G.subtle, ...(c.status === "open" ? { borderColor: "rgba(245,158,11,0.35)" } : {}) }}>
      <div className="flex items-start gap-2 flex-wrap">
        <p className={clsx("flex-1 min-w-[10rem] text-body font-extrabold", c.status === "resolved" ? "text-[#8b949e] line-through" : "text-white")}>{c.title}</p>
        <span className={clsx(chip, st.cls)}>{st.label}</span>
        <span className={clsx(chip, "bg-white/[0.07] text-[#c9d1d9]")}>From {NEEDED_FROM_LABEL[c.neededFrom]}</span>
        <span className={clsx(chip, c.showToClient ? "bg-blue-500/15 text-blue-300" : "bg-white/[0.05] text-[#8b949e]")}>{c.showToClient ? "Shown to client" : "Internal"}</span>
      </div>
      <p className="text-meta text-[#8b949e]">{[c.siteName, c.neededBy ? `needed by ${fmtDay(c.neededBy)}` : null, c.blocksSite ? `blocks the whole site (${blocked} device${blocked === 1 ? "" : "s"})` : blocked ? `blocks ${blocked} device${blocked === 1 ? "" : "s"}` : null, c.createdBy ? `raised by ${c.createdBy}` : null].filter(Boolean).join(" · ")}</p>
      {c.details && <p className="text-body text-[#c9d1d9] whitespace-pre-wrap">{c.details}</p>}
      {c.status === "arranged" && (
        <p className="text-meta text-sky-300">Arranged by {c.arrangedBy || "the client"}{c.arrangedAt ? ` on ${fmtDay(c.arrangedAt.slice(0, 10))}` : ""}{c.arrangedDate ? ` for ${fmtDay(c.arrangedDate)}` : ""}{c.arrangedNote ? `: ${c.arrangedNote}` : ""}</p>
      )}
      {(c.files || []).length > 0 && <div className="flex flex-wrap gap-2">{c.files!.map((f) => <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" className="text-meta text-blue-300 hover:underline inline-flex items-center gap-1"><Paperclip className="w-3 h-3" /> {f.filename}</a>)}</div>}
      {c.status === "resolved" && c.resolvedBy && <p className="text-meta text-[#8b949e]">Resolved by {c.resolvedBy}{c.resolvedAt ? ` on ${fmtDay(c.resolvedAt.slice(0, 10))}` : ""}</p>}
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        {c.status !== "resolved" && <button disabled={busy} onClick={() => act({ status: "resolved" }, "Resolved")} className="h-8 px-2.5 rounded-lg text-meta font-bold text-white flex items-center gap-1 cursor-pointer disabled:opacity-50" style={{ background: "#10b981" }}><CheckCircle2 className="w-3 h-3" /> Resolve</button>}
        {c.status === "resolved" && <button disabled={busy} onClick={() => act({ status: "open" }, "Reopened")} className="h-8 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] flex items-center gap-1 cursor-pointer disabled:opacity-50" style={G.btn}><RotateCcw className="w-3 h-3" /> Reopen</button>}
        <button disabled={busy} onClick={onEdit} className="h-8 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] flex items-center gap-1 cursor-pointer disabled:opacity-50" style={G.btn}><Pencil className="w-3 h-3" /> Edit</button>
        {!tech && c.status !== "resolved" && (
          <button disabled={busy} onClick={() => act({ showToClient: !c.showToClient }, c.showToClient ? "Now internal" : "Shown to the client")} className="h-8 px-2.5 rounded-lg text-meta font-bold text-[#c9d1d9] flex items-center gap-1 cursor-pointer disabled:opacity-50" style={G.btn}>
            {c.showToClient ? <><EyeOff className="w-3 h-3" /> Make internal</> : <><Eye className="w-3 h-3" /> Show to client</>}
          </button>
        )}
      </div>
    </div>
  );
}

// The project's constraints: on the project page (a card) and inside a project on Installation.
export function ConstraintsPanel({ projectId, onChanged, compact }: { projectId: string; onChanged?: () => void; compact?: boolean }) {
  const [list, setList] = useState<ProjectConstraint[] | null>(null);
  const [form, setForm] = useState<{ existing?: ProjectConstraint } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  useEffect(() => { API.constraints.list(projectId).then(setList).catch(() => setList([])); }, [projectId]);
  const saved = (c: ProjectConstraint) => { setList((l) => (l?.some((x) => x.id === c.id) ? l.map((x) => (x.id === c.id ? c : x)) : [c, ...(l || [])])); onChanged?.(); };
  const active = useMemo(() => (list || []).filter((c) => c.status !== "resolved"), [list]);
  const resolved = useMemo(() => (list || []).filter((c) => c.status === "resolved"), [list]);
  return (
    <div className={clsx(compact ? "px-3 md:px-4 py-3 space-y-2" : "rounded-2xl p-4 md:p-5 space-y-3")} style={compact ? { borderTop: "1px solid rgba(255,255,255,0.06)", background: "rgba(245,158,11,0.03)" } : G.card}>
      <div className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-400" />
        <h3 className={clsx("flex-1 text-white font-extrabold", compact ? "text-body" : "text-[15px] md:text-[16px]")}>Constraints{active.length ? ` · ${active.length} open` : ""}</h3>
        <button onClick={() => setForm({})} className="h-8 px-2.5 rounded-lg text-meta font-bold text-white flex items-center gap-1 cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add constraint</button>
      </div>
      {list === null ? <p className="text-meta text-[#8b949e]">Loading…</p> : list.length === 0 ? (
        <p className="text-meta text-[#8b949e]">Nothing is blocking this project. Add a constraint when work is waiting on the client, E-Tech or a contractor, e.g. "Manlift required at Main Warehouse".</p>
      ) : (
        <>
          {active.map((c) => <ConstraintRow key={c.id} c={c} onChange={saved} onEdit={() => setForm({ existing: c })} />)}
          {active.length === 0 && <p className="text-meta text-[#8b949e]">No open constraints.</p>}
          {resolved.length > 0 && <button onClick={() => setShowResolved((v) => !v)} className="text-meta font-bold text-[#8b949e] hover:text-white cursor-pointer">{showResolved ? "Hide" : "Show"} {resolved.length} resolved</button>}
          {showResolved && resolved.map((c) => <ConstraintRow key={c.id} c={c} onChange={saved} onEdit={() => setForm({ existing: c })} />)}
        </>
      )}
      {form && <ConstraintForm projectId={projectId} existing={form.existing} onClose={() => setForm(null)} onSaved={(c) => { saved(c); setForm(null); }} />}
    </div>
  );
}
