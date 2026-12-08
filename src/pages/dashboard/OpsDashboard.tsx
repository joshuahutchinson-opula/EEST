import { useEffect, useState } from "react";
import { useAutoTutorial } from "../../lib/contexts";
import { ExportsPanel } from "../../components/ExportsPanel";
import { type DashTab, DashTabs, ProjectsTab, SalesTab, SupportTab, useDashboardCharts } from "./DashboardTabs";
import type { Page, TutorialStep } from "../../types";

// The admin dashboard (F31, F33): Sales | Projects | Support, the last one remembered. Technicians
// get TechDashboard instead (App.tsx), with the Projects and Support tabs.

export const OPS_DASHBOARD_STEPS: TutorialStep[] = [
  { target: "ops-tabs", title: "Sales, Projects, Support", description: "Each tab shows the key figures and what needs you. Click a figure or row to open its list." },
];

const TAB_KEY = "dashboard_tab";

export function OpsDashboard({ navigate }: { navigate: (p: Page) => void }) {
  useAutoTutorial("ops-dashboard", OPS_DASHBOARD_STEPS);
  const [tab, setTab] = useState<DashTab>(() => { const t = localStorage.getItem(TAB_KEY); return t === "projects" || t === "support" ? t : "sales"; });
  useEffect(() => { localStorage.setItem(TAB_KEY, tab); }, [tab]);
  const { data, failed } = useDashboardCharts();

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1400px] mx-auto w-full space-y-4 md:space-y-6">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Dashboard</h1>
        <div data-tour="ops-tabs"><DashTabs tabs={["sales", "projects", "support"]} value={tab} onChange={setTab} /></div>
      </div>
      {failed && <p className="text-rose-400 text-[13px]">The dashboard couldn't load. Refresh to try again.</p>}
      {tab === "sales" && <SalesTab data={data} navigate={navigate} />}
      {tab === "projects" && <ProjectsTab data={data} navigate={navigate} calendar />}
      {tab === "support" && <SupportTab data={data} navigate={navigate} />}
      <div data-tour="ops-exports"><ExportsPanel /></div>
    </div>
  );
}
