import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, Eye, FileArchive, Package, RefreshCw } from "lucide-react";
import { API, downloadBlob } from "../api";
import { G } from "../lib/constants";
import type { HandoverStatus } from "../types";

// INT-14 / INT-19: the project's Handover Pack, for admins (Documents tab): built automatically when
// the project is Complete and rebuilt when its devices, photos or included files change. It's a
// Project overview PDF and one PDF per system installed: Preview each, Download all (ZIP), Rebuild,
// and Release to client.

const size = (b: number | null) => (b == null ? "" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

export function HandoverPackCard({ projectId }: { projectId: string }) {
  const [s, setS] = useState<HandoverStatus | null>(null);
  const [busy, setBusy] = useState<null | "build" | "release" | "pdf" | "zip">(null);
  const load = useCallback(() => API.handover.status(projectId).then(setS).catch(() => setS(null)), [projectId]);
  useEffect(() => { void load(); }, [load]);
  // While a build runs (automatic or another admin's), check back.
  useEffect(() => { if (!s?.building) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [s?.building, load]);
  if (!s || !s.complete) return null;

  const build = async () => {
    setBusy("build");
    try { setS(await API.handover.build(projectId)); toast.success(s.exists ? "Handover pack rebuilt" : "Handover pack built"); }
    catch (e) { toast.error((e as Error).message || "The handover pack couldn't be built"); void load(); }
    setBusy(null);
  };
  const release = async (released: boolean) => {
    setBusy("release");
    try { setS(await API.handover.setReleased(projectId, released)); toast.success(released ? "The client can download the handover pack in CAMS" : "Hidden from the client"); }
    catch { toast.error("Failed to update the handover pack"); }
    setBusy(null);
  };
  const open = async (kind: "pdf" | "zip", fileKey?: string) => {
    setBusy(kind);
    // The tab opens now (a pop-up blocker allows it), and shows the PDF once it has loaded.
    const w = kind === "pdf" ? window.open("", "_blank") : null;
    try {
      const { blob, filename } = await API.handover.file(projectId, kind, fileKey);
      if (w) { w.location.href = URL.createObjectURL(blob); } else downloadBlob(blob, filename);
    } catch { w?.close(); toast.error("The handover pack couldn't be opened"); }
    setBusy(null);
  };

  const btn = "flex items-center gap-1.5 h-8 px-3 rounded-xl text-body font-bold cursor-pointer disabled:opacity-50";
  return (
    <div className="rounded-2xl p-4 mb-3" style={G.card}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "rgba(59,130,246,0.15)" }}><Package className="w-4.5 h-4.5 text-blue-400" /></div>
          <div className="min-w-0">
            <p className="text-ink text-[15px] font-extrabold">Handover Pack{s.isDemo && <span className="ml-2 text-amber-300 text-meta font-bold">Sample (demo project)</span>}</p>
            <p className="text-muted text-meta">
              {s.building ? "Building…" : s.exists
                ? `Built ${when(s.builtAt)} · ${s.files.length} PDF${s.files.length === 1 ? "" : "s"}, ${s.pages} pages · ZIP ${size(s.zipBytes)}${s.photos ? ` · ${s.photos} photo${s.photos === 1 ? "" : "s"}` : ""}`
                : s.isDemo ? "Demo projects get a handover pack only when you build one." : s.auto ? "Not built yet: it's built automatically within a few minutes." : "This project was complete before handover packs, so build it when you're ready."}
            </p>
            {s.exists && s.stale && !s.building && <p className="text-amber-300 text-meta">Something in it has changed{s.auto ? ": it's rebuilt automatically within a few minutes" : ""}.</p>}
            {s.error && <p className="text-rose-400 text-meta">The last build failed: {s.error}</p>}
            {s.exists && <p className="text-muted text-meta">{s.released ? (s.isDemo ? "Released: shown in CAMS while the client's demo switch is on." : `Released to the client in CAMS${s.emailedAt ? `; they were emailed ${when(s.emailedAt)}` : ""}.`) : "Hidden from the client."}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {s.exists && <button onClick={() => open("zip")} disabled={!!busy} className={btn} style={G.btn}><FileArchive className="w-3.5 h-3.5" /> {busy === "zip" ? "Downloading…" : "Download all (ZIP)"}</button>}
          <button onClick={build} disabled={!!busy || s.building} className={btn} style={G.btn}>{s.exists ? <RefreshCw className={`w-3.5 h-3.5 ${busy === "build" ? "animate-spin" : ""}`} /> : <Download className="w-3.5 h-3.5" />} {busy === "build" ? "Building…" : s.exists ? "Rebuild" : "Build now"}</button>
          <label className="flex items-center gap-1.5 text-fg-2 text-body font-bold cursor-pointer" title="On: the client can download it from the project in CAMS">
            <input type="checkbox" checked={s.released} disabled={busy === "release"} onChange={(e) => release(e.target.checked)} className="cursor-pointer" /> Release to client
          </label>
        </div>
      </div>
      {s.exists && s.files.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {s.files.map((f) => (
            <button key={f.key} onClick={() => open("pdf", f.key)} disabled={!!busy} className={btn} style={G.btn} title={`Preview ${f.title} (${f.pages} pages, ${size(f.bytes)})`}>
              <Eye className="w-3.5 h-3.5" /> {f.title} <span className="text-muted text-meta font-semibold">{f.pages}p</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
