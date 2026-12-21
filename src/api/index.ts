import type { ConstraintInput, ProjectConstraint, AuditLogEntry, CatalogDevice, ChangeOrder, CommissioningItem, DocumentItem, InstallDevice, InstallStatus, InstallZone, InventoryActionInput, InventoryBatchAction, InventoryCategory, InventoryImportCheck, ProjectInventory, InventoryItem, InventoryItemDetail, ItemLocation, InventoryTransaction, NotificationItem, Project, ProjectAsset, Quote, QuoteLineItem, Subcontractor, SynthesisOverride, Task, MaintenanceItem, CamsTaskMessage, WorkbookAuditEntry, WorkbookSettings, AuditTarget, CalendarEvent, TeamMemberInfo, ClientContact, ClientDetail, ClientSlaInput, ClientMergePreview, ClientSite, ClientSummary, SearchResults, CamsPlan, CamsSendResult, CamsUnmatchedRequest, CamsClientLinks, CamsSyncStatus, ExportInfo, DashboardCharts, OpsDashboardData, ForecastField, ForecastRow, PoStage, PurchaseOrder, PurchaseOrderInput, PurchaseOrderItem, StockGroup, ReceivePreviewLine, OrderInventoryItem, OrderDocument, ContractorCompany, ContractorInput, NewContractorInput, ContractorProjectWork, ProjectWorkOptions, ContractorWorkResult, PortalAccess, PortalReviewUser, PortalUser, PaperworkRequest, CamsPortalUsers, CamsPortalRole, ClientLogos, ClientLogosInput, LogoFileKey, HandoverStatus, OrderDocType, OrderFileRead, OrderFileDiff, OrderFileApply, ImportColumns, ChangeOrderDocument, TaskPlan, TaskBucket, TaskBulkAction, EquipmentList, TaskDetails, TaskChecklistItem, TaskAttachment, TaskComment, MyTasksData, MyTasksHome, PrivateTask, SiteMatchingReport, NoSiteDevices, CamsSiteMatching, Lead, CamsSiteDevice, CamsDeviceNow, CamsOffline, DeviceSupplier, SupplierProduct, PhotoCutout } from "../types";

export const API_BASE = import.meta.env.VITE_API_URL || "/api";

// The server hands out uploaded files as signed "/api/files/…" URLs; in production the API is
// a different host from the frontend, so resolve them against the API origin.
export const fileHref = (url: string) => (url.startsWith("/api/") ? API_BASE.replace(/\/api\/?$/, "") + url : url);

export function getSessionEmail(): string | null {
  const token = localStorage.getItem("auth_token");
  if (!token || token.split(".").length !== 3) return null;
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.email === "string" ? payload.email : null;
  } catch { return null; }
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) { super(`API error: ${status}`); this.status = status; this.body = body; }
}

export class UnauthorizedError extends Error {
  constructor() { super("Unauthorized"); this.name = "UnauthorizedError"; }
}

// Set by AuthenticatedApp on mount so a 401 from anywhere (an authenticated poll like
// NotificationBell, a stale token from a previous session, etc.) can drop the app back to
// the login view via a React state update — never a hard window.location reload, which would
// re-fetch the whole document (favicon/manifest included) and can loop if the token keeps
// coming back invalid.
export let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null) { onUnauthorized = fn; }


export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem("auth_token");
  const headers: Record<string, string> = {};
  if (!(options?.body instanceof FormData)) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (res.status === 401 && !path.startsWith("/auth/")) {
    localStorage.removeItem("auth_token");
    localStorage.removeItem("app_logged_in");
    onUnauthorized?.();
    throw new UnauthorizedError();
  }
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  return res.json();
}

// For server-generated binary documents (docx/xlsx) — same auth/401 handling as apiFetch, but
// hands back the raw bytes plus whatever filename the server suggested via Content-Disposition,
// so the caller can trigger a same-tab download the same way the old client-side jsPDF/CSV
// exports did (build a blob, click a throwaway anchor), without a page navigation.
export interface ExportParams { projectId?: string }
const exportQuery = (p: ExportParams) => { const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString(); return q ? `?${q}` : ""; };

export async function apiFetchBlob(path: string, options?: RequestInit): Promise<{ blob: Blob; filename: string }> {
  const token = localStorage.getItem("auth_token");
  const headers: Record<string, string> = {};
  if (!(options?.body instanceof FormData)) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (res.status === 401 && !path.startsWith("/auth/")) {
    localStorage.removeItem("auth_token");
    localStorage.removeItem("app_logged_in");
    onUnauthorized?.();
    throw new UnauthorizedError();
  }
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  const disposition = res.headers.get("Content-Disposition") || "";
  // filename* carries the real (UTF-8) name; the quoted filename is its ASCII fallback.
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const match = disposition.match(/filename="?([^";]+)"?/);
  const filename = utf8 ? decodeURIComponent(utf8[1]) : match ? match[1] : "download";
  return { blob: await res.blob(), filename };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export const API = {
  auth: {
    me: () => apiFetch<{ email: string; name: string; displayName?: string; oid: string; role: "admin" | "tech"; admins?: string[]; canSwitchView?: boolean; viewAs?: "admin" | "tech"; allowedDomain: string; workbookEnabled?: boolean }>("/auth/me"),
    viewAs: (view: "admin" | "tech") => apiFetch<{ token: string; role: "admin" | "tech" }>("/auth/view-as", { method: "POST", body: JSON.stringify({ view }) }),
  },
  tutorials: {
    list: () => apiFetch<string[]>("/users/me/tutorials"),
    markSeen: (key: string) => apiFetch<void>(`/users/me/tutorials/${key}`, { method: "POST" }),
  },
  projects: {
    list: () => apiFetch<Project[]>("/projects"),
    get: (id: string) => apiFetch<Project>(`/projects/${id}`),
    sharePointStatus: () => apiFetch<{ configured: boolean }>("/projects/sharepoint/status"),
    sharePointFolder: (id: string) => apiFetch<{ url: string | null }>(`/projects/${id}/sharepoint`),
    create: (data: Partial<Project>) => apiFetch<Project>("/projects", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Project>) => apiFetch<Project>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch<void>(`/projects/${id}`, { method: "DELETE" }),
    closeoutReport: (id: string) => apiFetchBlob(`/projects/${id}/closeout-report`),
  },
  // INT-14: the Handover Pack of a completed project (admins).
  handover: {
    status: (projectId: string) => apiFetch<HandoverStatus>(`/projects/${projectId}/handover`),
    build: (projectId: string) => apiFetch<HandoverStatus>(`/projects/${projectId}/handover/build`, { method: "POST" }),
    setReleased: (projectId: string, released: boolean) => apiFetch<HandoverStatus>(`/projects/${projectId}/handover`, { method: "PATCH", body: JSON.stringify({ released }) }),
    file: (projectId: string, kind: "pdf" | "zip", fileKey?: string) => apiFetchBlob(`/projects/${projectId}/handover/${kind}?download=1${fileKey ? `&file=${encodeURIComponent(fileKey)}` : ""}`),
  },
  quotes: {
    list: () => apiFetch<Quote[]>("/quotes"),
    get: (id: string) => apiFetch<Quote>(`/quotes/${id}`),
    create: (data: Partial<Quote>) => apiFetch<Quote>("/quotes", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Quote>) => apiFetch<Quote>(`/quotes/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch<void>(`/quotes/${id}`, { method: "DELETE" }),
    resetLineItemCost: (itemId: string) => apiFetch<QuoteLineItem>(`/quotes/line-items/${itemId}/reset-cost`, { method: "POST" }),
    createLineItem: (quoteId: string, data: Partial<QuoteLineItem> & { categoryId: string }) => apiFetch<QuoteLineItem>(`/quotes/${quoteId}/line-items`, { method: "POST", body: JSON.stringify(data) }),
    updateLineItem: (itemId: string, data: Partial<QuoteLineItem> & { version: number }) => apiFetch<QuoteLineItem>(`/quotes/line-items/${itemId}`, { method: "PATCH", body: JSON.stringify(data) }),
    deleteLineItem: (itemId: string, version: number) => apiFetch<void>(`/quotes/line-items/${itemId}?version=${version}`, { method: "DELETE" }),
    revise: (id: string) => apiFetch<Quote>(`/quotes/${id}/revise`, { method: "POST" }),
    share: (id: string, shared: boolean) => apiFetch<{ success: boolean; sharedWithClient: boolean }>(`/quotes/${id}/share`, { method: "POST", body: JSON.stringify({ shared }) }),
    overrides: (projectId: string) => apiFetch<SynthesisOverride[]>(`/quotes/project/${projectId}/overrides`),
    start: (projectId: string) => apiFetch<Quote>("/quotes/start", { method: "POST", body: JSON.stringify({ projectId }) }),
    reorderLineItems: (categoryId: string, itemIds: string[]) => apiFetch<void>(`/quotes/categories/${categoryId}/order`, { method: "PUT", body: JSON.stringify({ itemIds }) }),
  },
  devices: {
    list: () => apiFetch<CatalogDevice[]>("/devices"),
    get: (id: string) => apiFetch<CatalogDevice>(`/devices/${id}`),
    create: (data: Partial<CatalogDevice>) => apiFetch<CatalogDevice>("/devices", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: Partial<CatalogDevice>) => apiFetch<CatalogDevice>(`/devices/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    // EEST-067: the photo as stored instead of its cut-out (original: true), or back to the cut-out.
    cutouts: () => apiFetch<PhotoCutout[]>("/devices/cutouts"),
    photo: (id: string, original: boolean) => apiFetch<CatalogDevice>(`/devices/${id}/photo`, { method: "PATCH", body: JSON.stringify({ original }) }),
    bulk: (devices: Partial<CatalogDevice>[]) => apiFetch<{ imported: number }>("/devices/bulk", { method: "POST", body: JSON.stringify({ devices }) }),
  },
  // EEST-058: the Device Library's suppliers (admins only).
  deviceSuppliers: {
    list: () => apiFetch<{ suppliers: DeviceSupplier[]; readers: string[] }>("/device-suppliers"),
    create: (data: Partial<DeviceSupplier>) => apiFetch<DeviceSupplier>("/device-suppliers", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: Partial<DeviceSupplier>) => apiFetch<DeviceSupplier>(`/device-suppliers/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    sync: (id: string) => apiFetch<{ started: boolean }>(`/device-suppliers/${id}/sync`, { method: "POST" }),
    syncAll: () => apiFetch<{ queued: number; alreadySyncing: number }>("/device-suppliers/sync-all", { method: "POST" }),
    newProducts: () => apiFetch<SupplierProduct[]>("/device-suppliers/new"),
    add: (data: { ids?: string[]; all?: boolean; supplierId?: string }) => apiFetch<{ added: number; linked: number }>("/device-suppliers/new/add", { method: "POST", body: JSON.stringify(data) }),
    ignore: (ids: string[]) => apiFetch<{ ignored: number }>("/device-suppliers/new/ignore", { method: "POST", body: JSON.stringify({ ids }) }),
  },
  install: {
    // INT-27: what CAMS has now for a device sent to it (differences are saved).
    camsDevice: (zoneId: string, deviceId: string) => apiFetch<CamsDeviceNow>(`/install/zones/${zoneId}/devices/${deviceId}/cams`),
    zones: () => apiFetch<InstallZone[]>("/install/zones"),
    // EEST-053: who install devices can be assigned to (technicians; admins never).
    assignees: () => apiFetch<{ technicians: string[]; admins: string[] }>("/install/assignees"),
    // INT-12: adds a client site to the project (siteId), or the client's site by name (new if none).
    createZone: (data: { name?: string; siteId?: string; projectId?: string; isQuickSupport?: boolean }) => apiFetch<InstallZone>("/install/zones", { method: "POST", body: JSON.stringify(data) }),
    clientSites: (projectId: string) => apiFetch<{ id: string; name: string }[]>(`/install/projects/${projectId}/sites`),
    siteMatching: () => apiFetch<SiteMatchingReport | null>("/install/site-matching"),
    // INT-24: devices with no site, and placing them at their client's sites (admins).
    noSiteDevices: () => apiFetch<NoSiteDevices>("/install/no-site-devices"),
    placeNoSiteDevices: (assignments: { deviceId: string; siteId: string }[]) => apiFetch<{ placed: number }>("/install/no-site-devices", { method: "POST", body: JSON.stringify({ assignments }) }),
    renameZone: (zoneId: string, name: string) => apiFetch<{ id: string; name: string }>(`/install/zones/${zoneId}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    deleteZone: (zoneId: string) => apiFetch<void>(`/install/zones/${zoneId}`, { method: "DELETE" }),
    assignContractor: (zoneId: string, deviceId: string, subcontractorId: string | null) => apiFetch<void>(`/install/zones/${zoneId}/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify({ subcontractorId }) }),
    assignDevice: (zoneId: string, deviceId: string, assignee: string) => apiFetch<void>(`/install/zones/${zoneId}/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify({ assignee }) }),
    reorderZones: (projectId: string, zoneIds: string[]) => apiFetch<void>("/install/zones/reorder", { method: "POST", body: JSON.stringify({ projectId, zoneIds }) }),
    addDevice: (zoneId: string, data: Partial<InstallDevice>) => apiFetch<InstallDevice>(`/install/zones/${zoneId}/devices`, { method: "POST", body: JSON.stringify(data) }),
    updateStatus: (zoneId: string, deviceId: string, status: InstallStatus) => apiFetch<void>(`/install/zones/${zoneId}/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    addInstalledPhoto: (zoneId: string, deviceId: string, photoUrl: string) => apiFetch<void>(`/install/zones/${zoneId}/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify({ addPhoto: photoUrl }) }),
    // EEST-047: the bulk bar on Installation (status or assignee for many devices).
    bulk: (data: { devices: { zoneId: string; deviceId: string }[]; status?: InstallStatus; assignee?: string }) => apiFetch<{ updated: number }>("/install/devices/bulk", { method: "POST", body: JSON.stringify(data) }),
    removeDevice: (zoneId: string, deviceId: string, returnUnit: boolean) => apiFetch<{ success: boolean; unitId?: string; returned: boolean }>(`/install/zones/${zoneId}/devices/${deviceId}${returnUnit ? "?returnUnit=1" : ""}`, { method: "DELETE" }),
  },
  // INT-13: constraints ("Needs from client").
  constraints: {
    list: (projectId: string) => apiFetch<ProjectConstraint[]>(`/projects/${projectId}/constraints`),
    active: () => apiFetch<ProjectConstraint[]>("/constraints/active"),
    create: (projectId: string, data: ConstraintInput) => apiFetch<ProjectConstraint>(`/projects/${projectId}/constraints`, { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: ConstraintInput) => apiFetch<ProjectConstraint>(`/constraints/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  },
  cams: {
    status: () => apiFetch<{ configured: boolean }>("/cams/status"),
    clients: () => apiFetch<{ id: number; name: string; fullName?: string | null }[]>("/cams/clients"),
    zones: (clientId: number) => apiFetch<string[]>(`/cams/zones?clientId=${clientId}`),
    plan: (projectId: string, clientId?: number) => apiFetch<CamsPlan>(`/cams/projects/${projectId}/plan${clientId ? `?clientId=${clientId}` : ""}`),
    send: (projectId: string, body: { clientId: number; resendAll: boolean }) => apiFetch<CamsSendResult>(`/cams/projects/${projectId}/send`, { method: "POST", body: JSON.stringify(body) }),
    // Service requests (F26, admins).
    unmatched: () => apiFetch<CamsUnmatchedRequest[]>("/cams/service-requests/unmatched"),
    assignClient: (camsClientId: number, clientId: string) => apiFetch<{ filed: number }>("/cams/service-requests/assign", { method: "POST", body: JSON.stringify({ camsClientId, clientId }) }),
    importOpen: () => apiFetch<{ total: number; created: number; updated: number; unmatched: number }>("/cams/service-requests/import", { method: "POST" }),
    retryClose: (taskId: string) => apiFetch<{ syncStatus: string | null; syncError: string | null }>(`/cams/service-requests/retry/${taskId}`, { method: "POST" }),
    // One client list (INT-1) and the link's sync status (INT-0), admins.
    clientLinks: () => apiFetch<CamsClientLinks>("/cams/client-links"),
    setClientLink: (camsClientId: number, clientId: string | null) => apiFetch<{ linked: { id: string; name: string } | null; sitesLinked: number; filed: number }>("/cams/client-links", { method: "POST", body: JSON.stringify({ camsClientId, clientId }) }),
    createClientInCams: (clientId: string) => apiFetch<{ camsClientId: number | null }>("/cams/client-links/create", { method: "POST", body: JSON.stringify({ clientId }) }),
    syncStatus: () => apiFetch<CamsSyncStatus>("/cams/sync-status"),
    // INT-24: Clients › CAMS › Site matching.
    siteMatching: () => apiFetch<CamsSiteMatching>("/cams/site-matching"),
    syncRetry: () => apiFetch<{ retried: number }>("/cams/sync-retry", { method: "POST" }),
    // INT-16: every linked client's code and full name, sent to CAMS again.
    resyncNames: () => apiFetch<{ queued: number }>("/cams/resync-names", { method: "POST" }),
  },
  projectAssets: {
    list: (projectId: string) => apiFetch<ProjectAsset[]>(`/projects/${projectId}/assets`),
    // warnings: install-device sync notes (e.g. devices kept because they've been worked on).
    create: (projectId: string, data: Partial<ProjectAsset>) => apiFetch<ProjectAsset & { warnings?: string[] }>(`/projects/${projectId}/assets`, { method: "POST", body: JSON.stringify(data) }),
    update: (projectId: string, assetId: string, data: Partial<ProjectAsset> & { releaseStock?: boolean }) => apiFetch<ProjectAsset & { warnings?: string[] }>(`/projects/${projectId}/assets/${assetId}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (projectId: string, assetId: string, releaseStock = false) => apiFetch<{ success: boolean; warnings?: string[] }>(`/projects/${projectId}/assets/${assetId}${releaseStock ? "?releaseStock=1" : ""}`, { method: "DELETE" }),
    createMany: (projectId: string, assets: Partial<ProjectAsset>[]) => apiFetch<{ assets: ProjectAsset[]; warnings: string[] }>(`/projects/${projectId}/assets/batch`, { method: "POST", body: JSON.stringify({ assets }) }),
    stock: (projectId: string) => apiFetch<StockGroup[]>(`/projects/${projectId}/assets/stock`),
    fromInventory: (projectId: string, data: { lines: { key: string; quantity: number; category?: string }[]; zoneId?: string; location?: string; purpose?: string; notes?: string; accessControlType?: string; reserveOnly?: boolean }) => apiFetch<{ assets: ProjectAsset[]; warnings: string[]; reserved?: number }>(`/projects/${projectId}/assets/from-inventory`, { method: "POST", body: JSON.stringify(data) }),
    takeStock: (projectId: string, assetId: string, quantity: number) => apiFetch<{ ok: boolean; taken: number }>(`/projects/${projectId}/assets/${assetId}/take-stock`, { method: "POST", body: JSON.stringify({ quantity }) }),
    equipmentSummary: (projectId: string) => apiFetchBlob(`/projects/${projectId}/assets/equipment-summary`),
    // The Equipment list (EEST-040) and an asset's inventory log.
    equipment: (projectId: string) => apiFetch<EquipmentList>(`/projects/${projectId}/assets/equipment`),
    log: (projectId: string, assetId: string) => apiFetch<InventoryTransaction[]>(`/projects/${projectId}/assets/${assetId}/log`),
  },
  search: (q: string) => apiFetch<SearchResults>(`/search?q=${encodeURIComponent(q)}`),
  // CAMS client portal users (INT-8, admins only). Everything is read live from CAMS.
  camsUsers: {
    forClient: (clientId: string) => apiFetch<CamsPortalUsers>(`/cams-users?client=${encodeURIComponent(clientId)}`),
    invite: (data: { client: string; firstName: string; lastName: string; email: string; role: CamsPortalRole; zoneIds?: number[] }) => apiFetch<{ success: boolean }>("/cams-users/invite", { method: "POST", body: JSON.stringify(data) }),
    setZones: (id: number, zoneIds: number[]) => apiFetch<{ success: boolean }>(`/cams-users/${id}/zones`, { method: "PUT", body: JSON.stringify({ zoneIds }) }),
    setName: (id: number, firstName: string, lastName: string) => apiFetch<{ success: boolean }>(`/cams-users/${id}/name`, { method: "PUT", body: JSON.stringify({ firstName, lastName }) }),
    setStatus: (id: number, status: "active" | "disabled") => apiFetch<{ success: boolean }>(`/cams-users/${id}/status`, { method: "PUT", body: JSON.stringify({ status }) }),
    passwordReset: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/${id}/password-reset`, { method: "POST" }),
    resetWalkthrough: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/${id}/reset-walkthrough`, { method: "POST" }),
    resetTwoFactor: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/${id}/reset-2fa`, { method: "POST" }),
    remove: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/${id}`, { method: "DELETE" }),
    resendInvite: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/invites/${id}/resend`, { method: "POST" }),
    revokeInvite: (id: number) => apiFetch<{ success: boolean }>(`/cams-users/invites/${id}`, { method: "DELETE" }),
  },
  clients: {
    list: (opts?: { archived?: boolean }) => apiFetch<ClientSummary[]>(`/clients${opts?.archived ? "?archived=1" : ""}`),
    get: (id: string) => apiFetch<ClientDetail>(`/clients/${id}`),
    create: (data: { name: string; code?: string; contacts?: ClientContact[]; sla?: ClientSlaInput; sites?: { name: string; address?: string }[] }) => apiFetch<ClientSummary>("/clients", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: Partial<{ name: string; code: string; contacts: ClientContact[]; archived: boolean; maintenanceSla: boolean; sla: ClientSlaInput }>) => apiFetch<ClientSummary>(`/clients/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    addSite: (id: string, data: { name: string; address?: string; notes?: string; contacts?: ClientContact[] }) => apiFetch<ClientSite>(`/clients/${id}/sites`, { method: "POST", body: JSON.stringify(data) }),
    updateSite: (siteId: string, data: Partial<{ name: string; address: string; notes: string; contacts: ClientContact[] }>) => apiFetch<ClientSite>(`/clients/sites/${siteId}`, { method: "PATCH", body: JSON.stringify(data) }),
    removeSite: (siteId: string) => apiFetch<{ success: boolean; movedTo: string | null; noSite: string[] }>(`/clients/sites/${siteId}`, { method: "DELETE" }),
    mergePreview: (id: string, fromId: string) => apiFetch<ClientMergePreview>(`/clients/${id}/merge-preview?from=${encodeURIComponent(fromId)}`),
    merge: (id: string, fromId: string) => apiFetch<{ success: boolean; movedProjects: number; movedSites: number; addedContacts: number }>(`/clients/${id}/merge`, { method: "POST", body: JSON.stringify({ from: fromId }) }),
    // INT-7: every client's logos (clients without any are left out), and saving one client's.
    logos: () => apiFetch<Record<string, ClientLogos>>("/clients/logos"),
    saveLogos: (id: string, data: ClientLogosInput) => apiFetch<ClientLogos>(`/clients/${id}/logos`, { method: "PUT", body: JSON.stringify(data) }),
    logoOriginals: (id: string) => apiFetch<Partial<Record<LogoFileKey, string>>>(`/clients/${id}/logos/originals`),
    // Leads (businesses on deals with no client record), and linking some to a client.
    leads: () => apiFetch<Lead[]>("/clients/leads"),
    // INT-26: the devices CAMS has at each linked site (by site id).
    camsDevices: (id: string) => apiFetch<{ linked: boolean; camsUrl: string; sites: Record<string, CamsSiteDevice[]>; unsited: CamsSiteDevice[]; total: number | null; offline?: number }>(`/clients/${id}/cams-devices`),
    // INT-27: bring the client's sites in step with CAMS (changed: reload).
    syncSites: (id: string) => apiFetch<{ changed: boolean }>(`/clients/${id}/sync-sites`, { method: "POST" }),
    linkLeads: (id: string, names: string[]) => apiFetch<{ linkedDeals: number }>(`/clients/${id}/link-leads`, { method: "POST", body: JSON.stringify({ names }) }),
  },
  calendar: {
    employees: () => apiFetch<{ configured: boolean; employees: TeamMemberInfo[] }>("/calendar/employees"),
    tasks: (start: string, end: string) => apiFetch<CalendarEvent[]>(`/calendar/tasks?start=${start}&end=${end}`),
    events: (start: string, end: string, emails: string[]) => apiFetch<{ email: string; events: CalendarEvent[]; error?: string }[]>(`/calendar/events?start=${start}&end=${end}&emails=${encodeURIComponent(emails.join(","))}`),
    create: (data: { email: string; subject: string; start: string; end: string; isAllDay: boolean; location?: string; notes?: string }) => apiFetch<CalendarEvent>("/calendar/events", { method: "POST", body: JSON.stringify(data) }),
    update: (email: string, id: string, data: Partial<{ subject: string; start: string; end: string; isAllDay: boolean; location: string; notes: string }>) => apiFetch<CalendarEvent>(`/calendar/events/${encodeURIComponent(email)}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
    remove: (email: string, id: string) => apiFetch<void>(`/calendar/events/${encodeURIComponent(email)}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  // Project exports (F35): Excel and PDF files built on the server.
  exports: {
    list: () => apiFetch<{ sharePoint: boolean; exports: ExportInfo[] }>("/exports"),
    download: (key: string, params: ExportParams) => apiFetchBlob(`/exports/${key}${exportQuery(params)}`),
    save: (key: string, params: ExportParams) => apiFetch<{ filename: string; webUrl: string }>(`/exports/${key}/save${exportQuery(params)}`, { method: "POST" }),
  },
  forecast: {
    get: (year: number) => apiFetch<{ year: number; years: number[]; rows: ForecastRow[]; hints: Record<string, string> }>(`/forecast?year=${year}`),
    update: (id: string, field: ForecastField, value: string | number | null, year: number) => apiFetch<ForecastRow>(`/forecast/${id}`, { method: "PATCH", body: JSON.stringify({ field, value, year }) }),
    add: (leadName: string) => apiFetch<ForecastRow>("/forecast", { method: "POST", body: JSON.stringify({ leadName }) }),
    exportXlsx: (year: number) => apiFetchBlob(`/forecast/export?year=${year}`),
  },
  procurement: {
    list: (q: { projectId?: string; stage?: string; late?: boolean } = {}) => apiFetch<PurchaseOrder[]>(`/procurement?${new URLSearchParams({ ...(q.projectId ? { projectId: q.projectId } : {}), ...(q.stage ? { stage: q.stage } : {}), ...(q.late ? { late: "1" } : {}) })}`),
    forProject: (projectId: string) => apiFetch<PurchaseOrder[]>(`/procurement/project/${projectId}`),
    create: (projectId: string | null, data: PurchaseOrderInput) => projectId
      ? apiFetch<PurchaseOrder>(`/procurement/project/${projectId}`, { method: "POST", body: JSON.stringify(data) })
      : apiFetch<PurchaseOrder>(`/procurement`, { method: "POST", body: JSON.stringify(data) }),
    get: (id: string) => apiFetch<PurchaseOrder>(`/procurement/${id}`),
    receivePreview: (id: string) => apiFetch<ReceivePreviewLine[]>(`/procurement/${id}/receive-preview`),
    receiveItem: (id: string, itemId: string, receiveInto?: ItemLocation) => apiFetch<PurchaseOrder>(`/procurement/${id}/items/${itemId}/receive`, { method: "POST", body: JSON.stringify({ receiveInto }) }),
    inventory: (id: string) => apiFetch<OrderInventoryItem[]>(`/procurement/${id}/inventory`),
    documents: (id: string) => apiFetch<OrderDocument[]>(`/procurement/${id}/documents`),
    // EEST-017: one or more files; types left out are suggested by the server.
    uploadDocuments: (id: string, files: File[], types?: (OrderDocType | null)[]) => { const fd = new FormData(); files.forEach((f) => fd.append("files", f)); if (types) fd.append("types", JSON.stringify(types)); return apiFetch<OrderDocument[]>(`/procurement/${id}/documents`, { method: "POST", body: fd }); },
    setDocumentType: (id: string, docId: string, docType: OrderDocType) => apiFetch<OrderDocument>(`/procurement/${id}/documents/${docId}`, { method: "PATCH", body: JSON.stringify({ docType }) }),
    readFile: (src: { file: File } | { fileToken: string; filename: string }, docType?: OrderDocType, columns?: ImportColumns) => {
      const fd = new FormData();
      if ("file" in src) fd.append("file", src.file); else { fd.append("fileToken", src.fileToken); fd.append("filename", src.filename); }
      if (docType) fd.append("docType", docType);
      if (columns) fd.append("columns", JSON.stringify(columns));
      return apiFetch<OrderFileRead>("/procurement/read-file", { method: "POST", body: fd });
    },
    createFromFile: (data: PurchaseOrderInput & { fileToken: string; filename: string; docType: OrderDocType; projectId?: string | null; columns?: ImportColumns; headers?: string[]; items: (PurchaseOrderItem & { partNumber?: string | null })[] }) => apiFetch<{ order: PurchaseOrder }>("/procurement/from-file", { method: "POST", body: JSON.stringify(data) }),
    attachStagedFile: (orderId: string, data: { fileToken: string; filename: string; docType: OrderDocType }) => apiFetch<{ order: PurchaseOrder; document: OrderDocument }>("/procurement/from-file", { method: "POST", body: JSON.stringify({ ...data, attachTo: orderId }) }),
    readDocument: (id: string, docId: string, columns?: ImportColumns) => apiFetch<OrderFileDiff>(`/procurement/${id}/documents/${docId}/read`, { method: "POST", body: JSON.stringify({ columns }) }),
    applyFile: (id: string, data: OrderFileApply) => apiFetch<PurchaseOrder>(`/procurement/${id}/apply-file`, { method: "POST", body: JSON.stringify(data) }),
    deleteDocument: (id: string, docId: string) => apiFetch<void>(`/procurement/${id}/documents/${docId}`, { method: "DELETE" }),
    update: (id: string, data: PurchaseOrderInput) => apiFetch<PurchaseOrder>(`/procurement/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (id: string) => apiFetch<void>(`/procurement/${id}`, { method: "DELETE" }),
    logStage: (id: string, data: { stage: PoStage; occurredAt?: string; location?: string; note?: string; receiveInto?: ItemLocation }) => apiFetch<PurchaseOrder>(`/procurement/${id}/stage`, { method: "POST", body: JSON.stringify(data) }),
  },
  audit: {
    list: (projectId: string) => apiFetch<AuditLogEntry[]>(`/audit/${projectId}`),
    log: (projectId: string, event: string, details: string, change?: { field: string; oldValue: string; newValue: string }) => apiFetch<void>(`/audit/${projectId}`, { method: "POST", body: JSON.stringify({ event, details, field: change?.field, oldValue: change?.oldValue, newValue: change?.newValue }) }),
  },
  changeOrders: {
    list: (projectId: string) => apiFetch<ChangeOrder[]>(`/change-orders/${projectId}`),
    create: (projectId: string, data: Partial<ChangeOrder>) => apiFetch<ChangeOrder>(`/change-orders/${projectId}`, { method: "POST", body: JSON.stringify(data) }),
    update: (projectId: string, id: string, data: Partial<ChangeOrder>) => apiFetch<ChangeOrder>(`/change-orders/${projectId}/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (projectId: string, id: string) => apiFetch<void>(`/change-orders/${projectId}/${id}`, { method: "DELETE" }),
    generateDocx: (projectId: string, id: string) => apiFetchBlob(`/change-orders/${projectId}/${id}/docx`),
    clientReminders: (projectId: string) => apiFetch<{ off: boolean }>(`/change-orders/${projectId}/client-reminders`),
    setClientReminders: (projectId: string, off: boolean) => apiFetch<{ off: boolean }>(`/change-orders/${projectId}/client-reminders`, { method: "PUT", body: JSON.stringify({ off }) }),
    // EEST-020: documents on a change order.
    documents: (projectId: string, id: string) => apiFetch<ChangeOrderDocument[]>(`/change-orders/${projectId}/${id}/documents`),
    uploadDocuments: (projectId: string, id: string, files: File[]) => { const fd = new FormData(); files.forEach((f) => fd.append("files", f)); return apiFetch<ChangeOrderDocument[]>(`/change-orders/${projectId}/${id}/documents`, { method: "POST", body: fd }); },
    updateDocument: (projectId: string, id: string, docId: string, data: Partial<Pick<ChangeOrderDocument, "sharedWithClient" | "hasPrices">>) => apiFetch<ChangeOrderDocument>(`/change-orders/${projectId}/${id}/documents/${docId}`, { method: "PATCH", body: JSON.stringify(data) }),
    deleteDocument: (projectId: string, id: string, docId: string) => apiFetch<void>(`/change-orders/${projectId}/${id}/documents/${docId}`, { method: "DELETE" }),
  },
  tasks: {
    list: (projectId: string) => apiFetch<Task[]>(`/tasks/${projectId}`),
    create: (projectId: string, data: Partial<Task>) => apiFetch<Task>(`/tasks/${projectId}`, { method: "POST", body: JSON.stringify(data) }),
    update: (projectId: string, id: string, data: Partial<Task>) => apiFetch<Task>(`/tasks/${projectId}/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (projectId: string, id: string) => apiFetch<void>(`/tasks/${projectId}/${id}`, { method: "DELETE" }),
    maintenance: (projectId: string, id: string) => apiFetch<MaintenanceItem[]>(`/tasks/${projectId}/${id}/maintenance`),
    camsMessages: (projectId: string, id: string) => apiFetch<CamsTaskMessage[]>(`/tasks/${projectId}/${id}/cams-messages`),
    setServiced: (projectId: string, id: string, itemIds: string[], serviced: boolean) => apiFetch<MaintenanceItem[]>(`/tasks/${projectId}/${id}/maintenance`, { method: "POST", body: JSON.stringify({ itemIds, serviced }) }),
    // EEST-019 (Planner): buckets, bulk actions and a task's details.
    plan: (projectId: string) => apiFetch<TaskPlan>(`/tasks/${projectId}/plan`),
    addBucket: (projectId: string, name: string) => apiFetch<TaskBucket>(`/tasks/${projectId}/buckets`, { method: "POST", body: JSON.stringify({ name }) }),
    renameBucket: (projectId: string, bucketId: string, name: string) => apiFetch<TaskBucket>(`/tasks/${projectId}/buckets/${bucketId}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    orderBuckets: (projectId: string, ids: string[]) => apiFetch<{ success: boolean }>(`/tasks/${projectId}/buckets/order`, { method: "PUT", body: JSON.stringify({ ids }) }),
    deleteBucket: (projectId: string, bucketId: string, moveTo: string) => apiFetch<{ success: boolean }>(`/tasks/${projectId}/buckets/${bucketId}?moveTo=${encodeURIComponent(moveTo)}`, { method: "DELETE" }),
    bulk: (projectId: string, ids: string[], action: TaskBulkAction, value?: unknown) => apiFetch<{ success: boolean; count: number }>(`/tasks/${projectId}/bulk`, { method: "POST", body: JSON.stringify({ ids, action, value }) }),
    details: (projectId: string, id: string) => apiFetch<TaskDetails>(`/tasks/${projectId}/${id}/details`),
    addChecklistItem: (projectId: string, id: string, text: string) => apiFetch<TaskChecklistItem>(`/tasks/${projectId}/${id}/checklist`, { method: "POST", body: JSON.stringify({ text }) }),
    orderChecklist: (projectId: string, id: string, ids: string[]) => apiFetch<{ success: boolean }>(`/tasks/${projectId}/${id}/checklist/order`, { method: "PUT", body: JSON.stringify({ ids }) }),
    updateChecklistItem: (projectId: string, id: string, itemId: string, data: { text?: string; done?: boolean }) => apiFetch<TaskChecklistItem>(`/tasks/${projectId}/${id}/checklist/${itemId}`, { method: "PATCH", body: JSON.stringify(data) }),
    deleteChecklistItem: (projectId: string, id: string, itemId: string) => apiFetch<{ success: boolean }>(`/tasks/${projectId}/${id}/checklist/${itemId}`, { method: "DELETE" }),
    promoteChecklistItem: (projectId: string, id: string, itemId: string) => apiFetch<Task>(`/tasks/${projectId}/${id}/checklist/${itemId}/promote`, { method: "POST" }),
    attachFiles: (projectId: string, id: string, files: File[]) => { const fd = new FormData(); files.forEach((f) => fd.append("files", f)); return apiFetch<TaskAttachment[]>(`/tasks/${projectId}/${id}/attachments`, { method: "POST", body: fd }); },
    attachLink: (projectId: string, id: string, url: string, name?: string) => apiFetch<TaskAttachment[]>(`/tasks/${projectId}/${id}/attachments`, { method: "POST", body: JSON.stringify({ url, name }) }),
    deleteAttachment: (projectId: string, id: string, attId: string) => apiFetch<{ success: boolean }>(`/tasks/${projectId}/${id}/attachments/${attId}`, { method: "DELETE" }),
    comment: (projectId: string, id: string, body: string) => apiFetch<TaskComment>(`/tasks/${projectId}/${id}/comments`, { method: "POST", body: JSON.stringify({ body }) }),
    copy: (projectId: string, id: string, toProjectId?: string) => apiFetch<Task>(`/tasks/${projectId}/${id}/copy`, { method: "POST", body: JSON.stringify({ projectId: toProjectId }) }),
    move: (projectId: string, id: string, toProjectId: string) => apiFetch<Task>(`/tasks/${projectId}/${id}/move`, { method: "POST", body: JSON.stringify({ projectId: toProjectId }) }),
  },
  // My Tasks (EEST-019): technicians only; settings (task emails one by one or as a daily digest) for everyone.
  myTasks: {
    list: () => apiFetch<MyTasksData>("/my-tasks"),
    home: () => apiFetch<MyTasksHome>("/my-tasks/home"),
    addPrivate: (data: { title: string; dueDate?: string | null; priority?: Task["priority"] }) => apiFetch<PrivateTask>("/my-tasks/private", { method: "POST", body: JSON.stringify(data) }),
    updatePrivate: (id: string, data: Partial<Pick<PrivateTask, "title" | "description" | "status" | "priority" | "dueDate">>) => apiFetch<PrivateTask>(`/my-tasks/private/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    deletePrivate: (id: string) => apiFetch<{ success: boolean }>(`/my-tasks/private/${id}`, { method: "DELETE" }),
    settings: () => apiFetch<{ digest: boolean }>("/my-tasks/settings"),
    setDigest: (digest: boolean) => apiFetch<{ digest: boolean }>("/my-tasks/settings", { method: "PUT", body: JSON.stringify({ digest }) }),
  },
  documents: {
    list: (projectId: string) => apiFetch<DocumentItem[]>(`/documents/${projectId}`),
    // kind "photo" keeps an as-installed, coverage or commissioning photo out of the Files tab.
    upload: (projectId: string, file: File, kind?: "photo") => { const fd = new FormData(); fd.append("file", file); if (kind) fd.append("kind", kind); return apiFetch<DocumentItem>(`/documents/${projectId}`, { method: "POST", body: fd }); },
    delete: (projectId: string, id: string) => apiFetch<void>(`/documents/${projectId}/${id}`, { method: "DELETE" }),
    setShared: (projectId: string, id: string, sharedWithClient: boolean) => apiFetch<{ id: string; sharedWithClient: boolean }>(`/documents/${projectId}/${id}`, { method: "PATCH", body: JSON.stringify({ sharedWithClient }) }),
    // INT-14: "Include in handover" (admins; plain project files only).
    setInHandover: (projectId: string, id: string, includeInHandover: boolean) => apiFetch<{ id: string; includeInHandover: boolean }>(`/documents/${projectId}/${id}`, { method: "PATCH", body: JSON.stringify({ includeInHandover }) }),
  },
  dashboard: {
    charts: () => apiFetch<DashboardCharts>("/dashboard/charts"),
    ops: () => apiFetch<OpsDashboardData>("/dashboard/ops"),
    camsOffline: () => apiFetch<CamsOffline>("/dashboard/cams-offline"),
    // EEST-026, admins only.
  },
  notifications: {
    list: () => apiFetch<NotificationItem[]>("/notifications"),
    markRead: (id: string) => apiFetch<void>(`/notifications/${id}/read`, { method: "PATCH" }),
    markAllRead: () => apiFetch<void>("/notifications/read-all", { method: "PATCH" }),
  },
  workbook: {
    getSettings: () => apiFetch<WorkbookSettings>("/workbook/settings"),
    saveSettings: (data: { minMargin: number }) => apiFetch<WorkbookSettings>("/workbook/settings", { method: "PUT", body: JSON.stringify(data) }),
    getOverrides: (projectId: string, quoteId?: string) => apiFetch<SynthesisOverride[]>(`/workbook/${projectId}/overrides${quoteId ? `?quoteId=${quoteId}` : ""}`),
    saveOverrides: (projectId: string, overrides: Partial<SynthesisOverride>[], quoteId?: string) => apiFetch<void>(`/workbook/${projectId}/overrides`, { method: "PUT", body: JSON.stringify({ overrides, quoteId }) }),
    getAudit: (projectId: string, fieldPath?: string) => apiFetch<WorkbookAuditEntry[]>(`/workbook/${projectId}/audit${fieldPath ? `?fieldPath=${encodeURIComponent(fieldPath)}` : ""}`),
    logAudit: (projectId: string, fieldPath: string, oldValue: string, newValue: string, target?: AuditTarget) => apiFetch<void>(`/workbook/${projectId}/audit`, { method: "POST", body: JSON.stringify({ fieldPath, oldValue, newValue, ...target }) }),
    getPriceHistory: (deviceId: string) => apiFetch<{ price: number; recordedAt: string }[]>(`/workbook/devices/${deviceId}/price-history`),
    exportFullXlsx: (projectId: string, quoteId?: string) => apiFetchBlob(`/workbook/${projectId}/export-workbook-xlsx${quoteId ? `?quoteId=${quoteId}` : ""}`),
    exportQuickbooks: (projectId: string, quoteId?: string) => apiFetchBlob(`/workbook/${projectId}/export-quickbooks${quoteId ? `?quoteId=${quoteId}` : ""}`),
  },
  inventory: {
    items: () => apiFetch<InventoryItem[]>("/inventory/items"),
    get: (id: string) => apiFetch<InventoryItemDetail>(`/inventory/items/${id}`),
    createItem: (data: Partial<InventoryItem> & { quantity?: number }) => apiFetch<InventoryItem>("/inventory/items", { method: "POST", body: JSON.stringify(data) }),
    updateItem: (id: string, data: Partial<InventoryItem>) => apiFetch<InventoryItem>(`/inventory/items/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    deleteItem: (id: string) => apiFetch<void>(`/inventory/items/${id}`, { method: "DELETE" }),
    createUnits: (data: Partial<InventoryItem> & { units: { serialNumber: string; macAddress?: string }[] }) => apiFetch<{ created: number; ids: string[] }>("/inventory/items/batch", { method: "POST", body: JSON.stringify(data) }),
    batchAction: (data: { action: InventoryBatchAction; items: { id: string; quantity?: number }[]; projectId?: string; purpose?: string; notes?: string; location?: ItemLocation }) => apiFetch<{ success: boolean; batchId: string; count: number }>("/inventory/batch-action", { method: "POST", body: JSON.stringify(data) }),
    importRows: (rows: Record<string, string>[], commit: boolean) => apiFetch<{ rows: InventoryImportCheck[]; imported?: number }>("/inventory/import", { method: "POST", body: JSON.stringify({ rows, commit }) }),
    forProject: (projectId: string) => apiFetch<ProjectInventory>(`/inventory/projects/${projectId}`),
    act: (id: string, data: InventoryActionInput) => apiFetch<InventoryItem>(`/inventory/items/${id}/actions`, { method: "POST", body: JSON.stringify(data) }),
    transactions: () => apiFetch<InventoryTransaction[]>("/inventory/transactions"),
    uploadPhoto: (file: File) => { const fd = new FormData(); fd.append("file", file); return apiFetch<{ url: string }>("/inventory/photos", { method: "POST", body: fd }); },
    categories: () => apiFetch<InventoryCategory[]>("/inventory/categories"),
    createCategory: (name: string) => apiFetch<InventoryCategory>("/inventory/categories", { method: "POST", body: JSON.stringify({ name }) }),
    updateCategory: (id: string, data: Partial<{ name: string; archived: boolean }>) => apiFetch<InventoryCategory>(`/inventory/categories/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  },
  commissioning: {
    list: (projectId: string) => apiFetch<CommissioningItem[]>(`/commissioning/${projectId}`),
    sync: (projectId: string) => apiFetch<void>(`/commissioning/${projectId}/sync`, { method: "POST" }),
    update: (projectId: string, deviceId: string, data: any) => apiFetch<void>(`/commissioning/${projectId}/${deviceId}`, { method: "PATCH", body: JSON.stringify(data) }),
    bulk: (projectId: string, deviceIds: string[], status: string) => apiFetch<void>(`/commissioning/${projectId}/bulk`, { method: "POST", body: JSON.stringify({ deviceIds, status }) }),
    generateReport: (projectId: string) => apiFetchBlob(`/commissioning/${projectId}/report`, { method: "POST" }),
  },
  subcontractors: {
    list: (projectId: string) => apiFetch<Subcontractor[]>(`/subcontractors/${projectId}`),
    add: (projectId: string, data: any) => apiFetch<Subcontractor>(`/subcontractors/${projectId}`, { method: "POST", body: JSON.stringify(data) }),
    delete: (subId: string) => apiFetch<void>(`/subcontractors/${subId}`, { method: "DELETE" }),
    addDoc: (subId: string, data: any) => apiFetch<void>(`/subcontractors/${subId}/documents`, { method: "POST", body: JSON.stringify(data) }),
    askPaperwork: (subId: string, data: { title: string; note?: string }) => apiFetch<PaperworkRequest>(`/subcontractors/${subId}/paperwork-requests`, { method: "POST", body: JSON.stringify(data) }),
    withdrawPaperwork: (subId: string, requestId: string) => apiFetch<void>(`/subcontractors/${subId}/paperwork-requests/${requestId}`, { method: "DELETE" }),
    setCompany: (subId: string, contractorCompanyId: string | null) => apiFetch<{ id: string; contractorCompanyId: string | null; contractorCompanyName: string | null }>(`/subcontractors/${subId}`, { method: "PATCH", body: JSON.stringify({ contractorCompanyId }) }),
  },
  // Portal access for clients and contractor companies (F25, admin only).
  externalAccess: {
    contractors: () => apiFetch<ContractorCompany[]>("/external-access/contractors"),
    createContractor: (data: NewContractorInput) => apiFetch<ContractorCompany & { emailed: number; invited: number }>("/external-access/contractors", { method: "POST", body: JSON.stringify(data) }),
    projectWork: (projectId: string, companyId?: string | null) => apiFetch<ProjectWorkOptions>(`/external-access/project-work/${projectId}${companyId ? `?company=${encodeURIComponent(companyId)}` : ""}`),
    addWork: (companyId: string, projects: ContractorProjectWork[]) => apiFetch<{ results: ContractorWorkResult[] }>(`/external-access/contractors/${companyId}/work`, { method: "POST", body: JSON.stringify({ projects }) }),
    updateContractor: (id: string, data: Partial<ContractorInput> & { archived?: boolean }) => apiFetch<ContractorCompany>(`/external-access/contractors/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    review: () => apiFetch<PortalReviewUser[]>("/external-access/review"),
    get: (kind: "clients" | "contractors", id: string) => apiFetch<PortalAccess>(`/external-access/${kind}/${id}`),
    setDomains: (kind: "clients" | "contractors", id: string, emailDomains: string) => apiFetch<{ emailDomains: string[] }>(`/external-access/${kind}/${id}/domains`, { method: "PUT", body: JSON.stringify({ emailDomains }) }),
    invite: (kind: "clients" | "contractors", id: string, email: string, name: string, allowOutside?: boolean) => apiFetch<PortalUser & { emailed: boolean }>(`/external-access/${kind}/${id}/users`, { method: "POST", body: JSON.stringify({ email, name, allowOutside }) }),
    updateUser: (userId: string, data: { active?: boolean; showDemo?: boolean; reviewed?: boolean; isMainContact?: boolean; allowOutside?: boolean }) => apiFetch<PortalUser>(`/external-access/users/${userId}`, { method: "PATCH", body: JSON.stringify(data) }),
    resend: (userId: string) => apiFetch<{ emailed: boolean }>(`/external-access/users/${userId}/resend`, { method: "POST" }),
  },
};
