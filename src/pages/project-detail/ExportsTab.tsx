import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CloudUpload, Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { API, downloadBlob } from "../../api";
import { G } from "../../lib/constants";
import type { ExportInfo } from "../../types";
import { themed } from "../../lib/contrast";

// Project exports (F35). The server applies the role rules: technicians get the same files without
// money, sales or client contacts. Save to SharePoint goes to the project's Reports folder.
let listing: Promise<{ sharePoint: boolean; exports: ExportInfo[] }> | null = null;
function useExports() {
  const [data, setData] = useState<{ sharePoint: boolean; exports: ExportInfo[] } | null>(null);
  useEffect(() => {
    listing ??= API.exports.list().catch((e) => { listing = null; throw e; });
    listing.then(setData).catch(() => setData({ sharePoint: false, exports: [] }));
  }, []);
  return data;
}

const btn = "h-8 px-2.5 rounded-lg text-meta font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-40 text-fg hover:bg-ink/[0.08]";

function Row({ icon: Icon, color, label, format, description, children }: { icon: typeof FileText; color: string; label: string; format: string; description: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: themed(color) }} />
        <div className="min-w-0">
          <p className="text-ink text-[14px] font-bold">{label} <span className="text-muted text-label font-extrabold uppercase ml-1">{format}</span></p>
          <p className="text-muted text-meta">{description}</p>
        </div>
      </div>
      <div className="flex items-center gap-1.5 pl-6 sm:pl-0 flex-shrink-0">{children}</div>
    </div>
  );
}

function ExportRow({ exp, projectId, sharePoint }: { exp: ExportInfo; projectId: string; sharePoint: boolean }) {
  const [busy, setBusy] = useState<"download" | "save" | null>(null);
  const download = async () => {
    setBusy("download");
    try { const { blob, filename } = await API.exports.download(exp.key, { projectId }); downloadBlob(blob, filename); }
    catch { toast.error(`Couldn't build ${exp.label}`); } finally { setBusy(null); }
  };
  const save = async () => {
    setBusy("save");
    try { const r = await API.exports.save(exp.key, { projectId }); toast.success(`Saved ${r.filename} to SharePoint`, { action: { label: "Open", onClick: () => window.open(r.webUrl, "_blank") } }); }
    catch { toast.error("Couldn't save to SharePoint"); } finally { setBusy(null); }
  };
  const pdf = exp.format === "pdf";
  return (
    <Row icon={pdf ? FileText : FileSpreadsheet} color={pdf ? "#f87171" : "#34d399"} label={exp.label.replace(/ \((Excel|PDF)\)$/, "")} format={pdf ? "PDF" : "Excel"} description={exp.description}>
      <button onClick={download} disabled={!!busy} className={btn} style={G.btn}>{busy === "download" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Download</button>
      {sharePoint && <button onClick={save} disabled={!!busy} className={btn} style={G.btn}>{busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />} Save to SharePoint</button>}
    </Row>
  );
}

// The close-out report (Word) is admin only and ready once the project reaches commissioning.
export function ExportsTab({ projectId, closeoutReady }: { projectId: string; closeoutReady: boolean }) {
  const data = useExports();
  const [busy, setBusy] = useState(false);
  const closeout = async () => {
    setBusy(true);
    try { const { blob, filename } = await API.projects.closeoutReport(projectId); downloadBlob(blob, filename); }
    catch { toast.error("Failed to generate close-out report"); } finally { setBusy(false); }
  };
  if (!data) return <div className="rounded-2xl p-6 text-muted text-body" style={G.card}>Loading exports…</div>;
  return (
    <div className="rounded-2xl overflow-hidden divide-y divide-ink/[0.06]" style={G.card}>
      {data.exports.map((e) => <ExportRow key={e.key} exp={e} projectId={projectId} sharePoint={data.sharePoint} />)}
      {closeoutReady && (
        <Row icon={FileText} color="#60a5fa" label="Close-out report" format="Word" description="Internal report: timeline, quoted vs final value, equipment, commissioning, tasks and procurement.">
          <button onClick={closeout} disabled={busy} className={btn} style={G.btn}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Download</button>
        </Row>
      )}
    </div>
  );
}
