import { useCallback, useEffect, useState } from "react";
import { ItemGone } from "../../components/NoAccess";
import { toast } from "sonner";
import { AlertCircle, AlertTriangle, AppWindow, Camera, CloudUpload, CheckCircle2, CheckSquare, ChevronDown, ChevronUp, Clock, Cpu, DoorOpen, Key, Loader2, Package, PanelRight, Phone, Plus, Server, Trash2, Upload, Zap, ClipboardList, X } from "lucide-react";
import { clsx } from "clsx";
import { API, fileHref, ApiError } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { G, TEAM_ALPHABETICAL } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useRole, useSessionUser } from "../../lib/contexts";
import type { IconType, InstallStatus, InstallZone, InventoryItem, Page, Project, TaskPriority, TutorialStep, AsBuilt, InstallDevice, Subcontractor, DoorInput, CommissioningItem } from "../../types";
import { cacheData, isNetworkError, readCachedData, submit } from "../../lib/offlineQueue";
import { AsBuiltModal } from "../../components/AsBuiltModal";
import { CamsSendModal } from "./CamsSendModal";
import { RemoveDeviceModal } from "./RemoveDeviceModal";
import { UnitPickerModal } from "./UnitPickerModal";
import { BulkBar, CommissioningControls, HandAddedDevices, ReportButton, useCommissioning } from "./Commissioning";

export const STATUS_META: Record<InstallStatus, { label: string; color: string; bg: string; icon: IconType }> = {
  complete: { label: "Complete", color: "text-emerald-400", bg: "bg-emerald-500/12", icon: CheckCircle2 },
  "in-progress": { label: "In Progress", color: "text-blue-400", bg: "bg-blue-500/12", icon: Clock },
  failed: { label: "Failed", color: "text-rose-400", bg: "bg-rose-500/12", icon: AlertTriangle },
  pending: { label: "Pending", color: "text-[#8b949e]", bg: "bg-white/[0.04]", icon: AlertCircle },
};

export const INSTALL_TRACKER_STEPS: TutorialStep[] = [
  { target: "it-progress", title: "Overall Progress", description: "Percent complete across every project listed here (Installation and Commissioning stages), broken down by Complete, In Progress, Failed, and Pending." },
  { target: "it-filter", title: "Status Filter", description: "Narrow the device list down to just one status." },
  { target: "it-project-row", title: "Projects & Zones", description: "Click a project to expand its zones and devices. \"Task\" adds a quick task (title, priority, due date) directly to that project." },
  { target: "it-device-row", title: "Device Status", description: "Each device has its own assignee, its contractor when the project has one, and a status dropdown — Pending, In Progress, Complete, or Failed — that updates immediately. Assign devices one at a time. On a phone the dropdowns sit under the device name." },
  { target: "it-device-photo", title: "As-Installed Photo", description: "Attach a photo of the device as it was actually installed — separate from the pre-install coverage photo on Project Assets. When a device passes commissioning it goes to CAMS on its own: cameras, recorders, servers, switches, intrusion, workstations, monitors and software (materials such as cable and brackets stay in inventory). Readers, locks and controllers are parts of a door: in As-built details, pick which part it is and its door (or type a new one; a controller can serve several), and it fills in that door in CAMS. Send to CAMS is there for a manual resend, lists anything that can't go with the reason, and updates devices already in CAMS instead of adding them twice." },
  { target: "it-commissioning", title: "Commissioning", description: "Commissioning happens here, on each device: Pass or Fail (a failed device offers a follow-up task), a note and a commissioning photo. Tick devices to Pass or Fail several at once. As-built details also hold the camera login for cameras and the door details for door parts. In CAMS shows a device that has gone across: passing commissioning sends it. Devices added to commissioning by hand show under Added by hand, and Commissioning report downloads the project's report." },
];

// The stages whose projects this page lists, in order — the same projects CAMS mobile shows as jobs.
export const INSTALL_PAGE_STAGES = [
  { id: "installation", label: "Installation" },
  { id: "commissioning", label: "Commissioning" },
] as const;
const onInstallPage = (p: Project) => p.pipelineType === "project" && INSTALL_PAGE_STAGES.some((s) => s.id === p.projectStage);
// Project Detail's "Installation" quick action sets this so the page opens with that project expanded.
export const INSTALL_EXPAND_PROJECT_KEY = "install_expand_project_id";

export function InstallTracker({ navigate: _navigate }: { navigate: (p: Page) => void }) {
  useAutoTutorial("install-tracker", INSTALL_TRACKER_STEPS);
  const tech = isTechRole(useRole());
  const [projects, setProjects] = useState<Project[]>([]);
  const [zones, setZones] = useState<InstallZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedProject, setExpandedProject] = useState<string | null>(() => {
    const id = localStorage.getItem(INSTALL_EXPAND_PROJECT_KEY);
    localStorage.removeItem(INSTALL_EXPAND_PROJECT_KEY);
    return id;
  });
  const [statusFilter, setStatusFilter] = useState<InstallStatus | "all">("all");
  // EEST-032: My Tasks links here with ?mine=1 to show only the devices assigned to you.
  const myName = useSessionUser().name.trim().toLowerCase();
  const [mineOnly, setMineOnly] = useState(() => { const on = localStorage.getItem("install_mine_only") === "1"; localStorage.removeItem("install_mine_only"); return on; });
  const shows = (d: InstallDevice) => (statusFilter === "all" || d.status === statusFilter) && (!mineOnly || (d.assignee || "").trim().toLowerCase() === myName);
  const [addTaskProjectId, setAddTaskProjectId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskPriority, setTaskPriority] = useState<TaskPriority>("medium");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [uploadingDevicePhoto, setUploadingDevicePhoto] = useState<string | null>(null);
  // Send to CAMS is offered only when the server has CAMS credentials.
  const [camsConfigured, setCamsConfigured] = useState(false);
  const [camsProject, setCamsProject] = useState<Project | null>(null);
  useEffect(() => { API.cams.status().then((s) => setCamsConfigured(s.configured)).catch(() => {}); }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [projData, zoneData] = await Promise.all([API.projects.list(), API.install.zones()]);
      setProjects(projData.filter(onInstallPage));
      setZones(zoneData);
      cacheData("install", { projects: projData, zones: zoneData });
    } catch (err) {
      // Offline: fall back to the last data loaded on this device.
      const cached = isNetworkError(err) ? readCachedData<{ projects: Project[]; zones: InstallZone[] }>("install") : null;
      if (cached) { setProjects(cached.projects.filter(onInstallPage)); setZones(cached.zones); toast.message("Offline — showing the last loaded installation data", { id: "offline-install" }); }
      else { setProjects([]); setZones([]); }
    }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchData(); }, [fetchData]);
  // A device link (/install?project=&device=, EEST-008): scroll to it once loaded, or say it's gone.
  const [focusDevice, setFocusDevice] = useState(() => { const d = localStorage.getItem("install_focus_device"); localStorage.removeItem("install_focus_device"); return d; });
  const [goneDevice, setGoneDevice] = useState(false);
  useEffect(() => {
    if (!focusDevice || loading) return;
    if (zones.some((z) => z.devices.some((d) => d.id === focusDevice))) setTimeout(() => document.getElementById(`device-${focusDevice}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 120);
    else setGoneDevice(true);
    const t = setTimeout(() => setFocusDevice(null), 4000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);
  // Changes made elsewhere (e.g. from the CAMS mobile app) show up without a manual reload.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") API.install.zones().then((z) => { setZones(z); cacheData("install", { projects, zones: z }); }).catch(() => {}); };
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [projects]);

  const [asBuiltFor, setAsBuiltFor] = useState<{ zoneId: string; device: InstallDevice } | null>(null);
  // Commissioning (EEST-039): loaded for the open project; devices from the tracker join its checklist.
  const comm = useCommissioning();
  const { load: loadCommissioning } = comm;
  useEffect(() => { if (expandedProject) loadCommissioning(expandedProject); }, [expandedProject, loadCommissioning]);
  const commItemFor = (projectId: string, deviceId: string) => comm.items[projectId]?.find((i) => i.deviceId === deviceId);
  // As-built details for a device on the checklist (with the camera login and door details).
  const [commAsBuilt, setCommAsBuilt] = useState<{ projectId: string; item: CommissioningItem; zoneId?: string } | null>(null);
  const saveCommAsBuilt = async (asBuilt: AsBuilt, camsDetails?: Parameters<typeof comm.saveAsBuilt>[3], door?: DoorInput) => {
    if (!commAsBuilt) return;
    const { projectId, item, zoneId } = commAsBuilt;
    setCommAsBuilt(null);
    if (!(await comm.saveAsBuilt(projectId, item, asBuilt, camsDetails, door))) return;
    if (zoneId && item.deviceId) setDevice(zoneId, item.deviceId, { asBuilt });
    if (door) fetchData();
  };
  const saveAsBuilt = async (zoneId: string, deviceId: string, asBuilt: AsBuilt, door?: DoorInput) => {
    setAsBuiltFor(null);
    try {
      await submit({ kind: "request", label: "as-built details", path: `/install/zones/${zoneId}/devices/${deviceId}`, method: "PATCH", body: { asBuilt, ...(door ? { door } : {}) } });
      setZones((prev) => prev.map((z) => z.id !== zoneId ? z : { ...z, devices: z.devices.map((d) => d.id !== deviceId ? d : { ...d, asBuilt, ...(door && d.door ? { door: { part: door.part ?? d.door.part, doors: door.doors ?? d.door.doors } } : {}) }) }));
      // The zone's door list (a new door, new door details).
      if (door) fetchData();
    } catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to save as-built details"); }
  };

  const setDevice = (zoneId: string, deviceId: string, patch: Partial<InstallDevice>) =>
    setZones((prev) => prev.map((z) => z.id !== zoneId ? z : { ...z, devices: z.devices.map((d) => d.id !== deviceId ? d : { ...d, ...patch }) }));

  // Picking the inventory unit installed as a device (offered when it's completed).
  const [unitPick, setUnitPick] = useState<{ zoneId: string; device: InstallDevice; units: InventoryItem[]; matchedModel: boolean } | null>(null);
  const [unitBusy, setUnitBusy] = useState(false);
  const offerUnits = async (zoneId: string, device: InstallDevice, openWhenEmpty: boolean) => {
    try {
      const { units, matchedModel } = await API.install.unitCandidates(zoneId, device.id);
      if (units.length > 0 || openWhenEmpty) setUnitPick({ zoneId, device, units, matchedModel });
    } catch { if (openWhenEmpty) toast.error("Couldn't load inventory units"); }
  };
  const pickUnit = async (unit: InventoryItem) => {
    if (!unitPick) return;
    setUnitBusy(true);
    try {
      const r = await API.install.installUnit(unitPick.zoneId, unitPick.device.id, unit.id);
      setDevice(unitPick.zoneId, unitPick.device.id, { asBuilt: r.asBuilt, inventoryUnitId: r.inventoryUnitId });
      toast.success(`S/N ${unit.serialNumber || "—"} marked installed`);
      setUnitPick(null);
    } catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to install unit"); }
    finally { setUnitBusy(false); }
  };

  const [removeFor, setRemoveFor] = useState<{ zoneId: string; device: InstallDevice } | null>(null);
  const [removing, setRemoving] = useState(false);
  const removeDevice = async (returnUnit: boolean) => {
    if (!removeFor) return;
    setRemoving(true);
    try {
      const r = await API.install.removeDevice(removeFor.zoneId, removeFor.device.id, returnUnit);
      setZones((prev) => prev.map((z) => z.id !== removeFor.zoneId ? z : { ...z, devices: z.devices.filter((d) => d.id !== removeFor.device.id) }));
      toast.success(r.returned ? "Device removed — unit returned to storage" : r.unitId ? "Device removed — unit marked to be returned" : "Device removed");
      setRemoveFor(null);
    } catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to remove device"); }
    finally { setRemoving(false); }
  };

  const updateStatus = async (zoneId: string, device: InstallDevice, status: InstallStatus) => {
    setDevice(zoneId, device.id, { status });
    try {
      const result = await submit({ kind: "request", label: "install status", path: `/install/zones/${zoneId}/devices/${device.id}`, method: "PATCH", body: { status } });
      if (status === "complete" && !device.inventoryUnitId && !result.queued) offerUnits(zoneId, device, false);
    } catch { toast.error("Failed to save device status"); fetchData(); }
  };

  // Contractor companies on the open project (F25): a device can be given to one, so that company's
  // portal users can mark it installed and add photos. Admins only.
  const [projectSubs, setProjectSubs] = useState<Record<string, Subcontractor[]>>({});
  useEffect(() => {
    if (!expandedProject || tech || projectSubs[expandedProject]) return;
    API.subcontractors.list(expandedProject).then((subs) => setProjectSubs((p) => ({ ...p, [expandedProject]: subs.filter((s) => s.contractorCompanyId) }))).catch(() => {});
  }, [expandedProject, tech, projectSubs]);
  const assignContractor = async (zoneId: string, device: InstallDevice, subcontractorId: string) => {
    setDevice(zoneId, device.id, { subcontractorId: subcontractorId || undefined });
    try { await API.install.assignContractor(zoneId, device.id, subcontractorId || null); }
    catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to assign the contractor"); fetchData(); }
  };
  const assignDevice = async (zoneId: string, device: InstallDevice, assignee: string) => {
    setDevice(zoneId, device.id, { assignee });
    try { await API.install.assignDevice(zoneId, device.id, assignee); }
    catch (err) { toast.error(((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || "Failed to assign device"); fetchData(); }
  };
  const handleDevicePhotoUpload = async (projectId: string, zoneId: string, deviceId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingDevicePhoto(deviceId);
    try {
      const result = await submit({ kind: "photo", label: "install photo", projectId, file, fileName: file.name, path: `/install/zones/${zoneId}/devices/${deviceId}` });
      // A queued photo shows from this device until it syncs.
      const shown = result.fileUrl || URL.createObjectURL(file);
      setZones((prev) => prev.map((z) => z.id !== zoneId ? z : { ...z, devices: z.devices.map((d) => d.id !== deviceId ? d : { ...d, installedPhotos: [...(d.installedPhotos || []), shown] }) }));
      if (!result.queued) toast.success("As-installed photo uploaded");
    } catch { toast.error("Upload failed"); }
    setUploadingDevicePhoto(null);
    e.target.value = "";
  };

  const handleAddTask = async (projectId: string) => {
    if (!taskTitle.trim()) return;
    try {
      await API.tasks.create(projectId, { title: taskTitle.trim(), priority: taskPriority, dueDate: taskDueDate || undefined, status: "todo" });
      setTaskTitle(""); setTaskPriority("medium"); setTaskDueDate(""); setAddTaskProjectId(null);
      toast.success("Task added to project");
    } catch { toast.error("Failed to add task"); }
  };

  const typeIcons: Record<string, IconType> = { camera: Camera, access: Key, nvr: Cpu, door: DoorOpen, panel: PanelRight, power: Zap, server: Server, intercom: Phone, software: AppWindow };

  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-32 rounded-2xl" /><Skeleton className="h-48 rounded-2xl" /></div>);

  // Counts cover only the projects listed here.
  const listedIds = new Set(projects.map((p) => p.id));
  const listedZones = zones.filter((z) => z.projectId && listedIds.has(z.projectId));
  const allDevices = listedZones.flatMap((z) => z.devices);
  const complete = allDevices.filter((d) => d.status === "complete").length;
  const total = allDevices.length;
  const pct = total > 0 ? Math.round((complete / total) * 100) : 0;

  return (
    <div className="px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full">
      {goneDevice && <ItemGone what="device" actionLabel="See the installation list" onAction={() => setGoneDevice(false)} />}
      {camsProject && <CamsSendModal projectId={camsProject.id} projectName={camsProject.name} onClose={() => setCamsProject(null)} onSent={() => { API.install.zones().then(setZones).catch(() => {}); }} />}
      {unitPick && <UnitPickerModal deviceName={unitPick.device.name} units={unitPick.units} matchedModel={unitPick.matchedModel} busy={unitBusy} onPick={pickUnit} onClose={() => setUnitPick(null)} />}
      {removeFor && <RemoveDeviceModal device={removeFor.device} busy={removing} onConfirm={removeDevice} onClose={() => setRemoveFor(null)} />}
      {commAsBuilt && <AsBuiltModal deviceName={commAsBuilt.item.deviceName} value={commAsBuilt.item.asBuilt} camsKind={commAsBuilt.item.camsKind} camsDetails={commAsBuilt.item.camsDetails} door={commAsBuilt.item.door} zoneDoors={commAsBuilt.item.zoneDoors} onClose={() => setCommAsBuilt(null)} onSave={(v, d, dr) => saveCommAsBuilt(v, d, dr)} />}
      {asBuiltFor && <AsBuiltModal deviceName={asBuiltFor.device.name} value={asBuiltFor.device.asBuilt} camsKind={asBuiltFor.device.door ? "door" : undefined} door={asBuiltFor.device.door} zoneDoors={zones.find((z) => z.id === asBuiltFor.zoneId)?.doors} onClose={() => setAsBuiltFor(null)} onSave={(v, _d, door) => saveAsBuilt(asBuiltFor.zoneId, asBuiltFor.device.id, v, door)} />}
      <div className="mb-4 md:mb-6 flex items-center justify-between">
        <div><h1 className="text-white font-extrabold text-2xl md:text-3xl tracking-tight">Installation</h1><p className="text-[#8b949e] text-body mt-0.5">{projects.length} project{projects.length === 1 ? "" : "s"} · {total} devices across {listedZones.length} zones</p></div>
      </div>
      {projects.length === 0 ? <EmptyState icon={CheckSquare} title="No active installs" description="Projects in the Installation and Commissioning stages will appear here." /> : (
        <>
          <div data-tour="it-progress" className="rounded-2xl p-4 md:p-5 mb-4" style={G.card}>
            <div className="flex flex-col md:flex-row md:items-center justify-between mb-4 gap-3">
              <div><p className="text-white text-[1.8rem] md:text-[2.2rem] font-extrabold">{pct}%</p><p className="text-[#8b949e] text-meta">{complete} of {total} complete</p></div>
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: "Complete", count: complete, color: "text-emerald-400" },
                  { label: "In Progress", count: allDevices.filter(d=>d.status==="in-progress").length, color: "text-blue-400" },
                  { label: "Failed", count: allDevices.filter(d=>d.status==="failed").length, color: "text-rose-400" },
                  { label: "Pending", count: allDevices.filter(d=>d.status==="pending").length, color: "text-[#8b949e]" },
                ].map((s) => (<div key={s.label}><p className={clsx("text-[1.3rem] font-extrabold", s.color)}>{s.count}</p><p className="text-[#8b949e] text-meta">{s.label}</p></div>))}
              </div>
            </div>
            <div className="relative w-full h-3 rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,0.07)" }}><div className="absolute left-0 top-0 h-full bg-gradient-to-r from-blue-600 to-emerald-500 rounded-full" style={{ width: `${pct}%` }} /></div>
          </div>
          <div data-tour="it-filter" className="flex items-center gap-1 mb-3">
            {(["all","pending","in-progress","complete","failed"] as const).map(s => (
              <button key={s} onClick={() => setStatusFilter(s)} className={clsx("h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer", statusFilter === s ? "text-white" : "text-[#8b949e]")} style={statusFilter === s ? { background: "rgba(255,255,255,0.10)" } : G.btn}>{s === "all" ? "All" : s === "in-progress" ? "In Progress" : s.charAt(0).toUpperCase() + s.slice(1)}</button>
            ))}
            {mineOnly && <button onClick={() => setMineOnly(false)} title="Show everyone's devices" className="ml-2 h-7 px-2.5 rounded-lg text-meta font-bold text-white cursor-pointer flex items-center gap-1" style={{ background: "rgba(59,130,246,0.25)" }}>Only your devices <X className="w-3 h-3" /></button>}
          </div>
          <div className="space-y-5">
            {INSTALL_PAGE_STAGES.map((stage) => {
              const stageProjects = projects.filter((p) => p.projectStage === stage.id);
              if (stageProjects.length === 0) return null;
              return (
              <div key={stage.id}>
              <h2 className="text-[#8b949e] text-label font-extrabold uppercase tracking-widest mb-2">{stage.label} <span className="normal-case tracking-normal font-semibold">· {stageProjects.length} project{stageProjects.length === 1 ? "" : "s"}</span></h2>
              <div className="space-y-3">
            {stageProjects.map((project) => {
              const projectZones = zones.filter((z) => z.projectId === project.id);
              const projectDevices = projectZones.flatMap((z) => z.devices).filter(shows);
              const isExpanded = expandedProject === project.id;
              return (
                <div key={project.id} data-tour="it-project-row" className="rounded-2xl overflow-hidden" style={G.card}>
                  <div className="w-full flex items-center gap-3 px-4 py-3">
                    <button onClick={() => setExpandedProject(isExpanded ? null : project.id)} className="flex-1 min-w-0 flex items-center gap-3 cursor-pointer min-h-[44px]">
                      <div className="flex-1 min-w-0 text-left"><p className="text-white text-[14px] font-extrabold">{project.name}</p><p className="text-[#8b949e] text-meta">{projectDevices.length} devices</p></div>
                      {isExpanded ? <ChevronUp className="w-4 h-4 text-[#8b949e]" /> : <ChevronDown className="w-4 h-4 text-[#8b949e]" />}
                    </button>
                    <ReportButton ctl={comm} projectId={project.id} />
                    {camsConfigured && <button onClick={() => setCamsProject(project)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-extrabold text-[#c9d1d9] hover:text-white cursor-pointer flex-shrink-0" style={G.btn} title="Send this project's completed devices to CAMS"><CloudUpload className="w-3 h-3" /> Send to CAMS</button>}
                    <button onClick={() => setAddTaskProjectId(addTaskProjectId === project.id ? null : project.id)} className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-meta font-extrabold text-white cursor-pointer flex-shrink-0" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Task</button>
                  </div>
                  {addTaskProjectId === project.id && (
                    <div className="px-4 pb-3 space-y-2" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                      <input value={taskTitle} onChange={e => setTaskTitle(e.target.value)} placeholder="Task title…" className="w-full h-8 rounded-lg px-2 text-body text-white mt-3" style={G.input} />
                      <div className="flex gap-2 flex-wrap">
                        <select value={taskPriority} onChange={e => setTaskPriority(e.target.value as TaskPriority)} className="h-8 rounded-lg px-2 text-meta cursor-pointer" style={{ ...G.input, background: "#0d1117", color: "#e6edf3" }}>
                          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
                        </select>
                        <input type="date" value={taskDueDate} onChange={e => setTaskDueDate(e.target.value)} className="h-8 rounded-lg px-2 text-meta" style={{ ...G.input, colorScheme: "dark", background: "#0d1117", color: "#e6edf3" }} />
                        <button onClick={() => handleAddTask(project.id)} className="h-8 px-3 rounded-lg text-meta font-extrabold text-white cursor-pointer" style={{ background: "#10b981" }}>Add to Project</button>
                      </div>
                    </div>
                  )}
                  {isExpanded && <BulkBar ctl={comm} projectId={project.id} />}
                  {isExpanded && projectZones.map((zone) => {
                    const zoneDevices = zone.devices.filter(shows);
                    if (zoneDevices.length === 0 && (statusFilter !== "all" || mineOnly)) return null;
                    return (
                      <div key={zone.id}>
                        <div className="flex items-center gap-2 px-4 py-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}>
                          <span className="flex-1 text-[#c9d1d9] text-label font-extrabold uppercase tracking-widest">{zone.name} <span className="text-[#8b949e] normal-case tracking-normal font-semibold">· {zone.devices.length} device{zone.devices.length === 1 ? "" : "s"}</span></span>
                        </div>
                        {zoneDevices.length === 0 && <p className="px-4 py-2 text-[#8b949e] text-meta">No devices in this zone.</p>}
                  {zoneDevices.map((device) => {
                    const meta = STATUS_META[device.status];
                    const showContractor = !tech && (projectSubs[project.id]?.length ?? 0) > 0;
                    const TypeIcon = typeIcons[device.type] ?? Camera;
                    return (
                      <div key={device.id} id={`device-${device.id}`} data-tour="it-device-row" style={{ borderTop: "1px solid rgba(255,255,255,0.04)", ...(device.id === focusDevice ? { background: "rgba(59,130,246,0.12)" } : {}) }}>
                        {/* Phone: icon and name, then assignee / contractor / status wrapped underneath. From sm up the
                            selects join the grid (display: contents), with a contractor column only when there is one. */}
                        <div className="grid gap-2 px-3 py-3 items-center grid-cols-[36px_minmax(0,1fr)] sm:[grid-template-columns:var(--it-cols)]" style={{ "--it-cols": showContractor ? "36px minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) 140px" : "36px minmax(0,2fr) minmax(0,1fr) 140px" } as React.CSSProperties}>
                          <div className="w-7 h-7 rounded-xl flex items-center justify-center" style={{ background: "rgba(255,255,255,0.04)" }}><TypeIcon className="w-3.5 h-3.5 text-[#8b949e]" /></div>
                          <div className="min-w-0"><p className="text-white text-body font-bold truncate">{device.name}</p><p className="text-[#8b949e] text-meta">{device.location}{device.door && <>{device.location ? " · " : ""}{device.door.doors.length ? `${device.door.part === "controller" ? "Doors" : "Door"}: ${device.door.doors.join(", ")}` : <span className="text-amber-400">No door yet</span>}</>}</p></div>
                          <div className="col-span-2 flex flex-wrap gap-2 sm:contents">
                          <select value={device.assignee || ""} onChange={(e) => assignDevice(zone.id, device, e.target.value)} className="flex-1 min-w-[120px] sm:min-w-0 sm:w-full h-7 rounded-xl px-2 text-meta font-bold cursor-pointer truncate" style={{ ...G.input, background: "#0d1117", color: device.assignee ? "#e6edf3" : "#8b949e" }} title="Assigned to">
                            <option value="">Unassigned</option>
                            {device.assignee && !TEAM_ALPHABETICAL.some((t) => t.name === device.assignee) && <option value={device.assignee}>{device.assignee}</option>}
                            {TEAM_ALPHABETICAL.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                          </select>
                          {showContractor && (
                            <select value={device.subcontractorId || ""} onChange={(e) => assignContractor(zone.id, device, e.target.value)} className="flex-1 min-w-[120px] sm:min-w-0 sm:w-full h-7 rounded-xl px-2 text-meta font-bold cursor-pointer truncate" style={{ ...G.input, background: "#0d1117", color: device.subcontractorId ? "#e6edf3" : "#8b949e" }} title="Contractor (sees this device on the portal)">
                              <option value="">No contractor</option>
                              {projectSubs[project.id].map((s) => <option key={s.id} value={s.id}>{s.contractorCompanyName || s.name}</option>)}
                            </select>
                          )}
                          <select value={device.status} onChange={(e) => { const z = projectZones.find(z => z.devices.some(d => d.id === device.id)); if (z) updateStatus(z.id, device, e.target.value as InstallStatus); }} className={clsx("flex-1 min-w-[120px] sm:w-full h-7 rounded-xl border px-2 text-meta font-extrabold appearance-none cursor-pointer", meta.bg, meta.color)} style={{ background: "#0d1117" }}>
                            {Object.entries(STATUS_META).map(([val, m]) => (<option key={val} value={val} style={{ background: "#0d1117", color: "#e6edf3" }}>{m.label}</option>))}
                          </select>
                          </div>
                        </div>
                        <div className="px-3 pb-3 pl-[52px] flex items-center gap-2 flex-wrap" data-tour="it-device-photo">
                          {(device.installedPhotos || []).map((p, i) => <img key={i} src={fileHref(p)} alt="" className="w-12 h-12 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.10)" }} />)}
                          <button onClick={() => { const z = projectZones.find(z => z.devices.some(d => d.id === device.id)); if (!z) return; const item = commItemFor(project.id, device.id); if (item) setCommAsBuilt({ projectId: project.id, item, zoneId: z.id }); else setAsBuiltFor({ zoneId: z.id, device }); }} className="inline-flex items-center gap-1 text-meta text-violet-400 cursor-pointer" title={device.asBuilt?.serialNumber ? `S/N ${device.asBuilt.serialNumber}` : "Record serial, MAC, IP, firmware and warranty"}>
                            <ClipboardList className="w-3 h-3" /> {device.asBuilt?.serialNumber ? `S/N ${device.asBuilt.serialNumber}` : "As-built details"}
                          </button>
                          {device.inventoryUnitId ? <span className="inline-flex items-center gap-1 text-meta text-emerald-400" title="An inventory unit is installed as this device"><Package className="w-3 h-3" /> From inventory</span>
                            : device.status === "complete" && <button onClick={() => { const z = projectZones.find(z => z.devices.some(d => d.id === device.id)); if (z) offerUnits(z.id, device, true); }} className="inline-flex items-center gap-1 text-meta text-emerald-400 cursor-pointer"><Package className="w-3 h-3" /> Pick inventory unit</button>}
                          <label className="inline-flex items-center gap-1 text-meta text-blue-400 cursor-pointer">
                            {uploadingDevicePhoto === device.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />} {uploadingDevicePhoto === device.id ? "Uploading…" : "Add as-installed photo"}
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => { const z = projectZones.find(z => z.devices.some(d => d.id === device.id)); if (z) handleDevicePhotoUpload(project.id, z.id, device.id, e); }} disabled={uploadingDevicePhoto === device.id} />
                          </label>
                          <button onClick={() => { const z = projectZones.find(z => z.devices.some(d => d.id === device.id)); if (z) setRemoveFor({ zoneId: z.id, device }); }} className="inline-flex items-center gap-1 text-meta text-rose-400 cursor-pointer ml-auto"><Trash2 className="w-3 h-3" /> Remove</button>
                        </div>
                        {(() => { const item = commItemFor(project.id, device.id); return item && <div className="px-3 pb-3 pl-[52px]" data-tour="it-commissioning"><CommissioningControls ctl={comm} projectId={project.id} item={item} /></div>; })()}
                      </div>
                    );
                  })}
                      </div>
                    );
                  })}
                  {isExpanded && statusFilter === "all" && !mineOnly && (() => {
                    const ids = new Set(projectZones.flatMap((z) => z.devices.map((d) => d.id)));
                    const byHand = (comm.items[project.id] ?? []).filter((i) => !i.deviceId || !ids.has(i.deviceId));
                    return <HandAddedDevices ctl={comm} projectId={project.id} items={byHand} onAsBuilt={(item) => setCommAsBuilt({ projectId: project.id, item })} />;
                  })()}
                </div>
              );
            })}
              </div>
              </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
