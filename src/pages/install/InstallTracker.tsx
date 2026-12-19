import { useCallback, useEffect, useMemo, useState } from "react";
import { ItemGone } from "../../components/NoAccess";
import { toast } from "sonner";
import { AlertTriangle, AppWindow, Camera, CheckCircle2, CheckSquare, ChevronDown, ChevronRight, CloudUpload, Cpu, DoorOpen, Key, PanelRight, Phone, RotateCcw, Search, Server, X, Zap } from "lucide-react";
import { clsx } from "clsx";
import { API, ApiError } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useRole, useSessionUser } from "../../lib/contexts";
import type { ProjectConstraint, IconType, InstallStatus, InstallZone, InventoryItem, Page, Project, TutorialStep, AsBuilt, InstallDevice, Subcontractor, DoorInput, CommissioningItem } from "../../types";
import { cacheData, isNetworkError, readCachedData, submit } from "../../lib/offlineQueue";
import { AsBuiltModal } from "../../components/AsBuiltModal";
import { CamsSendModal } from "./CamsSendModal";
import { ConstraintsPanel } from "../../components/Constraints";
import { RemoveDeviceModal } from "./RemoveDeviceModal";
import { NoSiteDevicesModal } from "./NoSiteDevicesModal";
import { UnitPickerModal } from "./UnitPickerModal";
import { HandAddedDevices, useCommissioning } from "./Commissioning";
import { DevicePanel, STATUS_BUTTONS, STATUS_LABEL, StatusButtons, TYPE_LABEL } from "./DevicePanel";

export const STATUS_META: Record<InstallStatus, { label: string; color: string; bg: string; icon: IconType }> = {
  complete: { label: "Complete", color: "text-emerald-400", bg: "bg-emerald-500/12", icon: CheckCircle2 },
  "in-progress": { label: "In Progress", color: "text-blue-400", bg: "bg-blue-500/12", icon: STATUS_BUTTONS[1].icon },
  failed: { label: "Failed", color: "text-rose-400", bg: "bg-rose-500/12", icon: AlertTriangle },
  pending: { label: "Pending", color: "text-muted", bg: "bg-ink/[0.04]", icon: STATUS_BUTTONS[0].icon },
};

export const INSTALL_TRACKER_STEPS: TutorialStep[] = [
  { target: "it-progress", title: "Overall Progress", description: "Percent complete across every project listed here (every project at the Installation or Commissioning stage, in one A–Z list)." },
  { target: "it-filter", title: "Search and filters", description: "Search by device name, model, serial or IP, and filter by project, site, status or who it's assigned to (Only mine shows yours). Your filters and the projects you have open are remembered for next time. Reset clears them." },
  { target: "it-project-row", title: "Projects & Sites", description: "Each project shows its client, % complete and counts. Click it to open its sites; each site has its own progress and can be collapsed. Send to CAMS sends the project's Complete devices to CAMS. Tasks are added from the project's Tasks or from My Tasks." },
  { target: "it-device-row", title: "Devices", description: "Tap Not started, In progress or Complete to set a device's status. Click the row for its details: assignee, as-built details (serial, MAC, IP, the camera login for cameras, staff only, and door details for door parts), the inventory unit, as-installed photos, In CAMS and notes. Tick rows (or a whole site) to set the status or assign them all at once. Devices go to CAMS only when you press Send to CAMS, and only Complete ones; press it again to send changed details." },
];

// The stages whose projects this page lists (in one A–Z list, EEST-054) — the same projects CAMS mobile shows as jobs.
export const INSTALL_PAGE_STAGES = [
  { id: "installation", label: "Installation" },
  { id: "commissioning", label: "Commissioning" },
] as const;
const onInstallPage = (p: Project) => p.pipelineType === "project" && INSTALL_PAGE_STAGES.some((s) => s.id === p.projectStage);
// Project Detail's "Installation" quick action sets this so the page opens with that project expanded.
export const INSTALL_EXPAND_PROJECT_KEY = "install_expand_project_id";

// EEST-047: filters, open projects and collapsed sites, remembered per person on this device.
interface InstallView { project: string; site: string; status: InstallStatus | "all" | "blocked"; assignee: string; open: string[]; closedSites: string[] }
const DEFAULT_VIEW: InstallView = { project: "", site: "", status: "all", assignee: "", open: [], closedSites: [] };
const MINE = "__mine__";
const NOBODY = "__none__";
const viewKey = (who: string) => `install_view:${who.trim().toLowerCase() || "me"}`;
const readView = (who: string): InstallView => {
  try { const v = JSON.parse(localStorage.getItem(viewKey(who)) || "null"); return v && typeof v === "object" ? { ...DEFAULT_VIEW, ...v } : DEFAULT_VIEW; }
  catch { return DEFAULT_VIEW; }
};
const siteKey = (z: InstallZone) => z.siteId || `name:${z.name.toLowerCase()}`;
const siteLabel = (z: InstallZone) => (!z.siteId && z.name === "Unassigned" ? "No site" : z.name);
const errorText = (err: unknown, fallback: string) => ((err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null)) || fallback;
const countsOf = (devices: InstallDevice[]) => {
  const c = { pending: 0, "in-progress": 0, complete: 0, failed: 0 } as Record<InstallStatus, number>;
  for (const d of devices) c[d.status] = (c[d.status] ?? 0) + 1;
  return c;
};
const pctOf = (devices: InstallDevice[]) => (devices.length ? Math.round((devices.filter((d) => d.status === "complete").length / devices.length) * 100) : 0);

function Bar({ pct, className }: { pct: number; className?: string }) {
  return <div className={clsx("relative rounded-full overflow-hidden", className)} style={{ background: "rgba(var(--ink),0.07)" }}><div className="absolute left-0 top-0 h-full bg-gradient-to-r from-blue-600 to-emerald-500 rounded-full" style={{ width: `${pct}%` }} /></div>;
}

export function InstallTracker({ navigate: _navigate }: { navigate: (p: Page) => void }) {
  useAutoTutorial("install-tracker", INSTALL_TRACKER_STEPS);
  const tech = isTechRole(useRole());
  const session = useSessionUser();
  const who = session.email || session.name;
  const myName = session.name.trim().toLowerCase();
  const [projects, setProjects] = useState<Project[]>([]);
  const [zones, setZones] = useState<InstallZone[]>([]);
  const [loading, setLoading] = useState(true);

  // The remembered view. Project Detail's "Installation" opens its project; My Tasks (EEST-032) links
  // here with ?mine=1 to show only the devices assigned to you.
  // EEST-054: the project opened from Project Detail stays at the top of the list.
  const [pinnedProject] = useState(() => localStorage.getItem(INSTALL_EXPAND_PROJECT_KEY));
  const [view, setView] = useState<InstallView>(() => {
    const v = readView(who);
    const expand = localStorage.getItem(INSTALL_EXPAND_PROJECT_KEY);
    localStorage.removeItem(INSTALL_EXPAND_PROJECT_KEY);
    const mine = localStorage.getItem("install_mine_only") === "1";
    localStorage.removeItem("install_mine_only");
    return { ...v, ...(expand ? { open: [...v.open.filter((id) => id !== expand), expand] } : {}), ...(mine ? { assignee: MINE } : {}) };
  });
  useEffect(() => { try { localStorage.setItem(viewKey(who), JSON.stringify(view)); } catch { /* storage full or off */ } }, [view, who]);
  const patchView = (patch: Partial<InstallView>) => setView((v) => ({ ...v, ...patch }));
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const [uploadingDevicePhoto, setUploadingDevicePhoto] = useState<string | null>(null);
  // Send to CAMS is offered only when the server has CAMS credentials.
  const [camsConfigured, setCamsConfigured] = useState(false);
  const [camsProject, setCamsProject] = useState<Project | null>(null);
  // INT-24: how many devices have no site (admins see a banner and can fix them).
  const [noSiteCount, setNoSiteCount] = useState(0);
  const [noSiteOpen, setNoSiteOpen] = useState(false);
  const loadNoSite = useCallback(() => { API.install.noSiteDevices().then((r) => setNoSiteCount(r.devices.length)).catch(() => {}); }, []);
  useEffect(() => { API.cams.status().then((s) => setCamsConfigured(s.configured)).catch(() => {}); }, []);
  // EEST-053: only technicians can be assigned devices (admins are never options).
  const [technicians, setTechnicians] = useState<string[]>([]);
  useEffect(() => { API.install.assignees().then((r) => setTechnicians(r.technicians)).catch(() => {}); }, []);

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
  useEffect(() => { if (!tech) loadNoSite(); }, [tech, loadNoSite]);
  // INT-13: open constraints and the devices each blocks ("Blocked: Manlift required").
  const [constraints, setConstraints] = useState<ProjectConstraint[]>([]);
  const loadConstraints = useCallback(() => { API.constraints.active().then(setConstraints).catch(() => {}); }, []);
  useEffect(() => { loadConstraints(); }, [loadConstraints]);
  const blockedBy = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of constraints) for (const id of c.blockedDeviceIds) m.set(id, [...(m.get(id) || []), c.title]);
    return m;
  }, [constraints]);
  const [constraintsOpen, setConstraintsOpen] = useState<string[]>([]);
  // A device link (/install?project=&device=, EEST-008): open its project, scroll to it, or say it's gone.
  const [focusDevice, setFocusDevice] = useState(() => { const d = localStorage.getItem("install_focus_device"); localStorage.removeItem("install_focus_device"); return d; });
  const [goneDevice, setGoneDevice] = useState(false);
  useEffect(() => {
    if (!focusDevice || loading) return;
    const zone = zones.find((z) => z.devices.some((d) => d.id === focusDevice));
    if (zone) {
      setView((v) => ({ ...v, open: zone.projectId && !v.open.includes(zone.projectId) ? [...v.open, zone.projectId] : v.open, closedSites: v.closedSites.filter((k) => k !== `${zone.projectId}:${siteKey(zone)}`) }));
      setTimeout(() => document.getElementById(`device-${focusDevice}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 150);
    } else setGoneDevice(true);
    const t = setTimeout(() => setFocusDevice(null), 4000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);
  // Changes made elsewhere (e.g. from the CAMS mobile app) show up without a manual reload.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") { API.install.zones().then((z) => { setZones(z); cacheData("install", { projects, zones: z }); }).catch(() => {}); loadConstraints(); } };
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [projects, loadConstraints]);

  const [asBuiltFor, setAsBuiltFor] = useState<{ zoneId: string; device: InstallDevice } | null>(null);
  // Commissioning (EEST-039): loaded for each open project; devices from the tracker join its checklist.
  const comm = useCommissioning();
  const { load: loadCommissioning } = comm;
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
    } catch (err) { toast.error(errorText(err, "Failed to save as-built details")); }
  };
  const openAsBuilt = (projectId: string, zoneId: string, device: InstallDevice) => {
    const item = commItemFor(projectId, device.id);
    if (item) setCommAsBuilt({ projectId, item, zoneId }); else setAsBuiltFor({ zoneId, device });
  };

  const setDevice = (zoneId: string, deviceId: string, patch: Partial<InstallDevice>) =>
    setZones((prev) => prev.map((z) => z.id !== zoneId ? z : { ...z, devices: z.devices.map((d) => d.id !== deviceId ? d : { ...d, ...patch }) }));

  // Picking the inventory unit installed as a device (from its panel, or offered when it's completed).
  const [unitPick, setUnitPick] = useState<{ zoneId: string; device: InstallDevice; units: InventoryItem[]; others: InventoryItem[]; matchedModel: boolean } | null>(null);
  const [unitBusy, setUnitBusy] = useState(false);
  const offerUnits = async (zoneId: string, device: InstallDevice, openNow: boolean) => {
    try {
      const { units, others = [], matchedModel } = await API.install.unitCandidates(zoneId, device.id);
      const pick = { zoneId, device, units, others, matchedModel };
      if (openNow) setUnitPick(pick);
      // A one-tap Complete isn't interrupted: the offer waits in a toast.
      else if (units.length > 0) toast.message(`${device.name} is complete`, { description: "Pick the inventory unit installed as it?", action: { label: "Pick unit", onClick: () => setUnitPick(pick) } });
    } catch { if (openNow) toast.error("Couldn't load inventory units"); }
  };
  const pickUnit = async (unit: InventoryItem) => {
    if (!unitPick) return;
    setUnitBusy(true);
    try {
      const r = await API.install.installUnit(unitPick.zoneId, unitPick.device.id, unit.id);
      setDevice(unitPick.zoneId, unitPick.device.id, { asBuilt: r.asBuilt, inventoryUnitId: r.inventoryUnitId });
      toast.success(`S/N ${unit.serialNumber || "—"} marked installed`);
      setUnitPick(null);
    } catch (err) { toast.error(errorText(err, "Failed to install unit")); }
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
      setPanelFor(null);
    } catch (err) { toast.error(errorText(err, "Failed to remove device")); }
    finally { setRemoving(false); }
  };

  const updateStatus = async (zoneId: string, device: InstallDevice, status: InstallStatus) => {
    setDevice(zoneId, device.id, { status });
    try {
      const result = await submit({ kind: "request", label: "install status", path: `/install/zones/${zoneId}/devices/${device.id}`, method: "PATCH", body: { status } });
      if (status === "complete" && !device.inventoryUnitId && !result.queued) offerUnits(zoneId, device, false);
    } catch { toast.error("Failed to save device status"); fetchData(); }
  };

  // Contractor companies on each open project (F25): a device can be given to one, so that company's
  // portal users can mark it installed and add photos. Admins only.
  const [projectSubs, setProjectSubs] = useState<Record<string, Subcontractor[]>>({});
  const openKey = view.open.join(",");
  useEffect(() => {
    for (const id of view.open) {
      if (!projects.some((p) => p.id === id)) continue;
      loadCommissioning(id);
      if (!tech && !projectSubs[id]) API.subcontractors.list(id).then((subs) => setProjectSubs((p) => ({ ...p, [id]: subs.filter((s) => s.contractorCompanyId) }))).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, projects, tech, loadCommissioning]);
  const assignContractor = async (zoneId: string, device: InstallDevice, subcontractorId: string) => {
    setDevice(zoneId, device.id, { subcontractorId: subcontractorId || undefined });
    try { await API.install.assignContractor(zoneId, device.id, subcontractorId || null); }
    catch (err) { toast.error(errorText(err, "Failed to assign the contractor")); fetchData(); }
  };
  const assignDevice = async (zoneId: string, device: InstallDevice, assignee: string) => {
    setDevice(zoneId, device.id, { assignee });
    try { await API.install.assignDevice(zoneId, device.id, assignee); }
    catch (err) { toast.error(errorText(err, "Failed to assign device")); fetchData(); }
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

  // The device whose panel is open, and the ticked devices (device id → its zone id) for the bulk bar.
  const [panelFor, setPanelFor] = useState<{ zoneId: string; deviceId: string } | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const selectedCount = Object.keys(selected).length;
  const [bulkBusy, setBulkBusy] = useState(false);
  const toggleSelected = (zoneId: string, deviceId: string) => setSelected((s) => { const n = { ...s }; if (n[deviceId]) delete n[deviceId]; else n[deviceId] = zoneId; return n; });
  const runBulk = async (change: { status?: InstallStatus; assignee?: string }) => {
    const devices = Object.entries(selected).map(([deviceId, zoneId]) => ({ zoneId, deviceId }));
    if (!devices.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      const r = await API.install.bulk({ devices, ...change });
      const ids = new Set(devices.map((d) => d.deviceId));
      setZones((prev) => prev.map((z) => ({ ...z, devices: z.devices.map((d) => (ids.has(d.id) ? { ...d, ...change } : d)) })));
      toast.success(change.status ? `${r.updated} device${r.updated === 1 ? "" : "s"} set to ${STATUS_LABEL[change.status]}` : change.assignee ? `${r.updated} device${r.updated === 1 ? "" : "s"} assigned to ${change.assignee}` : `${r.updated} device${r.updated === 1 ? "" : "s"} unassigned`);
      setSelected({});
    } catch (err) { toast.error(errorText(err, "Failed to update the devices")); fetchData(); }
    finally { setBulkBusy(false); }
  };

  const typeIcons: Record<string, IconType> = { camera: Camera, access: Key, nvr: Cpu, door: DoorOpen, panel: PanelRight, power: Zap, server: Server, intercom: Phone, software: AppWindow };

  // Filtering: search (name, model, serial, IP), project, site, status and assignee.
  const matches = useMemo(() => (z: InstallZone, d: InstallDevice) => {
    if (view.status === "blocked") { if (!blockedBy.has(d.id) || d.status === "complete") return false; }
    else if (view.status !== "all" && d.status !== view.status) return false;
    if (view.site && siteKey(z) !== view.site) return false;
    const who = (d.assignee || "").trim().toLowerCase();
    if (view.assignee === MINE && who !== myName) return false;
    if (view.assignee === NOBODY && who) return false;
    if (view.assignee && view.assignee !== MINE && view.assignee !== NOBODY && d.assignee !== view.assignee) return false;
    if (q) {
      const hay = [d.name, d.model, d.asBuilt?.serialNumber, d.asBuilt?.ipAddress].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }, [view.status, view.site, view.assignee, q, myName, blockedBy]);
  const deviceFiltered = !!q || view.status !== "all" || !!view.site || !!view.assignee;
  const anyFilter = deviceFiltered || !!view.project;

  if (loading) return (<div className="px-3 md:px-5 py-4 md:py-6 space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-32 rounded-2xl" /><Skeleton className="h-48 rounded-2xl" /></div>);

  // Counts cover only the projects listed here.
  const listedIds = new Set(projects.map((p) => p.id));
  const listedZones = zones.filter((z) => z.projectId && listedIds.has(z.projectId));
  const allDevices = listedZones.flatMap((z) => z.devices);
  const totals = countsOf(allDevices);
  const total = allDevices.length;
  const pct = pctOf(allDevices);
  const siteOptions = [...new Map(listedZones.filter((z) => !view.project || z.projectId === view.project).map((z) => [siteKey(z), siteLabel(z)])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const anyFailed = totals.failed > 0;
  const visibleProjects = projects.filter((p) => (!view.project || p.id === view.project) && (!deviceFiltered || listedZones.some((z) => z.projectId === p.id && z.devices.some((d) => matches(z, d)))));
  const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const orderedProjects = [...visibleProjects].sort((a, b) => Number(b.id === pinnedProject) - Number(a.id === pinnedProject) || byName.compare(a.name, b.name) || a.id.localeCompare(b.id));
  const toggleProject = (id: string) => patchView({ open: view.open.includes(id) ? view.open.filter((x) => x !== id) : [...view.open, id] });
  const toggleSite = (k: string) => patchView({ closedSites: view.closedSites.includes(k) ? view.closedSites.filter((x) => x !== k) : [...view.closedSites, k] });
  const resetFilters = () => { setQuery(""); patchView({ project: "", site: "", status: "all", assignee: "" }); };

  const panelZone = panelFor ? zones.find((z) => z.id === panelFor.zoneId) : undefined;
  const panelDevice = panelZone?.devices.find((d) => d.id === panelFor?.deviceId);
  const panelProject = panelZone ? projects.find((p) => p.id === panelZone.projectId) : undefined;
  const selectCls = "h-10 rounded-xl px-2 text-body font-bold cursor-pointer min-w-0";
  const selectStyle = (on: boolean) => ({ ...G.input, background: "var(--color-canvas)", color: on ? "var(--color-fg)" : "var(--color-muted)" });

  return (
    <div className={clsx("px-3 md:px-5 py-4 md:py-6 max-w-[1600px] mx-auto w-full", selectedCount > 0 && "pb-28")}>
      {goneDevice && <ItemGone what="device" actionLabel="See the installation list" onAction={() => setGoneDevice(false)} />}
      {camsProject && <CamsSendModal projectId={camsProject.id} projectName={camsProject.name} onClose={() => setCamsProject(null)} onSent={() => { API.install.zones().then(setZones).catch(() => {}); }} onFixSites={() => { setCamsProject(null); setNoSiteOpen(true); }} />}
      {noSiteOpen && <NoSiteDevicesModal onClose={() => setNoSiteOpen(false)} onSaved={() => { setNoSiteOpen(false); loadNoSite(); fetchData(); }} />}
      {unitPick && <UnitPickerModal deviceName={unitPick.device.name} units={unitPick.units} others={unitPick.others} matchedModel={unitPick.matchedModel} busy={unitBusy} onPick={pickUnit} onClose={() => setUnitPick(null)} />}
      {removeFor && <RemoveDeviceModal device={removeFor.device} busy={removing} onConfirm={removeDevice} onClose={() => setRemoveFor(null)} />}
      {commAsBuilt && <AsBuiltModal deviceName={commAsBuilt.item.deviceName} value={commAsBuilt.item.asBuilt} camsKind={commAsBuilt.item.camsKind} camsDetails={commAsBuilt.item.camsDetails} door={commAsBuilt.item.door} zoneDoors={commAsBuilt.item.zoneDoors} onClose={() => setCommAsBuilt(null)} onSave={(v, d, dr) => saveCommAsBuilt(v, d, dr)} />}
      {asBuiltFor && <AsBuiltModal deviceName={asBuiltFor.device.name} value={asBuiltFor.device.asBuilt} camsKind={asBuiltFor.device.door ? "door" : undefined} door={asBuiltFor.device.door} zoneDoors={zones.find((z) => z.id === asBuiltFor.zoneId)?.doors} onClose={() => setAsBuiltFor(null)} onSave={(v, _d, door) => saveAsBuilt(asBuiltFor.zoneId, asBuiltFor.device.id, v, door)} />}
      {panelFor && panelZone && panelDevice && panelProject && !asBuiltFor && !commAsBuilt && !unitPick && !removeFor && (
        <DevicePanel device={panelDevice} siteName={siteLabel(panelZone)} projectName={panelProject.name} tech={tech} technicians={technicians} subs={projectSubs[panelProject.id] ?? []}
          commItem={commItemFor(panelProject.id, panelDevice.id)} ctl={comm} projectId={panelProject.id} uploading={uploadingDevicePhoto === panelDevice.id}
          onStatus={(s) => updateStatus(panelZone.id, panelDevice, s)} onAssign={(n) => assignDevice(panelZone.id, panelDevice, n)} onContractor={(id) => assignContractor(panelZone.id, panelDevice, id)}
          onAsBuilt={() => openAsBuilt(panelProject.id, panelZone.id, panelDevice)} onPickUnit={() => offerUnits(panelZone.id, panelDevice, true)}
          onPhoto={(e) => handleDevicePhotoUpload(panelProject.id, panelZone.id, panelDevice.id, e)} onRemove={() => setRemoveFor({ zoneId: panelZone.id, device: panelDevice })} onClose={() => setPanelFor(null)} />
      )}
      <div className="mb-4 md:mb-6 flex items-center justify-between">
        <div><h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">Installation</h1><p className="text-muted text-body mt-0.5">{projects.length} project{projects.length === 1 ? "" : "s"} · {total} devices across {new Set(listedZones.map((z) => z.siteId || z.id)).size} sites</p></div>
      </div>
      {!tech && noSiteCount > 0 && (
        <div role="status" className="mb-4 rounded-xl px-4 py-2.5 flex items-center gap-2 text-body" style={{ ...G.subtle, borderLeft: "3px solid var(--color-solid-amber)" }}>
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden />
          <span className="text-fg">{noSiteCount} device{noSiteCount === 1 ? " has" : "s have"} no site</span>
          <span className="text-muted" aria-hidden>·</span>
          <button onClick={() => setNoSiteOpen(true)} className="text-blue-400 font-bold underline cursor-pointer">Fix</button>
        </div>
      )}
      {projects.length === 0 ? <EmptyState icon={CheckSquare} title="No active installs" description="Projects at the Installation or Commissioning stage appear here, in one list." /> : (
        <>
          <div data-tour="it-progress" className="rounded-2xl p-4 md:p-5 mb-4" style={G.card}>
            <div className="flex flex-col md:flex-row md:items-center justify-between mb-4 gap-3">
              <div><p className="text-ink text-[1.8rem] md:text-[2.2rem] font-extrabold">{pct}%</p><p className="text-muted text-meta">{totals.complete} of {total} complete</p></div>
              <div className={clsx("grid gap-3", anyFailed ? "grid-cols-4" : "grid-cols-3")}>
                {[
                  { label: "Complete", count: totals.complete, color: "text-emerald-400" },
                  { label: "In progress", count: totals["in-progress"], color: "text-blue-400" },
                  { label: "Not started", count: totals.pending, color: "text-muted" },
                  ...(anyFailed ? [{ label: "Failed", count: totals.failed, color: "text-rose-400" }] : []),
                ].map((s) => (<div key={s.label}><p className={clsx("text-[1.3rem] font-extrabold", s.color)}>{s.count}</p><p className="text-muted text-meta">{s.label}</p></div>))}
              </div>
            </div>
            <Bar pct={pct} className="w-full h-3" />
          </div>

          {/* One toolbar: search, project, site, status, assignee and reset (EEST-047). */}
          <div data-tour="it-filter" className="flex flex-wrap items-center gap-2 mb-4">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, model, serial or IP" className="w-full h-10 rounded-xl pl-9 pr-9 text-body text-ink" style={G.input} aria-label="Search devices" />
              {query && <button onClick={() => setQuery("")} className="absolute right-0 top-0 z-10 w-10 h-10 flex items-center justify-center text-muted hover:text-ink cursor-pointer" aria-label="Clear search"><X className="w-4 h-4" /></button>}
            </div>
            <select value={view.project} onChange={(e) => patchView({ project: e.target.value, site: "" })} className={clsx(selectCls, "max-w-[220px]")} style={selectStyle(!!view.project)} aria-label="Project">
              <option value="">All projects</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={view.site} onChange={(e) => patchView({ site: e.target.value })} className={clsx(selectCls, "max-w-[200px]")} style={selectStyle(!!view.site)} aria-label="Site">
              <option value="">All sites</option>
              {siteOptions.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <select value={view.status} onChange={(e) => patchView({ status: e.target.value as InstallView["status"] })} className={selectCls} style={selectStyle(view.status !== "all")} aria-label="Status">
              <option value="all">All statuses</option>
              {STATUS_BUTTONS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              {(anyFailed || view.status === "failed") && <option value="failed">Failed</option>}
              <option value="blocked">Blocked</option>
            </select>
            <select value={view.assignee} onChange={(e) => patchView({ assignee: e.target.value })} className={clsx(selectCls, "max-w-[200px]")} style={selectStyle(!!view.assignee)} aria-label="Assigned to">
              <option value="">Anyone</option>
              <option value={MINE}>Only mine</option>
              <option value={NOBODY}>Unassigned</option>
              {view.assignee && view.assignee !== MINE && view.assignee !== NOBODY && !technicians.includes(view.assignee) && <option value={view.assignee}>{view.assignee}</option>}
              {technicians.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            {anyFilter && <button onClick={resetFilters} className="h-10 px-3 rounded-xl text-body font-bold text-fg-2 hover:text-ink cursor-pointer flex items-center gap-1.5" style={G.btn}><RotateCcw className="w-4 h-4" /> Reset</button>}
          </div>

          {visibleProjects.length === 0 ? (
            <div className="rounded-2xl p-8 text-center" style={G.card}>
              <p className="text-ink text-body font-bold">No devices match these filters.</p>
              <button onClick={resetFilters} className="mt-3 h-10 px-4 rounded-xl text-body font-bold text-blue-400 cursor-pointer" style={G.btn}>Reset filters</button>
            </div>
          ) : (
          <div className="space-y-3">
            {/* EEST-054: one list of every project, A–Z (the one opened from Project Detail first). */}
            {orderedProjects.map((project) => {
              const projectZones = zones.filter((z) => z.projectId === project.id);
              const projectDevices = projectZones.flatMap((z) => z.devices);
              const c = countsOf(projectDevices);
              const ppct = pctOf(projectDevices);
              // A search opens every project with a match (without changing what's remembered).
              const isOpen = view.open.includes(project.id) || (!!q && deviceFiltered);
              const clientCode = projectZones.find((z) => z.clientCode)?.clientCode;
              const openConstraints = constraints.filter((k) => k.projectId === project.id);
              const showConstraints = constraintsOpen.includes(project.id);
              return (
                <div key={project.id} data-tour="it-project-row" className="rounded-2xl overflow-hidden" style={G.card}>
                  <div className="w-full flex items-center gap-2 md:gap-3 px-3 md:px-4 py-2">
                    <button onClick={() => toggleProject(project.id)} className="flex-1 min-w-0 flex items-center gap-3 cursor-pointer min-h-[52px] text-left" aria-expanded={isOpen}>
                      {isOpen ? <ChevronDown className="w-4 h-4 text-muted flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted flex-shrink-0" />}
                      <div className="flex-1 min-w-0">
                        <p className="text-ink text-[14px] font-extrabold truncate">{project.name}{clientCode && <span className="ml-2 text-label font-extrabold px-1.5 py-0.5 rounded-md text-fg-2 align-middle" style={{ background: "rgba(var(--ink),0.08)" }}>{clientCode}</span>}</p>
                        <p className="text-muted text-meta truncate">{c.pending} not started · {c["in-progress"]} in progress · {c.complete} complete{c.failed ? ` · ${c.failed} failed` : ""}</p>
                        {openConstraints.length > 0 && <p className="text-amber-300 text-meta font-bold truncate">Waiting on: {openConstraints.map((k) => k.title).join(" · ")}</p>}
                      </div>
                      <div className="hidden sm:flex items-center gap-2 flex-shrink-0 w-40"><Bar pct={ppct} className="flex-1 h-2" /><span className="text-ink text-meta font-extrabold w-9 text-right">{ppct}%</span></div>
                    </button>
                    <button onClick={() => setConstraintsOpen((o) => (o.includes(project.id) ? o.filter((x) => x !== project.id) : [...o, project.id]))} aria-expanded={showConstraints}
                      className={clsx("flex items-center gap-1.5 h-10 px-3 rounded-xl text-meta font-extrabold cursor-pointer flex-shrink-0", openConstraints.length ? "text-amber-300" : "text-fg-2 hover:text-ink")}
                      style={openConstraints.length ? { background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.35)" } : G.btn}
                      title={openConstraints.length ? openConstraints.map((k) => k.title).join("\n") : "Constraints: what this project is waiting on"}>
                      <AlertTriangle className="w-3.5 h-3.5" /><span className="hidden md:inline">{openConstraints.length ? `${openConstraints.length} constraint${openConstraints.length === 1 ? "" : "s"}` : "Constraints"}</span>{openConstraints.length > 0 && <span className="md:hidden">{openConstraints.length}</span>}
                    </button>
                    {camsConfigured && <button onClick={() => setCamsProject(project)} className="flex items-center gap-1.5 h-10 px-3 rounded-xl text-meta font-extrabold text-fg-2 hover:text-ink cursor-pointer flex-shrink-0" style={G.btn} title="Send this project's completed devices to CAMS"><CloudUpload className="w-4 h-4" /><span className="hidden md:inline">Send to CAMS</span></button>}
                  </div>
                  {showConstraints && <ConstraintsPanel compact projectId={project.id} onChanged={loadConstraints} />}
                  {isOpen && <div className="sm:hidden px-4 pb-2 flex items-center gap-2"><Bar pct={ppct} className="flex-1 h-2" /><span className="text-ink text-meta font-extrabold">{ppct}%</span></div>}
                  {isOpen && projectZones.length === 0 && <p className="px-4 py-3 text-muted text-meta" style={{ borderTop: "1px solid rgba(var(--ink),0.06)" }}>No sites or devices on this project yet. Add them from the project's Assets.</p>}
                  {isOpen && projectZones.map((zone) => {
                    const zoneDevices = zone.devices.filter((d) => matches(zone, d));
                    if (deviceFiltered && zoneDevices.length === 0) return null;
                    const k = `${project.id}:${siteKey(zone)}`;
                    const siteOpen = !view.closedSites.includes(k) || (!!q && deviceFiltered);
                    const zc = countsOf(zone.devices);
                    const zpct = pctOf(zone.devices);
                    const allDone = zone.devices.length > 0 && zc.complete === zone.devices.length;
                    const ticked = zoneDevices.length > 0 && zoneDevices.every((d) => selected[d.id]);
                    const label = siteLabel(zone);
                    return (
                      <div key={zone.id}>
                        <div className="flex items-center gap-1 pr-3" style={{ borderTop: "1px solid rgba(var(--ink),0.06)", background: "rgba(var(--ink),0.02)" }}>
                          <label className="w-10 h-10 flex items-center justify-center cursor-pointer flex-shrink-0 ml-1" title={`Select every device shown in ${label}`}>
                            <input type="checkbox" checked={ticked} disabled={zoneDevices.length === 0} onChange={() => setSelected((s) => { const n = { ...s }; for (const d of zoneDevices) { if (ticked) delete n[d.id]; else n[d.id] = zone.id; } return n; })} className="w-4 h-4 cursor-pointer" />
                          </label>
                          <button onClick={() => toggleSite(k)} className="flex-1 min-w-0 flex items-center gap-2 min-h-[44px] cursor-pointer text-left" aria-expanded={siteOpen}>
                            {siteOpen ? <ChevronDown className="w-3.5 h-3.5 text-muted flex-shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-muted flex-shrink-0" />}
                            <span className="flex-1 min-w-0 truncate text-fg-2 text-label font-extrabold uppercase tracking-widest">{label} <span className="text-muted normal-case tracking-normal font-semibold">· {zc.complete} of {zone.devices.length} complete</span></span>
                            <span className="hidden sm:flex items-center gap-2 w-28 flex-shrink-0"><Bar pct={zpct} className="flex-1 h-1.5" /><span className="text-fg-2 text-label font-extrabold w-8 text-right">{zpct}%</span></span>
                          </button>
                        </div>
                        {siteOpen && (
                          <>
                            {zone.devices.length === 0 && <p className="px-4 py-3 text-muted text-meta" style={{ borderTop: "1px solid rgba(var(--ink),0.04)" }}>No devices at this site.</p>}
                            {allDone && !deviceFiltered && <p className="px-4 py-2 text-emerald-400 text-meta font-bold flex items-center gap-1.5" style={{ borderTop: "1px solid rgba(var(--ink),0.04)" }}><CheckCircle2 className="w-3.5 h-3.5" /> All devices in {label} are complete</p>}
                            {zoneDevices.map((device) => {
                              const TypeIcon = typeIcons[device.type] ?? Camera;
                              const inCams = !!(device.camsSentAt || commItemFor(project.id, device.id)?.camsSentAt);
                              const sub = [TYPE_LABEL[device.type] ?? device.type, device.model].filter(Boolean).join(" · ");
                              return (
                                <div key={device.id} id={`device-${device.id}`} data-tour="it-device-row" onClick={() => setPanelFor({ zoneId: zone.id, deviceId: device.id })}
                                  className="flex items-center gap-2 pr-2 md:pr-3 min-h-[52px] cursor-pointer hover:bg-ink/[0.03]"
                                  style={{ borderTop: "1px solid rgba(var(--ink),0.04)", ...(device.id === focusDevice ? { background: "rgba(59,130,246,0.12)" } : selected[device.id] ? { background: "rgba(59,130,246,0.07)" } : {}) }}>
                                  <label className="w-10 h-10 flex items-center justify-center cursor-pointer flex-shrink-0 ml-1" onClick={(e) => e.stopPropagation()} title="Select">
                                    <input type="checkbox" checked={!!selected[device.id]} onChange={() => toggleSelected(zone.id, device.id)} className="w-4 h-4 cursor-pointer" />
                                  </label>
                                  <div className="w-8 h-8 rounded-xl hidden sm:flex items-center justify-center flex-shrink-0" style={{ background: "rgba(var(--ink),0.04)" }}><TypeIcon className="w-3.5 h-3.5 text-muted" /></div>
                                  <p className="flex-1 min-w-0 truncate text-body"><span className="text-ink font-bold">{device.name}</span>{sub && <span className="text-muted hidden sm:inline"> · {sub}</span>}</p>
                                  {blockedBy.has(device.id) && device.status !== "complete" && <span className="max-w-[9rem] md:max-w-[14rem] truncate text-label font-extrabold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 flex-shrink-0" title={blockedBy.get(device.id)!.join("\n")}>Blocked: {blockedBy.get(device.id)![0]}</span>}
                                  {device.status === "failed" && <span className="text-label font-extrabold px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300 flex-shrink-0">Failed</span>}
                                  <span className={clsx("hidden lg:block w-36 truncate text-meta flex-shrink-0", device.assignee ? "text-fg-2" : "text-muted")} title="Assigned to">{device.assignee || "Unassigned"}</span>
                                  <span className={clsx("w-2.5 h-2.5 rounded-full flex-shrink-0", inCams ? "bg-sky-400" : "bg-transparent")} title={inCams ? "In CAMS" : undefined} aria-label={inCams ? "In CAMS" : undefined} />
                                  <StatusButtons value={device.status} onChange={(s) => updateStatus(zone.id, device, s)} />
                                </div>
                              );
                            })}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {isOpen && !deviceFiltered && (() => {
                    const ids = new Set(projectZones.flatMap((z) => z.devices.map((d) => d.id)));
                    const byHand = (comm.items[project.id] ?? []).filter((i) => !i.deviceId || !ids.has(i.deviceId));
                    return <HandAddedDevices ctl={comm} projectId={project.id} items={byHand} onAsBuilt={(item) => setCommAsBuilt({ projectId: project.id, item })} />;
                  })()}
                </div>
              );
            })}
          </div>
          )}
        </>
      )}

      {/* Bulk bar: the ticked devices' status or assignee, all at once. */}
      {selectedCount > 0 && (
        <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] max-w-[860px] rounded-2xl px-3 py-2 flex flex-wrap items-center gap-2" style={G.panel} role="region" aria-label="Bulk actions">
          <span className="text-ink text-body font-extrabold px-1">{selectedCount} selected</span>
          <div className="flex items-center gap-1">
            {STATUS_BUTTONS.map((b) => (
              <button key={b.id} disabled={bulkBusy} onClick={() => runBulk({ status: b.id })} className="h-10 px-2 sm:px-3 rounded-xl text-meta font-extrabold text-fg whitespace-nowrap cursor-pointer flex items-center gap-1 sm:gap-1.5 disabled:opacity-50" style={G.btn}><b.icon className="w-4 h-4 flex-shrink-0" /> {b.label}</button>
            ))}
          </div>
          <select value="" disabled={bulkBusy} onChange={(e) => { if (e.target.value) runBulk({ assignee: e.target.value === NOBODY ? "" : e.target.value }); }} className={clsx(selectCls, "flex-1 min-w-[150px]")} style={selectStyle(false)} aria-label="Assign selected devices">
            <option value="">Assign to…</option>
            <option value={NOBODY}>Unassigned</option>
            {technicians.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button onClick={() => setSelected({})} className="h-10 px-3 rounded-xl text-meta font-bold text-muted hover:text-ink cursor-pointer flex items-center gap-1" style={G.btn}><X className="w-4 h-4" /> Clear</button>
        </div>
      )}
    </div>
  );
}
