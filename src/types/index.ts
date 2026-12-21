export interface CurrencyCtx {
  // Formats a USD amount; null/undefined (no value) gives "".
  fmt: (usdAmt: number | null | undefined, compact?: boolean) => string;
  // Same, with cents.
  fmtCents: (usdAmt: number | null | undefined) => string;
}

// Tech role must not see sales info, contract/project dollar values, contact info, the
// Workbook, or cost figures in Procurement — enforced for real server-side (see the role
// checks in the server's routes); this context just drives what the UI bothers to show.
// Defaults to "admin" for the brief instant before /api/auth/me resolves, since the actual
// security boundary is the backend, not this flag.
export type Role = "admin" | "tech";

// The real signed-in identity (from /api/auth/me), separate from RoleContext.
// `name` is the team name when the signed-in email is on the team (the server resolves it at
// sign-in); it's how tasks, owners and history record people. `displayName` is the full Microsoft
// name, shown in the user menu.
export interface SessionUserInfo { name: string; email: string; displayName?: string; canSwitchView?: boolean }

export type Page = "login" | "ops-dashboard" | "pipeline" | "project-detail" | "workbook" | "install-tracker" | "procurement" | "device-library" | "clients" | "inventory" | "my-tasks";

export type Stage = "lead" | "opportunity" | "assessment-scheduled" | "assessment-completed" | "proposal" | "negotiation" | "win" | "lose";

export type ProjectStage = "support" | "sla" | "planning" | "procurement" | "installation" | "commissioning" | "complete";

export type PipelineType = "sales" | "project";

export type LeadSource = "Tender" | "Single Source" | "Inbound" | "Referral" | "Recurring Client" | "Outbound";

export type QuoteType = "Video Surveillance" | "Access Control" | "Intercom" | "Multiple";

export type SystemType = "VSS" | "EAC" | "Intercom";

export type TaskStatus = "todo" | "in-progress" | "review" | "complete";

export type TaskPriority = "low" | "medium" | "high" | "urgent";

export type SupportType = "contract-support" | "pre-paid" | "post-paid" | "sla";


export type WorkbookTab = "asset-list" | "cost-margin" | "bom" | "synthesis";

export interface AuditLogEntry { id: string; projectId: string; event: string; details: string; timestamp: string; user: string; userEmail?: string; field?: string; oldValue?: string; newValue?: string; notificationType?: string; actionUrl?: string; }

export interface ChangeOrder {
  id: string; projectId: string; title: string; description: string; costImpact: number; status: "draft" | "submitted" | "approved" | "rejected"; submittedAt?: string; createdAt: string; updatedAt: string; createdBy: string;
  // EEST-020 (admins): the cost shows in CAMS only when switched on; clientSaw is what the client saw when deciding (null = no amount shown).
  showCostToClient?: boolean; clientSaw?: number | null;
  orders?: { id: string; poNumber: string | null; supplier: string | null }[];
}
export interface ChangeOrderDocument { id: string; filename: string; fileUrl: string; fileType?: string; fileSize?: number; uploadedBy?: string; createdAt: string; sharedWithClient: boolean; hasPrices: boolean }

export interface Project {
  // INT-27 (admins): whether the client and site are in CAMS, and CAMS's address.
  cams?: { url: string; client: boolean; site: boolean };
  id: string;
  name: string;
  // Seeded demo data (F24), shown with a Demo chip.
  isDemo?: boolean;
  client: string;
  clientId?: string;
  // The client site record the project is at (F22); location holds the site name.
  siteId?: string;
  // USD, entered by hand on sales deals; null when no value has been entered (F32).
  value: number | null;
  stage: Stage;
  risk: "low" | "medium" | "high";
  assignee: { name: string; initials: string; color: string };
  dueDate: string;
  cameras: number;
  devices: number;
  location: string;
  contacts?: { name: string; title: string; email: string; phone: string }[];
  // USD total of approved change orders (sent with project lists; 0 for Tech).
  approvedChangeOrderTotal?: number;
  summary?: string;
  notes?: string;
  collaborators?: { name: string; initials: string; color: string; role: string }[];
  // One of the usual sources, or free text (the sales forecast records people as lead sources).
  leadSource?: LeadSource | (string & {});
  // Sales forecast (F30), admin only: system type, chance of sale (0–1) and forecast close month/year.
  systemType?: string;
  chanceOfSale?: number | null;
  forecastCloseMonth?: number | null;
  forecastCloseYear?: number | null;
  stageHistory?: { stage: Stage | ProjectStage; date: string }[];
  createdAt?: string;
  updatedAt?: string;
  pipelineType?: PipelineType;
  projectStage?: ProjectStage | string;
  supportType?: SupportType;
  // A client's Client SLA item (not a real project dragged into that column), and what its card
  // shows. No money.
  isSlaItem?: boolean;
  sla?: { code: string; start: string | null; end: string | null; visitsPerYear: number; nextVisit: string | null; openVisits: number };
  // When installation starts (CAMS FEAT-006), and the client's site access answer from CAMS.
  installStart?: string | null;
  clientAccess?: ClientAnswer | null;
}

// GET /api/forecast — one row of the Lead Data sheet (a sales deal). Admin only.
export interface ForecastRow {
  id: string; name: string; stage: Stage; leadName: string; clientId: string | null;
  contactName: string; contactPhone: string; contactEmail: string; leadSource: string; leadOwner: string; systemType: string;
  value: number | null; chance: number | null; closeMonth: number | null; closeYear: number | null; isDemo: boolean;
}
// Procurement (F27). Costs (unitCost, shippingCost, otherCosts, total) come back for admins only.
export type PoStage = "ordered" | "shipped" | "arrived_jamaica" | "received" | "on_site";
export interface PurchaseOrderItem { id?: string; description: string; quantity: number; unitCost?: number | null; deviceId?: string; deviceName?: string; receivedAt?: string; projectAssetId?: string; }
// A project's Equipment list (EEST-040). No money: prices come from the asset list (admins only).
export type EquipmentStatus = "need" | "on_order" | "ready" | "installed";
export interface EquipmentOrderRef { orderId: string; lineId: string; quantity: number; stage: PoStage; expectedArrival: string | null; late: boolean; poNumber: string; supplier: string; open: boolean }
export interface EquipmentRow { assetId: string; needed: number; inStock: number; onOrder: number; installed: number; status: EquipmentStatus; orders: EquipmentOrderRef[]; devices: { id: string; name: string; zone: string; status: string }[]; itemIds: string[] }
export interface EquipmentList { rows: EquipmentRow[]; otherOrdered: (EquipmentOrderRef & { description: string })[]; otherReserved: { id: string; name: string; serialNumber?: string; kind: "unit" | "bulk"; quantity: number }[] }
export interface PurchaseOrderEvent { id: string; stage: PoStage; occurredAt: string; location?: string; note?: string; loggedBy?: string; }
export interface PurchaseOrder {
  // projectId null: a stock order for the warehouse (EEST-001).
  id: string; projectId: string | null; projectName: string | null; client: string; supplier: string; poNumber: string; carrier: string; carrierUrl: string;
  trackingNumber: string; trackingUrl: string | null; orderedDate: string | null; expectedArrival: string | null; stage: PoStage; late: boolean; notes: string;
  receivedAt?: string; items: PurchaseOrderItem[]; events: PurchaseOrderEvent[]; isDemo?: boolean; createdAt: string; updatedAt: string;
  shippingCost?: number | null; otherCosts?: number | null; total?: number;
}
export type PurchaseOrderInput = Partial<Pick<PurchaseOrder, "supplier" | "poNumber" | "carrier" | "carrierUrl" | "trackingNumber" | "orderedDate" | "expectedArrival" | "notes" | "shippingCost" | "otherCosts">> & { items?: PurchaseOrderItem[]; projectId?: string | null; changeOrderId?: string };
// Receiving an order (EEST-001): where each line will go, what it created, and its documents.
export interface ReceivePreviewLine { itemId: string; description: string; quantity: number; kind: "unit" | "bulk"; deviceName?: string; match: { id: string; name: string } | null }
export interface OrderInventoryItem { id: string; name: string; kind: "unit" | "bulk"; serialNumber?: string; quantity: number }
export interface OrderDocument { id: string; filename: string; fileUrl: string; fileType?: string; fileSize?: number; uploadedBy?: string; createdAt: string; docType: OrderDocType }
// Order files (EEST-017), admin only.
export type OrderDocType = "qb_po" | "supplier_quote" | "order_confirmation" | "invoice" | "packing_list" | "shipping" | "other";
export type ImportColumnField = "supplier" | "poNumber" | "orderedDate" | "expectedArrival" | "partNumber" | "description" | "quantity" | "unitCost" | "amount";
export type ImportColumns = Partial<Record<ImportColumnField, number>>;
export interface ReadOrderLine { partNumber: string | null; description: string | null; quantity: number | null; unitCost: number | null; deviceId: string | null; deviceName: string | null }
export interface ReadOrderFields { supplier: string | null; poNumber: string | null; orderedDate: string | null; expectedArrival: string | null; carrier: string | null; trackingNumber: string | null; shippingCost: number | null; otherCosts: number | null; total: number | null }
export interface FileTable { headers: string[]; columns: ImportColumns; remembered: boolean }
export interface OrderFileRead {
  fileToken: string; filename: string; fileSize: number; docType: OrderDocType; read: ReadOrderFields & { lines: ReadOrderLine[] };
  table?: FileTable; unreadable?: string; aiReady: boolean; duplicate: { id: string; poNumber: string; supplier: string; projectName: string | null } | null;
}
export interface OrderFileDiff {
  docType: OrderDocType; filename: string; table?: FileTable; unreadable?: string; aiReady: boolean; stage: PoStage; offerShipped?: boolean;
  fields: Record<string, { from: string | number | null; to: string | number }>;
  changes: { itemId: string; description: string; received: boolean; quantity: { from: number; to: number } | null; unitCost: { from: number | null; to: number } | null }[];
  newLines: ReadOrderLine[];
  packing: { itemId: string; description: string; ordered: number; listed: number | null; received: boolean }[];
  notOnOrder: { description: string | null; quantity: number | null }[];
}
export interface OrderFileApply { docId: string; fields?: Partial<PurchaseOrderInput>; changes?: { itemId: string; quantity?: number; unitCost?: number | null }[]; add?: (PurchaseOrderItem & { partNumber?: string | null })[]; stage?: "shipped"; receive?: string[]; receiveInto?: ItemLocation }
// Portal access (F25).
// A contractor company (F25, Item D): its main contact is also a portal person (isMainContact);
// other contacts are records only. Portal access is for named people only.
export interface ContractorContact { name: string; role: string; email: string; phone: string }
export interface ContractorCompany {
  id: string; name: string; trade?: string; contactName?: string; contactEmail?: string; contactPhone?: string;
  otherContacts?: ContractorContact[]; insuranceExpiry?: string | null; notes?: string;
  emailDomains: string[]; archived: boolean; isDemo?: boolean; activeUsers?: number; reviewCount?: number; projects?: { id: string; name: string }[];
}
export interface ContractorInput { name: string; trade?: string; contactName: string; contactEmail: string; contactPhone?: string; otherContacts?: ContractorContact[]; insuranceExpiry?: string | null; notes?: string; emailDomains?: string[] | string }
// Add a contractor in one dialog (EEST-025): the company, the people to invite and its projects.
export interface NewContractorInput { name: string; trade?: string; emailDomains: string; people: { name: string; email: string; allowOutside?: boolean }[]; projectIds?: string[]; work?: ContractorProjectWork[] }
// "Add to a project" (EEST-028): what a contractor company does on one project.
export interface ContractorProjectWork { projectId: string; zoneIds: string[]; types: string[]; tasks: { title: string; dueDate: string | null; assignee: string | null }[]; onSiteStart: string | null; onSiteFinish: string | null }
export interface ProjectWorkOptions { projectId: string; projectName: string; linked: boolean; onSiteStart: string | null; onSiteFinish: string | null; zones: { id: string; name: string; types: { type: string; total: number; free: number; mine: number; other: number }[] }[] }
export interface ContractorWorkResult { projectId: string; projectName: string; subcontractorId: string; devices: number; skipped: number; tasks: number }
export interface PortalUser { id: string; email: string; name: string; role: "client" | "contractor"; active: boolean; showDemo: boolean; isMainContact?: boolean; needsAccessReview?: boolean; invitedBy?: string; invitedAt?: string; lastLogin?: string; phone?: string; outsideApprovedBy?: string; outsideApprovedAt?: string }
// Someone who had portal access through their company's email domain, waiting for an admin to keep or remove them.
export interface PortalReviewUser extends PortalUser { companyId: string; companyName: string }
export interface PortalAccess { id: string; name: string; emailDomains: string[]; users: PortalUser[] }
export type ForecastField = "leadName" | "contactName" | "contactPhone" | "contactEmail" | "leadSource" | "leadOwner" | "systemType" | "value" | "chance" | "closeMonth";

// A task made from a CAMS service request (F26). syncStatus: closing the request in CAMS after the
// task is completed here (pending, failed, done), or closed_in_cams when CAMS closed it first.
export interface TaskCams { requestId: number; srCode: string | null; url: string | null; requester: string | null; camsStatus: string | null; syncStatus: "pending" | "failed" | "done" | "closed_in_cams" | null; syncError: string | null; syncAttempts: number; syncAt: string | null; messages?: number; }
// A message from the CAMS request's chat, shown on its task (CAMS FEAT-005).
export interface CamsTaskMessage { id: number; side: "etech" | "client"; author: string | null; comment: string; at: string; }
export interface Task { id: string; projectId: string; title: string; description?: string; assignee?: string; subcontractorId?: string; status: TaskStatus; priority: TaskPriority; dueDate?: string; createdAt: string; updatedAt: string; cams?: TaskCams; completionNotes?: string; maintenance?: { total: number; serviced: number; clientAnswer?: ClientAnswer | null };
  // EEST-019 (Planner).
  assignees?: string[]; bucketId?: string | null; sortOrder?: number | null; startDate?: string | null; repeat?: TaskRepeat | null;
  notesInternal?: boolean; createdBy?: string | null; completedAt?: string | null;
  checklist?: { done: number; total: number; items?: { id: string; text: string; done: boolean }[] }; preview?: TaskAttachment; commentCount?: number; attachmentCount?: number;
  previewAttachmentId?: string | null; nextTask?: Task; }
export interface TaskRepeat { freq: "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom"; every?: number; unit?: "day" | "week" | "month" | "year" }
export interface TaskBucket { id: string; name: string; sortOrder: number }
export interface TaskPlan { buckets: TaskBucket[] }
export interface TaskChecklistItem { id: string; text: string; done: boolean }
export interface TaskAttachment { id: string; kind: "file" | "link"; name: string; url: string; fileType?: string | null; fileSize?: number | null; addedBy?: string; createdAt?: string }
export interface TaskComment { id: string; author: string; authorEmail: string; body: string; createdAt: string }
export interface TaskDetails { checklist: TaskChecklistItem[]; attachments: TaskAttachment[]; comments: TaskComment[]; activity: { user: string; action: string; at: string }[] }
export type TaskBulkAction = "bucket" | "assign" | "due" | "priority" | "complete" | "delete";
// My Tasks (EEST-019, technicians only).
export interface MyTask { id: string; projectId: string; projectName: string; title: string; description: string; status: TaskStatus; priority: TaskPriority; dueDate: string | null; startDate: string | null; createdAt: string; completedAt: string | null; assignees: string[]; assignedToMe: boolean; createdByMe: boolean; cams: boolean }
export interface PrivateTask { id: string; private: true; title: string; description: string; status: TaskStatus; priority: TaskPriority; dueDate: string | null; createdAt: string; completedAt: string | null }
export interface MyTasksData { name: string; tasks: MyTask[]; private: PrivateTask[] }
// The My Tasks home (EEST-032), read only. No money.
export interface MyTasksHome {
  places: Record<string, { siteName: string | null; address: string | null }>;
  projects: { id: string; name: string; client: string; lead: string | null; openTasks: number; nextDue: string | null; devices: number; installed: number }[];
  devicesToInstall: { projectId: string; projectName: string; zoneId: string; zoneName: string; count: number }[];
  // INT-13: your devices blocked by an open constraint.
  waitingOnOthers?: { constraintId: string; title: string; neededFrom: "client" | "etech" | "contractor"; neededBy: string | null; status: "open" | "arranged"; siteName: string | null; projectId: string; projectName: string; devices: number }[];
  serviceRequests: { taskId: string; projectId: string; title: string; srCode: string; clientCode: string | null; status: string | null; url: string | null }[];
  visits: { taskId: string; projectId: string; title: string; dueDate: string | null }[];
  mentions: { id: string; taskId: string; projectId: string; taskTitle: string; projectName: string; author: string | null; body: string; createdAt: string }[];
}
// A client's answer from CAMS "Needs your attention" (CAMS FEAT-006).
export interface ClientAnswer { status: "confirmed" | "suggested" | "problem"; date?: string | null; note?: string | null; forDate: string; by: string; email: string; at: string; }
// One device on a maintenance visit booked from CAMS Service Due (INT-3).
export interface MaintenanceItem { id: string; name: string; zone: string; type: string; dueDate: string | null; servicedAt: string | null; servicedBy: string | null; syncedToCams: boolean; }
export interface CamsUnmatchedRequest { requestId: number; camsClientId: number | null; camsClientName: string; srCode: string | null; subject: string; status: string | null; receivedAt: string; }

export interface DocumentItem { id: string; projectId: string; filename: string; fileUrl: string; fileType?: string; fileSize?: number; uploadedBy?: string; createdAt: string; sharedWithClient?: boolean; contractorCompanyName?: string; includeInHandover?: boolean; handoverAllowed?: boolean; }

// INT-14: a completed project's Handover Pack (admins).
export interface HandoverStatus {
  complete: boolean; isDemo: boolean; auto: boolean; building: boolean; exists: boolean; released: boolean;
  builtAt: string | null; firstBuiltAt: string | null; pages: number | null; pdfBytes: number | null; zipBytes: number | null; photos: number | null;
  error: string | null; stale: boolean; emailedAt: string | null;
  // INT-19: the pack's PDFs (Project overview first, then one per system installed).
  files: { key: string; title: string; pages: number; bytes: number }[];
}

// GET /api/dashboard/ops (server/src/routes/dashboard.ts).
export interface OpsDashboardData { supportTasksClosed30d: number }

// The signed-in person's own notification (event = its title).
export interface NotificationItem { id: string; projectId?: string; event: string; details?: string; isRead: boolean; timestamp: string; notificationType?: string; actionUrl?: string; }

export interface QuoteLineItem {
  id: string;
  itemNumber: string;
  description: string;
  unitCost: number;
  quantity: number;
  markupPercent: number;
  sellPrice: number;
  costTotal: number;
  sellTotal: number;
  profit: number;
  projectAssetId?: string;
  // An asset-synced line whose cost was edited by hand; asset edits then leave the cost alone.
  costOverridden?: boolean;
  // Bumped by the server on every write; sent back with updates for the 409 conflict check.
  version?: number;
  // Set on lines generated by the Professional Services labour calculator (rate in USD/hour).
  labour?: { role: string; hours: number; rate: number };
}

export interface QuoteCategory {
  id: string;
  name: string;
  type: QuoteType;
  system: SystemType;
  sectionNumber: number;
  importRatePercent: number;
  lineItems: QuoteLineItem[];
  contingency?: QuoteLineItem;
}

export interface Quote {
  id: string;
  clientName: string;
  refNumber: string;
  date: string;
  quoteType: QuoteType;
  categories: QuoteCategory[];
  projectId?: string;
  // Quote versions: only a draft can be edited; sending freezes it.
  revision?: number;
  // The one version per project the client share link shows.
  sharedWithClient?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type InstallStatus = "pending" | "in-progress" | "complete" | "failed";

export interface InstallDevice { id: string; name: string; type: "camera" | "access" | "nvr" | "door" | "panel" | "power" | "server" | "intercom" | "software"; model?: string; location: string; status: InstallStatus; assignee: string; notes?: string; installedPhotos?: string[]; asBuilt?: AsBuilt; projectAssetId?: string; camsSentAt?: string; inventoryUnitId?: string; noStockReserved?: boolean; subcontractorId?: string; door?: DoorAssignment; }

// Send to CAMS (routes/cams.ts).
export type CamsImportType = "cameras" | "doors" | "servers" | "storage" | "switches" | "intrusion" | "stations" | "monitors" | "software" | "other_equipment";
export interface CamsPlan {
  camsClientId: number | null;
  zones: { id: string; name: string; devices: { id: string; name: string; status: InstallStatus; sentAt: string | null; camsType: CamsImportType | null; skipReason: string | null }[] }[];
}
export interface CamsSendResult { imported: Partial<Record<CamsImportType, number>>; total: number; created?: number; updated?: number; errors: { type: CamsImportType; error: string }[]; createdZones: string[] }

// INT-12: what the one-time matching of install zones to client sites did.
export interface SiteMatchingReport { at: string; byMapping: string[]; byName: string[]; created: string[]; restored: string[]; noSite: number; noClient: string[] }
// INT-24: linked clients' sites made to match CAMS's, per client; devices with no site.
export interface CamsClientSiteResult { client: string; matched: string[]; renamed: string[]; created: string[]; merged: string[]; retired: string[]; devicesMoved: number; noSite: string[] }
export interface NoSiteDevice { id: string; name: string; projectId: string; projectName: string; clientId: string | null; formerSite: string | null }
export interface NoSiteDevices { devices: NoSiteDevice[]; sites: Record<string, { id: string; name: string }[]> }
export interface CamsSiteMatching {
  int12: SiteMatchingReport | null;
  int24: { at: string; clients: CamsClientSiteResult[]; skipped: string[] } | null;
  noSite: NoSiteDevice[];
  audit: { event: string; details: string; by: string | null; at: string }[];
}
// INT-12: an install zone is the project's place at a client site (siteId); name is the site's name.
// INT-13: a constraint ("Needs from client") on a project.
export type ConstraintNeededFrom = "client" | "etech" | "contractor";
export type ConstraintStatus = "open" | "arranged" | "resolved";
export interface ProjectConstraint {
  id: string; projectId: string; title: string; details: string; neededFrom: ConstraintNeededFrom; siteId: string | null; siteName: string | null;
  neededBy: string | null; blocksSite: boolean; deviceIds: string[]; blockedDeviceIds: string[]; showToClient: boolean; status: ConstraintStatus;
  arrangedNote: string | null; arrangedDate: string | null; arrangedBy: string | null; arrangedAt: string | null; resolvedBy: string | null; resolvedAt: string | null;
  clientNotifiedAt: string | null; createdBy: string | null; createdAt: string; updatedAt: string;
  files?: { id: string; filename: string; url: string; uploadedBy: string | null; createdAt: string }[];
}
export interface ConstraintInput { title?: string; details?: string; neededFrom?: ConstraintNeededFrom; siteId?: string | null; neededBy?: string | null; blocksSite?: boolean; deviceIds?: string[]; showToClient?: boolean; status?: "open" | "resolved" }
export interface InstallZone { id: string; name: string; siteId?: string; devices: InstallDevice[]; projectId?: string; clientCode?: string; isQuickSupport?: boolean; doors?: InstallDoor[] }

// A device's tags: the ones an admin set, such as "Panoramic" or "IR". The Device Library adds the ones its
// specs show (src/pages/device-library/shared.ts deviceTags).
export type DeviceTag = string;

export type CameraType = "Dome" | "Bullet" | "PTZ" | "Box" | "Panoramic" | "Thermal";

export interface CatalogDevice {
  id: string;
  model: string;
  manufacturer: string;
  category: "camera" | "access-control" | "nvr" | "analytics" | "intercom" | "other" | "switch" | "poe-injector" | "patch-panel" | "rack" | "ups" | "server" | "monitor" | "storage";
  system: SystemType;
  cameraType?: CameraType;
  resolution?: string;
  lens?: string;
  sensor?: string;
  nightVision?: string;
  weatherRating?: string;
  powerInput?: string;
  storage?: string;
  channels?: string;
  readers?: string;
  authentication?: string;
  price?: number;
  sku?: string;
  discontinued?: boolean;
  imageUrl?: string;
  frameRate?: string;
  compression?: string;
  fov?: string;
  operatingTemp?: string;
  msrp?: number;
  tags?: DeviceTag[];
  // EEST-058: what a supplier's site says about the model.
  description?: string;
  specs?: { label: string; value: string }[];
  datasheetUrl?: string;
  sourceUrl?: string;
  sourceImageUrl?: string;
  sourceSupplier?: string;
  sourceSupplierId?: string;
  sourceUpdatedAt?: string;
  supplierChangeNote?: string;
  possiblyDiscontinued?: boolean;
  possiblyDiscontinuedReason?: string;
  // EEST-067: the photo is a cut-out (plain background taken out), or an admin chose the original over one.
  photoCutOut?: boolean;
  photoOriginal?: boolean;
  // EEST-068: the original was kept instead of a cut-out, and why.
  photoKeptReason?: string;
}

// EEST-068: Check cut-outs: a library device's original photo and cut-out side by side.
export interface PhotoCutout {
  id: string; model: string; manufacturer: string; originalUrl: string; cutUrl: string | null;
  status: "cut" | "kept" | null; reason: string | null; removedShare: number | null; usingOriginal: boolean; reviewed: boolean;
}

// EEST-058: the Device Library's suppliers and what their sites list.
export type SupplierMethod = "sync" | "off";
export interface DeviceSupplier {
  id: string; name: string; website: string; method: SupplierMethod; reader: string; pages: string[]; categories: string[]; needsBrowser: boolean; nextSyncAt: string | null;
  syncing: boolean; queued: boolean; progress: { done: number; total: number } | null; lastSyncMs: number | null; lastSyncAt: string | null; lastSyncOk: boolean | null; lastSyncError: string | null;
  lastSyncSummary: { found?: number; new?: number; updated?: number; photos?: number; withSpecs?: number; possiblyDiscontinued?: number; pageErrors?: number } | null;
  syncCount: number; newCount: number; modelCount: number; libraryCount: number;
}
export interface SupplierProduct {
  id: string; supplierId: string; supplier: string; model: string; name: string; manufacturer: string; category: CatalogDevice["category"];
  supplierCategory: string | null; description: string | null; partNumber: string | null; specs: { label: string; value: string }[];
  imageUrl: string | null; datasheetUrl: string | null; sourceUrl: string; endOfSale: boolean; possiblyDiscontinued: boolean; firstSeenAt: string; photoSource?: string | null;
  // Imported once from the web rather than read by a sync: the maker's own page, where the photo came from,
  // and "Specs not found" when no page confirmed the model's specs.
  importSource?: "web" | null; officialUrl?: string | null; photoPageUrl?: string | null; specsNote?: string | null;
}

export interface Column { id: Stage; label: string; color: string; }

export interface ProjectColumn { id: ProjectStage; label: string; color: string; }

export type AssetCategory = "camera" | "access-control" | "network-hardware" | "cable-wire" | "intercom" | "software" | "other";

export interface CableSpec {
  cableType: "CAT-6" | "CAT-6A" | "Fiber-SM" | "Fiber-MM" | "Coax-RG59" | "Power-18AWG" | "Power-14AWG" | "Speaker-Wire" | "Other";
  lengthFt?: number;
  shielding?: "UTP" | "STP" | "FTP";
  jacketRating?: "Plenum (CMP)" | "Riser (CMR)" | "PVC (CM)" | "Direct Burial";
  connectorType?: string;
  color?: string;
  runDescription?: string;
  costPerFt?: number;
}

export type AccessControlType = "Biometric" | "Card Reader" | "Push/Request Button" | "Key Override" | "Lock" | "Buzzer";

export interface ProjectAsset {
  id: string;
  projectId: string;
  // EEST-003: a manual item's description (or a stock item's name); how much is reserved stock; for
  // assets to be ordered, how many units of the model are in storage.
  description?: string;
  linkedQuantity?: number;
  availableInStock?: number;
  category: AssetCategory;
  system: SystemType;
  deviceStoreRef?: string;
  accessControlType?: AccessControlType;
  cableSpec?: CableSpec;
  unitCost?: number;
  quantity: number;
  location: string;
  zoneId?: string;
  purpose: string;
  coveragePhotos?: string[];
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type IconType = React.ComponentType<{ className?: string }>;

export interface SynthesisOverride { id: string; projectId: string; sectionNumber: string; overrideValue: number | null; isOverridden: boolean; overriddenBy?: string; overriddenAt?: string; }

// As-built details recorded for an installed device.
export interface AsBuilt { serialNumber: string | null; macAddress: string | null; ipAddress: string | null; firmware: string | null; warrantyExpiry: string | null }
// approver: "receives approval requests" (change order emails, EEST-010).
export interface ClientContact { name: string; title?: string; email?: string; phone?: string; approver?: boolean }
export interface ClientSiteRef { id: string; name: string; address: string }
// A client's maintenance SLA (EEST-015). running: on and not past its end date. answered: someone
// has answered the SLA question (existing clients start unanswered).
export interface ClientSla { on: boolean; start: string | null; end: string | null; visitsPerYear: number; answered: boolean; running: boolean }
export interface ClientSlaInput { has: boolean; start?: string | null; end?: string | null; visitsPerYear?: number }
// Contacts, mainContact and openDealValue are empty/absent for Tech (the server leaves them out).
// Client logos (INT-7): up to four PNG data URLs and how each logo shows per theme.
export type LogoMode = "original" | "dark" | "invert" | "recolour" | "backing";
export interface LogoChoice { mode: LogoMode; color?: string }
export interface LogoDisplay { full?: { light?: LogoChoice; dark?: LogoChoice }; icon?: { light?: LogoChoice; dark?: LogoChoice } }
// INT-15: originals says which files have the upload kept beside them (background removed).
export type LogoFileKey = "full" | "fullDark" | "icon" | "iconDark";
export interface ClientLogos { full: string | null; fullDark: string | null; icon: string | null; iconDark: string | null; display: LogoDisplay | null; updatedAt: string | null; originals?: Partial<Record<LogoFileKey, true>> }
export type ClientLogosInput = Partial<{ full: string | null; fullDark: string | null; icon: string | null; iconDark: string | null; display: LogoDisplay | null; originals: Partial<Record<LogoFileKey, string>> }>;

// A business on deals with no client record (only CAMS-linked businesses are clients).
export interface Lead { name: string; deals: { id: string; name: string; stage: string; pipelineType: string }[]; contacts: { name: string; email: string }[] }
export interface ClientSummary {
  id: string; name: string; code?: string; archived: boolean; isDemo?: boolean; maintenanceSla?: boolean; sla?: ClientSla; camsLinked?: boolean; fullNameNeeded?: boolean; contacts: ClientContact[]; mainContact?: ClientContact; sites: ClientSiteRef[];
  projectCount: number; activeProjects: number; openDeals: number; openDealValue?: number; lastActivity: string | null;
}
// INT-26: a device CAMS has at a client site.
export interface CamsSiteDevice { id: string; name: string; type: string; model?: string; serialNumber?: string }
// INT-27: a client's devices in CAMS, as the client page shows them (state "error": couldn't load).
export interface CamsClientDevices { state: "loading" | "ok" | "error" | "unlinked"; camsUrl?: string; sites: Record<string, CamsSiteDevice[]>; unsited: CamsSiteDevice[]; total: number | null; offline?: number }
// Dashboard › Support: linked clients' devices CAMS shows as Offline, by site.
export interface CamsOffline { camsUrl: string; total: number; clients: { id: string; code: string; name: string; offline: number; sites: { name: string; devices: { name: string; type: string }[] }[] }[] }
// INT-27: what CAMS has now for a device sent to it.
export interface CamsDeviceNow { inCams: boolean; removed?: boolean; camsUrl?: string; updated?: string[]; status?: string | null; site?: string | null; zoneId?: string; asBuilt?: AsBuilt }
export interface ClientInstalledDevice { id: string; name: string; type: string; serialNumber?: string; projectId: string; projectName: string }
export interface ClientSite { id: string; clientId: string; name: string; address: string; notes: string; contacts: ClientContact[]; archived: boolean; camsZoneId?: number | null; projectIds: string[]; installed: ClientInstalledDevice[] }
export interface ClientActivity { id: string; kind: "audit" | "task"; title: string; details: string; user: string; at: string; projectId: string; projectName: string }
export interface ClientDetail extends ClientSummary {
  siteRecords: ClientSite[];
  // Demo projects for the client's CAMS portal (EEST-016), admins only.
  // wonValue and openPipeline are admin-only.
  summary: { wonValue?: number; openPipeline?: number; activeProjects: number; installedDevices: number; openSupportTasks: number };
  projects: { id: string; name: string; value: number | null; stage: Stage; projectStage?: ProjectStage | null; pipelineType: PipelineType; location: string; siteId?: string; dueDate: string; assigneeName: string; isDemo?: boolean }[];
  activity: ClientActivity[];
}
export interface ClientMergePreview { from: { id: string; name: string; code?: string }; projects: { id: string; name: string }[]; sites: { name: string; mergesInto?: string }[]; contacts: string[] }
// Opens New Project on the Pipeline pre-filled (the Clients page's New deal / New project buttons).
export interface NewProjectPrefill { pipelineType: PipelineType; clientId: string; clientName: string; siteId?: string }
export interface SearchResults {
  projects: { id: string; name: string; client: string; pipelineType: PipelineType; stage: string }[];
  clients: { id: string; name: string; code?: string; projectCount: number }[];
  devices: { id: string; name: string; sku?: string; category: string }[];
  serials: { id: string; deviceName: string; serialNumber?: string; macAddress?: string; projectId: string; projectName: string }[];
  // Inventory units matched by serial or MAC.
  units: { id: string; name: string; serialNumber?: string; macAddress?: string; status: string }[];
}
export interface TeamMemberInfo { name: string; email: string }
// An Outlook event; start/end are Jamaica local "YYYY-MM-DDTHH:mm:ss".
export interface CalendarEvent { id: string; email: string; subject: string; start: string; end: string; isAllDay: boolean; location: string; notes: string; isTaskEvent: boolean; webLink?: string }

export interface AuditTarget { entityType: "line-item" | "override"; entityId: string; field: string; quoteId?: string }
// Entries with entityType/entityId/field can be reverted; older ones are free text only.
export interface WorkbookSettings { minMargin: number; updatedBy: string | null; updatedAt: string | null; }
export interface WorkbookAuditEntry extends Partial<AuditTarget> { id: string; projectId: string; fieldPath: string; oldValue: string; newValue: string; changedBy: string; changedAt: string; }

export interface AssetListItem { id: string; item: string; qty: number; cost: number; markupPercent: number; sell: number; costTotal: number; total: number; profit: number; isProjectAsset?: boolean; deviceType?: string; system?: SystemType; sourceCategory?: string; sourceItemId?: string; }

export type InventoryKind = "unit" | "bulk";
export type UnitStatus = "in_storage" | "reserved" | "installed" | "defective" | "under_repair" | "to_be_returned" | "returned_to_supplier" | "retired";
// Pre-F19 log rows keep their free-text action (e.g. "Sold"), so action is any string.
export type InventoryAction = "received" | "check_out" | "check_in" | "reserve" | "install" | "remove_from_site" | "mark_defective" | "send_for_repair" | "send_to_supplier" | "retire" | "adjust" | "move";
// EEST-057: where an item is. Technician vehicle needs the technician, With client the client
// (site optional), Other a short note.
export type ItemLocationType = "storage" | "vehicle" | "client" | "other";
export interface ItemLocation { type: ItemLocationType; technician?: string; clientId?: string; siteId?: string; note?: string }
export interface InventoryCategory { id: string; name: string; archived: boolean }
// purchaseCost is only ever sent to admins.
export interface InventoryItem {
  id: string; kind: InventoryKind; name: string; isDemo?: boolean; status?: UnitStatus; quantityOnHand: number;
  deviceId?: string; manufacturer?: string; model?: string; deviceImageUrl?: string; sku?: string;
  categoryId?: string; category?: string; partNumber?: string; sizeSpec?: string; compatibleWith?: string; supplier?: string; photos: string[]; notes?: string; lowStockLevel?: number;
  serialNumber?: string; macAddress?: string; purchaseDate?: string; warrantyExpiry?: string; purchaseCost?: number;
  // locationName is the full label, e.g. "With client · KFTL (Main warehouse)".
  location?: ItemLocation; locationName?: string; storageSpot?: string; projectId?: string; projectName?: string; installDeviceId?: string;
  // Counted (bulk) stock only: how many are assigned to / installed at each project (EEST-009).
  projects?: { projectId: string; projectName: string; reserved: number; installed: number }[];
  createdAt: string; updatedAt: string;
}
export interface InventoryTransaction { id: string; itemId: string; itemName?: string; userName: string; action: InventoryAction | string; quantity: number; quantityAfter?: number; statusAfter?: UnitStatus; purpose?: string; notes?: string; projectId?: string; projectName?: string; locationName?: string; destination?: string; holderName?: string; batchId?: string; purchaseOrderId?: string; purchaseOrderLabel?: string;
  // The other items in the same batch action (item detail only).
  batchItems?: { id: string; name: string; serialNumber?: string; quantity: number }[]; createdAt: string; }
export interface InventoryItemDetail extends InventoryItem { transactions: InventoryTransaction[] }
export type InventoryBatchAction = "check_in" | "reserve" | "mark_defective" | "move";
export interface ProjectInventory {
  units: (InventoryItem & { latest?: InventoryTransaction; assetLabel?: string })[];
  bulk: { id: string; name: string; quantityOnHand: number; reserved: number; installed: number; latest?: InventoryTransaction; assetLabel?: string }[];
}
// Stock that can be added to a project from Inventory (EEST-003). unitCost: admins only.
export interface StockGroup {
  key: string; kind: "unit" | "bulk"; name: string; model?: string; deviceId?: string; assetCategory: AssetCategory;
  available: number; reservedHere: number; locations: string; unitCost?: number | null;
}
export interface InventoryImportCheck { index: number; kind: InventoryKind; name: string; errors: string[] }
export interface InventoryActionInput { action: InventoryAction; quantity?: number; purpose?: string; projectId?: string; location?: ItemLocation; destination?: string; notes?: string }

export interface Subcontractor { id: string; projectId: string; name: string; trade?: string; email?: string; contractorCompanyId?: string | null; contractorCompanyName?: string | null; createdAt: string; documents: { id: string; filename: string; fileUrl: string; uploadedBy?: string; createdAt: string; }[]; paperworkRequests?: PaperworkRequest[]; }
// Paperwork E-Tech asked a portal contractor for (Item C); answered when they upload against it.
export interface PaperworkRequest { id: string; title: string; note: string; requestedBy: string | null; requestedAt: string; fulfilledAt: string | null; document: { filename: string; fileUrl: string } | null }


export interface PublicApproval { signerName: string; approvedAt: string }
// What CAMS needs beyond the as-built details (INT-2): door details with CAMS's own values, and the camera login.
export interface CamsDetails { reader: string | null; lockType: string | null; controllerType: string | null; cameraUsername: string | null; cameraPassword: string | null }
// Door parts (Item A): a reader, lock, controller or other door hardware belongs to a door by name in
// its zone (a controller to one or more); the door keeps its swing, access type and anti-passback.
export type DoorPart = "reader" | "lock" | "controller" | "other";
export interface DoorAssignment { part: DoorPart; doors: string[] }
export interface InstallDoor { id: string; name: string; doorSwing: string | null; accessType: string | null; antiPassback: string | null }
export interface DoorInput { part?: DoorPart; doors?: string[]; doorSwing?: string; accessType?: string; antiPassback?: string }
export interface CommissioningItem { id: string; projectId: string; deviceId?: string; deviceName: string; location?: string; status: "pending" | "pass" | "fail"; notes?: string; photos?: string[]; createdAt?: string; updatedAt?: string; asBuilt?: AsBuilt; camsKind?: "door" | "camera" | "other"; camsDetails?: CamsDetails; door?: DoorAssignment; zoneDoors?: InstallDoor[]; camsSentAt?: string; }

export interface TutorialStep { target: string; title: string; description: string }

export interface TutorialRequest { key: string; steps: TutorialStep[] }

export interface TutorialCtxValue {
  seen: Set<string>;
  seenLoaded: boolean;
  current: TutorialRequest | null;
  enqueue: (req: TutorialRequest) => void;
  dequeue: (key: string) => void;
  complete: () => void;
  replay: (req: TutorialRequest) => void;
}

// An export (F29) the signed-in person can run.
export interface ExportInfo { key: string; label: string; description: string; format: "xlsx" | "pdf" }

// The dashboards' charts (F31). Amounts in USD. sales is null for technicians.
export interface ForecastTotals { totalProjected: number; weighted: number; conservative: number; conservativeProfit: number; totalWon: number; wonProfit: number }
// The dashboards (F36). Amounts in USD; sales is null for technicians. Each KPI has its value now,
// the previous period's and 12 points ending with the current period.
export interface DashKpi { value: number | null; prev: number | null; spark: (number | null)[] }
// kind "project" (EEST-014): an overdue or behind project, with its overdue tasks and late orders
// folded in (project holds the client's name there; days is days overdue, negative when not yet due).
export interface DashAttention {
  kind: "project" | "task" | "late-order" | "arriving" | "low-stock"; id: string; label: string; assignee: string; projectId: string; project: string; days: number;
  status?: "overdue" | "behind"; due?: string; installedPct?: number | null; team?: string[]; overdueTasks?: number; lateOrders?: number;
}
export interface DashSupportTask { id: string; title: string; client: string; assignee: string; age: number; due: string | null; overdue: boolean; projectId: string }
export interface DashDeal { id: string; client: string; name: string; value: number | null; days: number }
export interface DashLoad { name: string; open: number; overdue: number }
export interface DashboardCharts {
  generatedAt: string;
  sales: null | {
    year: number; summary: ForecastTotals;
    kpis: Record<"projected" | "weighted" | "conservative" | "won" | "openDeals" | "winRate", DashKpi>;
    openValue: number; monthly: number[]; cumulative: number[]; wonByMonth: number[];
    funnel: { stage: Stage; count: number; value: number | null; conversion: number | null }[];
    stages: { stage: Stage; count: number; value: number; withoutValue: number; weighted: number; avgDays: number | null; deals: DashDeal[] }[];
    topDeals: (DashDeal & { stage: Stage; chance: number | null })[];
    systems: { name: string; weighted: number; other: boolean }[];
    owners: { name: string; weighted: number; won: number }[];
    closing: { count: number; value: number; rows: { id: string; client: string; name: string; value: number | null; chance: number | null; month: number; year: number; owner: string; initials: string; color: string }[] };
    wonLost: { month: string; wonCount: number; wonValue: number; lostCount: number; lostValue: number }[];
  };
  projects: {
    kpis: Record<"active" | "installed" | "commissioned" | "overdue" | "late" | "arriving", DashKpi>;
    devices: number; installedDevices: number; commissionedDevices: number;
    byStage: { stage: ProjectStage; count: number }[];
    active: { id: string; name: string; client: string; stage: ProjectStage; due: string | null; devices: number; installed: number; commissioned: number }[];
    activeCount: number; attention: DashAttention[]; attentionCount: number;
    procurement: { stages: { stage: PoStage; count: number }[]; late: number; nextArrival: string | null };
    // Waiting on the client (EEST-007): change orders sent and not yet decided, longest waiting first.
    waiting: { id: string; projectId: string; project: string; client: string; what: string; kind: "change-order"; sentAt: string; daysWaiting: number; team: string[] }[];
    workload: DashLoad[];
  };
  support: {
    kpis: Record<"open" | "overdue" | "closed" | "median" | "oldest" | "cams", DashKpi>;
    weekly: { week: string; opened: number; closed: number; backlog: number }[];
    ages: { label: string; count: number }[];
    byClient: DashLoad[]; byTech: DashLoad[];
    attention: DashSupportTask[]; openCount: number;
    camsProblems: { id: string; title: string; projectId: string; project: string }[];
  };
}

// One client list with CAMS (INT-1) and the CAMS link's sync status (INT-0), admins only.
export interface CamsClientLinks {
  camsClients: { camsId: number; camsName: string; camsFullName?: string | null; linked: { id: string; name: string; code?: string | null } | null; mismatch: boolean; suggestion: { id: string; name: string; code?: string | null; reason: string } | null }[];
  unlinkedClients: { id: string; name: string; code?: string | null }[];
  // INT-9: linked clients with no code (CAMS keeps its name for them until one is added).
  needsCode?: { id: string; name: string; camsName: string | null }[];
  // INT-16: clients whose name is still their code (made from a CAMS client).
  needsFullName?: { id: string; name: string; code: string }[];
}
export interface CamsSyncStatus {
  configured: boolean; lastSync: string | null; pending: number; failed: number; failedCloses: number;
  problems: { id: number; kind: string; label: string; status: "pending" | "failed"; attempts: number; error: string | null; at: string | null }[];
}

// CAMS client portal users and invites, managed from EEST (INT-8). Read live from CAMS.
export type CamsPortalRole = "client_admin" | "client_user";
export interface CamsPortalUser { id: number; email: string; first_name: string | null; last_name: string | null; role: CamsPortalRole; status: string; created_at: string; onboarded_at: string | null; twofa_method?: "email" | "app" | null; client_id: number; client_name: string; zones: string[]; eest_client_id?: string | null; eest_client_name?: string | null }
export interface CamsPortalInvite { id: number; email: string; first_name: string | null; last_name: string | null; role: CamsPortalRole; client_id: number; client_name: string; expires_at: string; created_at: string; zones: string[]; eest_client_id?: string | null; eest_client_name?: string | null }
export interface CamsPortalUsers { camsClientId?: number; users: CamsPortalUser[]; invites: CamsPortalInvite[]; zones?: { id: number; name: string }[] }
