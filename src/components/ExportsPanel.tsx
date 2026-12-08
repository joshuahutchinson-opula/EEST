import { useEffect, useState } from "react";
import { API } from "../api";
import { G } from "../lib/constants";
import { ExportRow, useExports } from "./ExportMenu";
import type { Project } from "../types";

// Every export in one place (F29), on the dashboard. Project exports take a project picked here.
export function ExportsPanel() {
  const data = useExports();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  useEffect(() => {
    API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project").sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setProjects([]));
  }, []);
  if (!data) return null;
  const company = data.exports.filter((e) => e.scope === "company");
  const perProject = data.exports.filter((e) => e.scope === "project");
  return (
    <div className="rounded-2xl overflow-hidden" style={G.card}>
      <div className="px-4 py-3 border-b border-white/[0.06]">
        <h2 className="text-white font-extrabold text-[15px]">Exports</h2>
        <p className="text-[#8b949e] text-[12px]">Excel and PDF files{data.sharePoint ? ", downloaded or saved to SharePoint" : ""}.</p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-white/[0.06]">
        <div className="divide-y divide-white/[0.06]">
          <p className="px-3 pt-3 pb-1 text-[11px] font-extrabold uppercase tracking-wide text-[#8b949e]">Company-wide</p>
          {company.map((e) => <ExportRow key={e.key} exp={e} sharePoint={data.sharePoint} />)}
        </div>
        <div className="divide-y divide-white/[0.06]">
          <div className="px-3 pt-3 pb-2 space-y-1.5">
            <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#8b949e]">Per project</p>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full h-8 rounded-lg px-2 text-[13px] cursor-pointer" style={{ ...G.input, background: "#0d1117", color: "#e6edf3" }}>
              <option value="">Pick a project…</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          {perProject.map((e) => <ExportRow key={e.key} exp={e} projectId={projectId || undefined} sharePoint={data.sharePoint} disabled={!projectId} />)}
        </div>
      </div>
    </div>
  );
}
