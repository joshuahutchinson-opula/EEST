import { useCallback, useEffect, useMemo, useState } from "react";
import { toast, Toaster } from "sonner";
import { AnimatePresence, motion } from "motion/react";
import { BarChart3, FileText, Layers, Loader2, Sparkles, Zap } from "lucide-react";
import { API, getSessionEmail, setUnauthorizedHandler, ApiError, UnauthorizedError } from "./api";
import { AppTopbar } from "./components/AppTopbar";
import { ViewAsBanner } from "./components/UserMenu";
import { SpotlightTour } from "./components/SpotlightTour";
import { G } from "./lib/constants";
import { appIntroSteps, CurrencyContext, QuoteContext, RoleContext, SessionUserContext, TutorialContext, WorkbookEnabledContext, isTechRole, useTutorialState } from "./lib/contexts";
import { makeFmt } from "./lib/utils";
import { PENDING_PATH_KEY, pathFor, readLocation, setUrl } from "./lib/router";
import { NoAccess } from "./components/NoAccess";
import { LoginPage } from "./pages/auth/LoginPage";
import { ClientsPage } from "./pages/clients/ClientsPage";
import { OpsDashboard } from "./pages/dashboard/OpsDashboard";
import { DeviceLibrary } from "./pages/device-library/DeviceLibrary";
import { InstallTracker } from "./pages/install/InstallTracker";
import { InventoryPage } from "./pages/inventory/InventoryPage";
import { MyTasksPage } from "./pages/my-tasks/MyTasksPage";
import { ProcurementPage } from "./pages/procurement/ProcurementPage";
import { Dashboard } from "./pages/pipeline/Dashboard";
import { ProjectDetail } from "./pages/project-detail/ProjectDetail";
import { PortalApp, PortalMoved } from "./portal/PortalApp";
import { Workbook } from "./pages/workbook/Workbook";
import { applyPersonTheme, clearTheme, useTheme } from "./lib/theme";
import type { CatalogDevice, CurrencyCtx, Page, Quote, QuoteCtx, QuoteLineItem, Role, SessionUserInfo } from "./types";
import { themed } from "./lib/contrast";

// EEST-030: the pages a technician can open.
const TECH_PAGES: Page[] = ["my-tasks", "pipeline", "project-detail", "install-tracker", "inventory", "device-library"];
// EEST-042: the Workbook is archived (no tab, no links; its address opens the Dashboard). Its code,
// routes and data are kept: set this to false to bring it back.
const WORKBOOK_ARCHIVED = true;

const PORTAL_HOST = (() => { try { return import.meta.env.VITE_PORTAL_URL ? new URL(import.meta.env.VITE_PORTAL_URL).host : null; } catch { return null; } })();

export default function App() {
  // The client and contractor portal (F25): its own address (VITE_PORTAL_URL) shows nothing else,
  // and /portal on the staff address opens it too. The retired share links say access has moved.
  const path = window.location.pathname;
  if (/^\/portal\/(project|subcontractor)\//.test(path)) return <PortalMoved />;
  if ((PORTAL_HOST && window.location.host === PORTAL_HOST) || path === "/portal" || path.startsWith("/portal/")) { clearTheme(); return <PortalApp />; }

  // Completes the Microsoft OAuth redirect: the server hands the session token back
  // in the URL fragment (never sent to a server on the next request) rather than a
  // query param, so pick it up here before AuthenticatedApp's initial state reads localStorage.
  if (window.location.hash.startsWith("#auth_token=")) {
    const token = decodeURIComponent(window.location.hash.slice("#auth_token=".length));
    localStorage.setItem("auth_token", token);
    localStorage.setItem("app_logged_in", "true");
    // Sign-in returns to "/": land on the address that was opened while signed out (EEST-004), or the Dashboard.
    const pending = localStorage.getItem(PENDING_PATH_KEY);
    localStorage.removeItem(PENDING_PATH_KEY);
    window.history.replaceState({}, "", pending && pending.startsWith("/") && !pending.startsWith("//") ? pending : "/");
  }

  return <AuthenticatedApp />;
}

export function AuthenticatedApp() {
  // The page comes from the address (EEST-004): refresh reopens it, Back/Forward move through it.
  const [page, setPage] = useState<Page>(() => {
    localStorage.removeItem("app_page"); // retired: the address now remembers the page
    const loggedIn = localStorage.getItem("auth_token") || localStorage.getItem("app_logged_in");
    if (!loggedIn) { rememberAddress(); return "login"; }
    const loc = readLocation();
    if (loc.redirect) window.history.replaceState({}, "", loc.redirect);
    if (!loc.page) { window.history.replaceState({}, "", "/"); return readLocation("/", "").page!; }
    return loc.page;
  });
  // Bumped on Back/Forward so the page remounts and re-reads its address.
  const [routeKey, setRouteKey] = useState(0);
  const navigate = useCallback((p: Page) => {
    if (p !== "login") setUrl(pathFor(p));
    setPage(p);
    window.scrollTo({ top: 0 });
  }, []);
  useEffect(() => {
    const onPop = () => {
      const loc = readLocation();
      if (loc.redirect) window.history.replaceState({}, "", loc.redirect);
      setPage((cur) => (cur === "login" ? cur : loc.page || "ops-dashboard"));
      setRouteKey((k) => k + 1);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // A token in localStorage only means a previous session logged in — it may since have expired
  // or been revoked server-side. Render nothing but a boot spinner until API.auth.me() confirms
  // it's still valid, so authenticated-only children (NotificationBell's polling, etc.) never
  // mount against a dead token.
  const [authChecking, setAuthChecking] = useState(() => !!(localStorage.getItem("auth_token") || localStorage.getItem("app_logged_in")));
  const [currentQuote, setCurrentQuote] = useState<Quote | null>(null);
  const onboardingKey = useMemo(() => `onboarding_complete:${getSessionEmail() || "local"}`, []);
  const [showOnboarding, setShowOnboarding] = useState(() => !localStorage.getItem(onboardingKey));
  const [role, setRole] = useState<Role>("admin");
  const [workbookEnabled, setWorkbookEnabled] = useState(false);
  const [sessionUser, setSessionUser] = useState<SessionUserInfo>({ name: "", email: "" });
  // EEST-052: once we know who this is, their own theme on this device.
  useEffect(() => { applyPersonTheme(sessionUser.email); }, [sessionUser.email]);
  const theme = useTheme();
  const tutorialState = useTutorialState();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      rememberAddress();
      setPage("login");
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!authChecking) return;
    let cancelled = false;
    API.auth.me()
      .then((u) => {
        if (cancelled) return;
        setRole(u.role); setWorkbookEnabled(u.workbookEnabled === true); setSessionUser({ name: u.name, email: u.email, displayName: u.displayName, canSwitchView: u.canSwitchView === true }); setAuthChecking(false);
        try { localStorage.setItem("session_identity", JSON.stringify({ role: u.role, name: u.name, email: u.email, displayName: u.displayName, workbookEnabled: u.workbookEnabled === true, canSwitchView: u.canSwitchView === true })); } catch { /* storage unavailable */ }
      })
      .catch((err) => {
        if (cancelled) return;
        // Offline (e.g. a tech in the field): keep the session with the last known identity so
        // offline-capable screens still work. Only an actual 401 ends the session.
        if (!(err instanceof UnauthorizedError) && !(err instanceof ApiError && err.status === 401)) {
          try {
            const id = JSON.parse(localStorage.getItem("session_identity") || "null");
            if (id) { setRole(id.role); setWorkbookEnabled(id.workbookEnabled === true); setSessionUser({ name: id.name, email: id.email, displayName: id.displayName, canSwitchView: id.canSwitchView === true }); setAuthChecking(false); return; }
          } catch { /* fall through to sign-out */ }
        }
        localStorage.removeItem("auth_token");
        localStorage.removeItem("app_logged_in");
        rememberAddress();
        setPage("login");
        setAuthChecking(false);
      });
    return () => { cancelled = true; };
  }, [authChecking]);

  useEffect(() => { if (page !== "login" && !authChecking) API.auth.me().then((u) => { setRole(u.role); setWorkbookEnabled(u.workbookEnabled === true); setSessionUser({ name: u.name, email: u.email, displayName: u.displayName, canSwitchView: u.canSwitchView === true }); }).catch(() => {}); }, [page, authChecking]);
  // EEST-042: the Workbook is archived. Its code, routes and data stay, but nothing links to it
  // (the context says it's off whatever WORKBOOK_ENABLED is) and its address opens the Dashboard.
  const workbookOn = workbookEnabled && !WORKBOOK_ARCHIVED;
  const canWorkbook = workbookOn && !isTechRole(role);
  const workbookArchived = WORKBOOK_ARCHIVED && page === "workbook" && !isTechRole(role);
  useEffect(() => {
    if (authChecking || !workbookArchived) return;
    window.history.replaceState({}, "", pathFor("ops-dashboard"));
    setPage("ops-dashboard");
  }, [authChecking, workbookArchived]);
  // EEST-030: technicians have My Tasks (their home), Projects, Installation, Inventory and the
  // Device Library. Any other page (Dashboard, Clients, Procurement, Workbook, a link to one) opens
  // My Tasks instead.
  const techBlocked = isTechRole(role) && page !== "login" && !TECH_PAGES.includes(page);
  useEffect(() => {
    if (authChecking || !techBlocked) return;
    window.history.replaceState({}, "", pathFor("my-tasks"));
    setPage("my-tasks");
  }, [authChecking, techBlocked]);

  const currencyCtx: CurrencyCtx = useMemo(() => ({ fmt: makeFmt(), fmtCents: makeFmt(2) }), []);

  const addToQuote = (device: CatalogDevice) => {
    const price = device.price;
    if (!price || !currentQuote) return;
    setCurrentQuote((prev) => {
      if (!prev) return prev;
      const firstCat = prev.categories[0];
      if (!firstCat) return prev;
      const sellPrice = price * 1.35;
      const newItem: QuoteLineItem = {
        id: crypto.randomUUID?.() || `li${Date.now()}`,
        itemNumber: String(firstCat.lineItems.length + 1).padStart(2, "0"),
        description: `${device.manufacturer} ${device.model}`,
        unitCost: price,
        quantity: 1,
        markupPercent: 0.35,
        sellPrice,
        costTotal: price,
        sellTotal: sellPrice,
        profit: sellPrice - price,
      };
      return { ...prev, categories: prev.categories.map((c, i) => i === 0 ? { ...c, lineItems: [...c.lineItems, newItem] } : c) };
    });
    toast.success(`${device.model} added to quote`);
  };

  const quoteCtx: QuoteCtx = { currentQuote, setCurrentQuote, addToQuote };

  if (authChecking) return (
    <CurrencyContext.Provider value={currencyCtx}>
      <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="w-6 h-6 text-blue-400 animate-spin" /></div>
    </CurrencyContext.Provider>
  );

  if (page === "login") return (<CurrencyContext.Provider value={currencyCtx}><LoginPage /></CurrencyContext.Provider>);

  const breadcrumb = page === "project-detail" ? { label: isTechRole(role) ? "Projects" : "Pipeline", parent: "pipeline" as Page } : undefined;
  const shown: Page = techBlocked ? "my-tasks" : workbookArchived ? "ops-dashboard" : page;

  return (
    <RoleContext.Provider value={role}>
    <WorkbookEnabledContext.Provider value={workbookOn}>
    <SessionUserContext.Provider value={sessionUser}>
    <CurrencyContext.Provider value={currencyCtx}>
      <QuoteContext.Provider value={quoteCtx}>
      <TutorialContext.Provider value={tutorialState}>
        <div className="min-h-screen bg-background">
          <Toaster position="bottom-right" theme={theme === "light" ? "light" : "dark"} toastOptions={{ style: { background: "rgba(var(--panel),0.95)", border: "1px solid rgba(var(--ink),0.12)", color: "var(--color-fg)", backdropFilter: "blur(20px)" } }} />
          <AppTopbar page={page} navigate={navigate} breadcrumb={breadcrumb} />
          <div className="pt-14">
            {sessionUser.canSwitchView && isTechRole(role) && <ViewAsBanner />}
            <AnimatePresence mode="wait">
              <motion.div key={`${shown}:${routeKey}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2, ease: "easeOut" }}>
                {shown === "ops-dashboard" && <OpsDashboard navigate={navigate} />}
                {shown === "pipeline" && <Dashboard navigate={navigate} />}
                {shown === "project-detail" && <ProjectDetail navigate={navigate} />}
                {shown === "workbook" && (canWorkbook ? <Workbook navigate={navigate} /> : <NoAccess navigate={navigate} title="You don't have access to the Workbook" message={isTechRole(role) ? "The Workbook is for admins." : "The Workbook is turned off."} />)}
                {shown === "clients" && <ClientsPage navigate={navigate} />}
                {shown === "install-tracker" && <InstallTracker navigate={navigate} />}
                {shown === "procurement" && <ProcurementPage navigate={navigate} />}
                {shown === "inventory" && <InventoryPage navigate={navigate} />}
                {shown === "device-library" && <DeviceLibrary navigate={navigate} />}
                {shown === "my-tasks" && (isTechRole(role) ? <MyTasksPage navigate={navigate} /> : <NoAccess navigate={navigate} title="My Tasks is for technicians" message="Admins see every task on each project's Work → Tasks tab." />)}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        {showOnboarding && (
          <div className="fixed inset-0 z-[500] flex items-center justify-center p-4" onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); }}>
            <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(12px)" }} />
            <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.93 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[500px] rounded-3xl p-8 text-center" style={G.liquidGlass}>
              <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-5" style={{ background: "rgba(59,130,246,0.15)", border: "1px solid rgba(59,130,246,0.25)" }}><Zap className="w-8 h-8 text-blue-400" /></div>
              <h2 className="text-ink text-[1.4rem] font-extrabold mb-2">Welcome to E-Tech Operations Center</h2>
              <p className="text-muted text-[14px] mb-6">Your full-lifecycle security project platform. Take a 30-second guided tour to see where everything lives.</p>
              <div className="space-y-3 mb-6 text-left">
                {[
                  ...(isTechRole(role) ? [{ icon: Sparkles, label: "My Tasks", desc: "Your home page: every task assigned to you across projects, including CAMS service requests", color: "var(--color-c-amber-500)" },
                    { icon: BarChart3, label: "Projects", desc: "Every project on one board; open any project for its devices, tasks and files", color: "var(--color-c-blue-500)" }]
                    : [{ icon: BarChart3, label: "Pipeline", desc: "Track sales deals and projects through every stage, and open any project for its assets, tasks and files", color: "var(--color-c-blue-500)" }]),
                  { icon: Layers, label: "Installation", desc: "Follow every active install device by device, with assignees, as-built details and photos", color: "var(--color-c-violet-500)" },
                  ...(canWorkbook ? [{ icon: FileText, label: "Workbook", desc: "Price each quote version — Asset List, Cost & Margin, BOM and Synthesis", color: "var(--color-c-emerald-500)" }] : []),
                ].map(item => (
                  <div key={item.label} className="flex items-start gap-3 p-3 rounded-xl" style={{ background: "rgba(var(--ink),0.03)" }}>
                    <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: `color-mix(in srgb, ${item.color} 12.5%, transparent)` }}><item.icon className="w-4 h-4" style={{ color: themed(item.color) }} /></div>
                    <div><p className="text-ink text-[14px] font-bold">{item.label}</p><p className="text-muted text-meta">{item.desc}</p></div>
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); }} className="h-11 px-4 rounded-xl text-muted hover:text-ink text-[14px] font-bold cursor-pointer" style={G.btn}>Skip</button>
                <button onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); tutorialState.replay({ key: "app-intro", steps: appIntroSteps(canWorkbook, isTechRole(role)) }); }} className="flex-1 h-11 rounded-xl text-on-solid text-[15px] font-extrabold cursor-pointer flex items-center justify-center gap-2" style={{ background: "var(--color-solid-blue)", boxShadow: "0 4px 20px rgba(59,130,246,0.4)" }}><Sparkles className="w-4 h-4" /> Start Tour</button>
              </div>
            </motion.div>
          </div>
        )}
        {tutorialState.current && <SpotlightTour steps={tutorialState.current.steps} onFinish={tutorialState.complete} />}
      </TutorialContext.Provider>
      </QuoteContext.Provider>
    </CurrencyContext.Provider>
    </SessionUserContext.Provider>
    </WorkbookEnabledContext.Provider>
    </RoleContext.Provider>
  );
}

// Keeps the address a signed-out visitor opened, to land on it after sign-in.
function rememberAddress() {
  const here = window.location.pathname + window.location.search;
  if (here !== "/" && !here.startsWith("/?auth_error")) localStorage.setItem(PENDING_PATH_KEY, here);
}
