import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FileDown, Loader2, Upload, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { downloadCSV } from "../../lib/utils";
import type { InventoryBatchAction, InventoryImportCheck, InventoryItem, ItemLocation, Project } from "../../types";
import { itemTitle, whereLabel } from "./shared";
import { LocationPicker, STORAGE_UNIT, locationProblem } from "./LocationPicker";
import { buildFileName } from "../../lib/fileNames";

const errMsg = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;
const inputCls = "mt-1 w-full h-9 rounded-lg px-3 text-body text-ink";
const labelCls = "block text-muted text-meta font-bold";

function Shell({ title, onClose, children, width = 560 }: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-4" style={{ ...G.liquidGlass, maxWidth: width, background: "rgba(var(--panel),0.94)" }}>
        <div className="flex items-center justify-between">
          <h3 className="text-ink text-[17px] font-extrabold">{title}</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
        </div>
        {children}
      </motion.div>
    </div>
  );
}

// Several items at once (EEST-009): Assign to project (admins), Return to storage, or Report a
// problem. Counted stock asks for a quantity each; returning counted stock asks which project it
// comes back from (if it's assigned to one).
export function BatchActionModal({ action, items, fixedProjectId, onClose, onDone }: { action: InventoryBatchAction; items: InventoryItem[]; fixedProjectId?: string; onClose: () => void; onDone: () => void }) {
  const [projectId, setProjectId] = useState(fixedProjectId ?? "");
  const [notes, setNotes] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const counted = items.filter((i) => i.kind === "bulk");
  // Projects the counted stock can come back from.
  const fromProjects = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of counted) for (const p of i.projects ?? []) if (p.reserved > 0) m.set(p.projectId, p.projectName);
    return [...m.entries()];
  }, [counted]);
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(counted.map((i) => [i.id, "1"])));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (action === "reserve" && !fixedProjectId) API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project"))).catch(() => {}); }, [action, fixedProjectId]);

  // EEST-057: Return to storage and Move take a location (Storage unit unless changed).
  const [location, setLocation] = useState<ItemLocation>(STORAGE_UNIT);
  const withLocation = action === "check_in" || action === "move";
  const label = action === "reserve" ? "Assign to project" : action === "check_in" ? "Return to storage" : action === "move" ? "Move" : "Report a problem";
  const submit = async () => {
    if (action === "reserve" && !projectId) { toast.error("Pick the project"); return; }
    const problem = withLocation ? locationProblem(location) : null;
    if (problem) { toast.error(problem); return; }
    if (action === "mark_defective" && !notes.trim()) { toast.error("Say what's wrong"); return; }
    setBusy(true);
    try {
      await API.inventory.batchAction({
        action,
        projectId: projectId || undefined,
        notes: notes.trim() || undefined,
        location: withLocation ? location : undefined,
        items: items.map((i) => (i.kind === "bulk" && action !== "move" ? { id: i.id, quantity: Number(qty[i.id]) || 0 } : { id: i.id })),
      });
      toast.success(`${label}: ${items.length} item${items.length === 1 ? "" : "s"}`);
      onDone();
    } catch (err) { toast.error(errMsg(err, `Failed: ${label.toLowerCase()}`)); setBusy(false); }
  };
  const available = (i: InventoryItem) => {
    if (action === "move") return `Now: ${whereLabel(i)}${i.kind === "bulk" ? ` · all ${i.quantityOnHand} on the shelf` : ""}`;
    if (i.kind === "unit") return i.serialNumber || "No serial number";
    if (action === "check_in" && projectId) return `${(i.projects ?? []).find((p) => p.projectId === projectId)?.reserved ?? 0} assigned to that project`;
    return `${i.quantityOnHand} on the shelf`;
  };

  return (
    <Shell title={`${label}: ${items.length} item${items.length === 1 ? "" : "s"}`} onClose={onClose}>
      <div className="grid grid-cols-1 gap-3">
        {action === "reserve" && !fixedProjectId && (
          <label className={labelCls}>Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${inputCls} cursor-pointer`} style={{ ...G.input, background: "var(--color-canvas)" }}>
              <option value="">Pick a project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.client}</option>)}
            </select>
          </label>
        )}
        {action === "check_in" && fromProjects.length > 0 && (
          <label className={labelCls}>Counted stock comes back from
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${inputCls} cursor-pointer`} style={{ ...G.input, background: "var(--color-canvas)" }}>
              <option value="">No project (extra stock)</option>
              {fromProjects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        )}
        {withLocation && <LocationPicker value={location} onChange={setLocation} label={action === "move" ? "Move to" : "Return to"} />}
        <label className={labelCls}>{action === "mark_defective" ? "What's wrong?" : "Note (optional)"}
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={action === "mark_defective" ? "e.g. Cracked housing, no video" : ""} className={inputCls} style={G.input} />
        </label>
      </div>
      <div className="rounded-xl max-h-64 overflow-y-auto" style={G.subtle}>
        {items.map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-3 px-3 py-2" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
            <div className="min-w-0"><p className="text-ink text-body font-bold truncate">{itemTitle(i)}</p><p className="text-muted text-meta truncate">{available(i)}</p></div>
            {i.kind === "bulk" && action !== "move" && <input type="number" min={1} value={qty[i.id] ?? ""} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} className="w-20 h-8 rounded-lg px-2 text-body text-ink text-right" style={G.input} aria-label={`Quantity of ${itemTitle(i)}`} />}
          </div>
        ))}
      </div>
      <p className="text-muted text-meta">All or nothing: if any item can't be changed, nothing changes.</p>
      <div className="flex gap-2">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={submit} disabled={busy} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5" style={{ background: action === "mark_defective" ? "var(--color-solid-red)" : "var(--color-solid-blue)" }}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{label}</button>
      </div>
    </Shell>
  );
}

// The CSV export's columns (InventoryPage); the template and the import use the same ones. Files
// exported before EEST-009 also had Kind and Holder: still accepted (Kind decides when present).
const OLD_CSV_COLUMNS = ["Kind", "Holder"];
export const INVENTORY_CSV_COLUMNS = ["Name", "Manufacturer", "Model", "Category", "Part number", "Size/spec", "Serial", "MAC", "Quantity", "Low-stock level", "Status", "Location", "Storage spot", "Project", "Supplier", "Purchase date", "Warranty expiry", "Purchase cost"];

// A small CSV parser: quoted fields, doubled quotes, commas and newlines inside quotes.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

// CSV import (admin): download the template, upload a file, see every row with its errors, then
// import the rows without errors. Nothing is saved until "Import n rows".
export function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [checks, setChecks] = useState<InventoryImportCheck[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const okCount = useMemo(() => (checks ?? []).filter((c) => c.errors.length === 0).length, [checks]);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setFileName(file.name); setChecks(null);
    const [header, ...body] = parseCsv(await file.text());
    if (!header || body.length === 0) { toast.error("The file has no rows"); setRows([]); return; }
    const cols = header.map((h) => h.trim());
    const unknown = cols.filter((c) => c && !INVENTORY_CSV_COLUMNS.includes(c) && !OLD_CSV_COLUMNS.includes(c));
    if (unknown.length) toast.warning(`Ignoring unknown columns: ${unknown.join(", ")}`);
    const parsed = body.map((r) => Object.fromEntries(cols.map((c, i) => [c, (r[i] ?? "").trim()])));
    setRows(parsed);
    setBusy(true);
    try { setChecks((await API.inventory.importRows(parsed, false)).rows); }
    catch (err) { toast.error(errMsg(err, "Failed to check the file")); }
    finally { setBusy(false); }
  };
  const doImport = async () => {
    setBusy(true);
    try {
      const r = await API.inventory.importRows(rows, true);
      toast.success(`Imported ${r.imported} row${r.imported === 1 ? "" : "s"}`);
      onImported();
    } catch (err) { toast.error(errMsg(err, "Import failed")); setBusy(false); }
  };

  return (
    <Shell title="Import inventory from CSV" onClose={onClose} width={720}>
      <p className="text-muted text-body">Use the template (the same columns as Export CSV). Each row is logged as received. A row with a serial number is one item tracked by its serial; a row without is counted by its quantity. Status and Project are ignored: everything arrives in storage.</p>
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={() => downloadCSV(buildFileName({ what: "Inventory import template", date: null, ext: "csv" }), [INVENTORY_CSV_COLUMNS])} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-fg-2 hover:text-ink text-body font-bold cursor-pointer" style={G.btn}><FileDown className="w-3.5 h-3.5" /> Download template</button>
        <label className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-on-solid text-body font-bold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}><Upload className="w-3.5 h-3.5" /> {fileName ? "Choose another file" : "Upload CSV"}<input type="file" accept=".csv,text/csv" className="hidden" onChange={onFile} /></label>
        {fileName && <span className="text-muted text-meta truncate">{fileName}</span>}
        {busy && <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />}
      </div>
      {checks && (
        <>
          <p className="text-body"><span className="text-emerald-400 font-bold">{okCount} ready</span>{checks.length - okCount > 0 && <span className="text-rose-400 font-bold"> · {checks.length - okCount} with errors (skipped)</span>}</p>
          <div className="rounded-xl max-h-[45vh] overflow-y-auto" style={G.subtle}>
            {checks.map((c) => (
              <div key={c.index} className="flex items-start gap-2 px-3 py-2" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
                {c.errors.length ? <AlertTriangle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0 mt-0.5" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0 mt-0.5" />}
                <div className="min-w-0 flex-1">
                  <p className="text-ink text-body font-bold truncate"><span className="text-muted font-normal">Row {c.index + 2} · </span>{c.name || "(no name)"} <span className="text-muted font-normal">{rows[c.index]?.Serial ? `· S/N ${rows[c.index].Serial}` : `· qty ${rows[c.index]?.Quantity || 0}`}</span></p>
                  {c.errors.map((e, i) => <p key={i} className="text-rose-400 text-meta">{e}</p>)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="flex gap-2">
        <button onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
        <button onClick={doImport} disabled={busy || okCount === 0} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-40" style={{ background: "var(--color-solid-emerald)" }}>Import {okCount} row{okCount === 1 ? "" : "s"}</button>
      </div>
    </Shell>
  );
}
