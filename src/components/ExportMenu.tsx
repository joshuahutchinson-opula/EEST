import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, CloudUpload, Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { API, downloadBlob } from "../api";
import { G } from "../lib/constants";
import type { ExportInfo } from "../types";

// Exports (F29). The list comes from the server, already filtered to what this person may run.
let listing: Promise<{ sharePoint: boolean; exports: ExportInfo[] }> | null = null;
export function useExports() {
  const [data, setData] = useState<{ sharePoint: boolean; exports: ExportInfo[] } | null>(null);
  useEffect(() => {
    listing ??= API.exports.list().catch((e) => { listing = null; throw e; });
    listing.then(setData).catch(() => setData({ sharePoint: false, exports: [] }));
  }, []);
  return data;
}

const isoDay = (d: Date) => d.toLocaleDateString("en-CA");
const defaultRange = (key: string) => key === "schedule"
  ? { from: isoDay(new Date()), to: isoDay(new Date(Date.now() + 14 * 864e5)) }
  : { from: isoDay(new Date(Date.now() - 30 * 864e5)), to: isoDay(new Date()) };

// One export: name, date range if it takes one, Download and (with SharePoint) Save to SharePoint.
export function ExportRow({ exp, projectId, sharePoint, disabled }: { exp: ExportInfo; projectId?: string; sharePoint: boolean; disabled?: boolean }) {
  const [range, setRange] = useState(() => defaultRange(exp.key));
  const [busy, setBusy] = useState<"download" | "save" | null>(null);
  const params = { projectId, ...(exp.range ? range : {}) };
  const download = async () => {
    setBusy("download");
    try { const { blob, filename } = await API.exports.download(exp.key, params); downloadBlob(blob, filename); }
    catch { toast.error(`Couldn't build ${exp.label}`); } finally { setBusy(null); }
  };
  const save = async () => {
    setBusy("save");
    try { const r = await API.exports.save(exp.key, params); toast.success(`Saved ${r.filename} to SharePoint`, { action: { label: "Open", onClick: () => window.open(r.webUrl, "_blank") } }); }
    catch { toast.error("Couldn't save to SharePoint"); } finally { setBusy(null); }
  };
  const Icon = exp.format === "pdf" ? FileText : FileSpreadsheet;
  const btn = "h-7 px-2 rounded-lg text-[12px] font-bold cursor-pointer flex items-center gap-1 disabled:opacity-40 text-[#e6edf3]";
  return (
    <div className="px-3 py-2.5 space-y-1.5">
      <div className="flex items-start gap-2">
        <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: exp.format === "pdf" ? "#f87171" : "#34d399" }} />
        <div className="min-w-0 flex-1">
          <p className="text-white text-[13px] font-bold">{exp.label} <span className="text-[#8b949e] text-[11px] font-normal uppercase">{exp.format === "xlsx" ? "Excel" : "PDF"}</span></p>
          <p className="text-[#8b949e] text-[12px]">{exp.description}</p>
        </div>
      </div>
      {exp.range && (
        <div className="flex items-center gap-1.5 pl-6 text-[12px] text-[#8b949e]">
          <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className="h-7 rounded-lg px-1.5 text-[12px] text-[#e6edf3]" style={{ ...G.input, colorScheme: "dark" }} aria-label="From" />
          to
          <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className="h-7 rounded-lg px-1.5 text-[12px] text-[#e6edf3]" style={{ ...G.input, colorScheme: "dark" }} aria-label="To" />
        </div>
      )}
      <div className="flex items-center gap-1.5 pl-6">
        <button onClick={download} disabled={!!busy || disabled} className={btn} style={G.btn}>{busy === "download" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />} Download</button>
        {sharePoint && <button onClick={save} disabled={!!busy || disabled} className={btn} style={G.btn}>{busy === "save" ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudUpload className="w-3 h-3" />} Save to SharePoint</button>}
      </div>
    </div>
  );
}

// The Export button where a list lives: the exports named in `keys` that this person may run.
export function ExportMenu({ keys, projectId, align = "right" }: { keys: string[]; projectId?: string; align?: "left" | "right" }) {
  const data = useExports();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const items = (data?.exports ?? []).filter((e) => keys.includes(e.key)).sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
  if (!data || items.length === 0) return null;
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-white text-[13px] font-bold cursor-pointer" style={G.btn} aria-expanded={open}>
        <Download className="w-3.5 h-3.5" /> Export <ChevronDown className="w-3 h-3" />
      </button>
      {open && (
        <div className={`absolute z-40 mt-1 w-[min(340px,calc(100vw-24px))] rounded-xl overflow-hidden divide-y divide-white/[0.06] ${align === "right" ? "right-0" : "left-0"}`} style={{ ...G.card, background: "#161b22" }}>
          {items.map((e) => <ExportRow key={e.key} exp={e} projectId={projectId} sharePoint={data.sharePoint} />)}
        </div>
      )}
    </div>
  );
}
