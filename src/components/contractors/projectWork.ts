import { useEffect, useState } from "react";
import { API } from "../../api";
import type { ContractorProjectWork, Project } from "../../types";

// Shared by the Add to a project picker (EEST-028) and Add a contractor.
export const emptyWork = (projectId: string): ContractorProjectWork => ({ projectId, zoneIds: [], types: [], tasks: [], onSiteStart: null, onSiteFinish: null });

// Active projects, as the old tick list: no demo, support or complete items.
export function useActiveProjects(): Project[] | null {
  const [projects, setProjects] = useState<Project[] | null>(null);
  useEffect(() => {
    API.projects.list().then((ps) => setProjects(ps.filter((p) => p.pipelineType === "project" && !["complete", "support"].includes(String(p.projectStage ?? "planning")) && !p.isSlaItem && !p.isDemo).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setProjects([]));
  }, []);
  return projects;
}
