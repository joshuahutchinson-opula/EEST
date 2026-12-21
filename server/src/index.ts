// Node 18 doesn't expose the Web Crypto API as a global the way Node 20+ does,
// but jose's webapi build (loaded dynamically in lib/microsoftAuth.ts) assumes
// globalThis.crypto exists. Polyfill it before anything else runs.
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) {
  (globalThis as unknown as { crypto: Crypto }).crypto = webcrypto as unknown as Crypto;
}

import { Sentry, sentryEnabled } from "./instrument";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { initDB } from "./db";
import projectsRouter from "./routes/projects";
import quotesRouter from "./routes/quotes";
import devicesRouter from "./routes/devices";
import deviceSuppliersRouter from "./routes/deviceSuppliers";
import installRouter, { logAdminAssignedDevices } from "./routes/install";
import authRouter from "./routes/auth";
import { authMiddleware } from "./middleware/auth";
import changeOrdersRouter from "./routes/changeOrders";
import auditRouter from "./routes/audit";
import tasksRouter from "./routes/tasks";
import myTasksRouter from "./routes/myTasks";
import documentsRouter from "./routes/documents";
import notificationsRouter from "./routes/notifications";
import workbookRouter from "./routes/workbook";
import inventoryRouter from "./routes/inventory";
import procurementRouter from "./routes/procurement";
import commissioningRouter from "./routes/commissioning";
import subcontractorsRouter from "./routes/subcontractors";
import projectAssetsRouter from "./routes/project-assets";
import tutorialsRouter from "./routes/tutorials";
import publicRouter from "./routes/public";
import filesRouter from "./routes/files";
import calendarRouter from "./routes/calendar";
import clientsRouter from "./routes/clients";
import searchRouter from "./routes/search";
import camsRouter from "./routes/cams";
import camsUsersRouter from "./routes/camsUsers";
import integrationsRouter from "./routes/integrations";
import camsDirectoryRouter from "./routes/camsDirectory";
import camsPortalRouter from "./routes/camsPortal";
import { startCamsOutbox } from "./lib/camsSync";
import { runInt9CodeFix } from "./lib/int9Codes";
import { runInt16NameResync } from "./lib/int16Names";
import { matchInstallZonesToSites } from "./lib/installSites";
import { removeArchivedSitesOnce, startCamsSiteSync, useCamsSitesForLinkedClients } from "./lib/camsSites";
import { catchUpInstalledStockOnce } from "./lib/installStock";
import { unlinkedClientsToLeadsOnce } from "./lib/leads";
import { capitaliseSiteNamesOnce } from "./lib/siteName";
import camsServiceRequestsRouter from "./routes/camsServiceRequests";
import exportsRouter from "./routes/exports";
import dashboardRouter from "./routes/dashboard";
import forecastRouter from "./routes/forecast";
import portalRouter from "./routes/portal";
import portalAdminRouter from "./routes/portalAdmin";
import { startOverdueChecks } from "./lib/alerts";
import { startLateOrderChecks } from "./lib/procurement";
import { startClientReminderChecks } from "./lib/clientReminders";
import { startInsuranceReminders } from "./lib/contractorInsurance";
import { startSlaChecks } from "./lib/sla";
import { startSlaItems } from "./lib/slaItems";
import { startCamsCloseRetries } from "./lib/camsRequests";
import constraintsRouter from "./routes/constraints";
import handoverRouter from "./routes/handover";
import { startHandoverPacks } from "./lib/handoverPack";
import { startConstraintReminders } from "./lib/constraints";
import { startSupplierSyncs } from "./lib/supplierSync";
import { importHidReaders } from "./lib/hidImport";
import { useOriginalPhotos } from "./lib/photoCleanup";
import { requireWorkbook } from "./lib/features";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({
  origin: ['https://end-to-end-sales-tool-production.up.railway.app', 'http://localhost:5173', ...(process.env.PORTAL_URL ? [process.env.PORTAL_URL.replace(/\/+$/, '')] : [])],
  credentials: true
}));
app.use(express.json({ limit: "10mb" }));

app.use("/api", authMiddleware);

app.use("/api/projects", projectsRouter);
app.use("/api/quotes", quotesRouter);
app.use("/api/devices", devicesRouter);
// EEST-058: suppliers that fill the Device Library (admins only).
app.use("/api/device-suppliers", deviceSuppliersRouter);
app.use("/api/install", installRouter);
app.use("/api/projects", projectAssetsRouter);
app.use("/api/auth", authRouter);
app.use("/api/change-orders", changeOrdersRouter);
app.use("/api/audit", auditRouter);
app.use("/api/tasks", tasksRouter);
app.use("/api/my-tasks", myTasksRouter);
app.use("/api", constraintsRouter);
app.use("/api", handoverRouter);
app.use("/api/documents", documentsRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/workbook", requireWorkbook, workbookRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/procurement", procurementRouter);
app.use("/api/commissioning", commissioningRouter);
app.use("/api/subcontractors", subcontractorsRouter);
app.use("/api/users/me/tutorials", tutorialsRouter);
app.use("/api/public", publicRouter);
app.use("/api/files", filesRouter);
app.use("/api/calendar", calendarRouter);
app.use("/api/clients", clientsRouter);
app.use("/api/search", searchRouter);
app.use("/api/cams", camsRouter);
app.use("/api/cams-users", camsUsersRouter);
app.use("/api/integrations/cams/service-requests", camsServiceRequestsRouter);
app.use("/api/integrations/cams", camsDirectoryRouter);
app.use("/api/integrations/cams", camsPortalRouter);
app.use("/api/integrations/cams", integrationsRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/forecast", forecastRouter);
app.use("/api/exports", exportsRouter);
app.use("/api/portal", portalRouter);
app.use("/api/external-access", portalAdminRouter);

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

if (sentryEnabled) Sentry.setupExpressErrorHandler(app);

initDB()
  // INT-12: once, existing install zones are matched to the clients' sites (before serving).
  .then(() => matchInstallZonesToSites().catch((err) => console.error("[int12] Matching install zones to sites failed; it runs again at the next start:", err)))
  // INT-21: once, existing site names start with a capital letter.
  .then(() => capitaliseSiteNamesOnce().catch((err) => console.error("[int21] Capitalising site names failed; it runs again at the next start:", err)))
  // Once, clients not linked to CAMS are removed; their deals stay as leads.
  // FEAT-022: once, archived sites are removed (what points at them moves first).
  .then(() => removeArchivedSitesOnce().catch((err) => console.error("[feat022] Removing archived sites failed; it runs again at the next start:", err)))
  .then(() => catchUpInstalledStockOnce())
  .then(() => unlinkedClientsToLeadsOnce().catch((err) => console.error("[leads] Turning unlinked clients into leads failed; it runs again at the next start:", err)))
  .then(() => {
    // INT-24: once, linked clients' sites are made to match CAMS's (CAMS is asked, so not awaited).
    void useCamsSitesForLinkedClients().catch((err) => console.error("[int24] Using CAMS's sites failed; it runs again at the next start:", err));
    void logAdminAssignedDevices().catch(() => {});
    startOverdueChecks();
    startLateOrderChecks();
    startClientReminderChecks();
    startInsuranceReminders();
    startSlaChecks();
    startSlaItems();
    startCamsOutbox();
    // INT-27: linked clients' sites follow CAMS every 15 minutes.
    startCamsSiteSync();
    startCamsCloseRetries();
    // INT-13: a reminder to the client 3 days before a constraint is needed.
    startConstraintReminders();
    startHandoverPacks();
    // EEST-058: each supplier set to Monthly sync is read once a month.
    startSupplierSyncs();
    // EEST-058: once, HID's readers join "New from suppliers" from the web (HID's site blocks the sync).
    importHidReaders().catch((err) => console.error("[eest-058] HID import failed:", err));
    // EEST-069: once, every device photo goes back to its original (no background removal).
    useOriginalPhotos().catch((err) => console.error("[eest-069] photos not set back to originals:", err));
    // INT-9: once, CAMS's client names are set back to the clients' codes.
    setTimeout(() => { runInt9CodeFix().catch((err) => console.error("[int9] Client code fix failed:", err)); }, 15_000);
    // INT-16: once, every linked client's code and full name go to CAMS again.
    setTimeout(() => { runInt16NameResync().catch((err) => console.error("[int16] Name resync failed:", err)); }, 20_000);
    app.listen(PORT, () => {
      console.log("Server running on port " + PORT);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
  });