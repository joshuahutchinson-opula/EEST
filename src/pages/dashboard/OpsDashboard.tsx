import { useEffect, useRef, useState } from "react";
import { useAutoTutorial } from "../../lib/contexts";
import { setUrl } from "../../lib/router";
import { type DashTab, DashTabs, ProjectsTab, SalesTab, SupportTab, useDashboardCharts } from "./DashboardTabs";
import type { Page, TutorialStep } from "../../types";

// The admin dashboard (F36): Sales | Projects | Support, the last one remembered. Technicians get
// TechDashboard instead (App.tsx), with the Projects and Support tabs.

export const OPS_DASHBOARD_STEPS: TutorialStep[] = [
  { target: "ops-tabs", title: "Sales, Projects, Support", description: "Each tab opens with six key figures, with the change since last period and a 12-point trend, then charts and lists. Click any title, figure or row to open its list. On Projects, Needs attention puts overdue and behind projects first (with their due date and % installed, and their late tasks and orders folded in), then other late tasks and orders, low stock and arrivals. Projects ends with Waiting on client: change orders sent to clients and not yet decided, amber after 3 days and red after 7." },
];

const TAB_KEY = "dashboard_tab";

export function OpsDashboard({ navigate }: { navigate: (p: Page) => void }) {
  useAutoTutorial("ops-dashboard", OPS_DASHBOARD_STEPS);
  const first = useRef(true);
  const [tab, setTab] = useState<DashTab>(() => { const t = localStorage.getItem(TAB_KEY); return t === "projects" || t === "support" ? t : "sales"; });
  useEffect(() => { localStorage.setItem(TAB_KEY, tab); setUrl(tab === "sales" ? "/" : `/?tab=${tab}`, first.current ? "replace" : "push"); first.current = false; }, [tab]);
  const { data, failed, animate } = useDashboardCharts();

  return (
    <div className="px-3 md:px-5 py-3 md:py-4 max-w-[1440px] mx-auto w-full space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-white font-extrabold text-xl md:text-2xl tracking-tight">Dashboard</h1>
        <div data-tour="ops-tabs"><DashTabs tabs={["sales", "projects", "support"]} value={tab} onChange={setTab} /></div>
      </div>
      {failed && <p className="text-rose-400 text-body">The dashboard couldn't load. It will try again in a minute.</p>}
      {tab === "sales" && <SalesTab data={data} navigate={navigate} animate={animate} />}
      {tab === "projects" && <ProjectsTab data={data} navigate={navigate} animate={animate} calendar />}
      {tab === "support" && <SupportTab data={data} navigate={navigate} animate={animate} />}
    </div>
  );
}
