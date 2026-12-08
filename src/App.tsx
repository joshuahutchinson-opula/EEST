import { useCallback, useEffect, useMemo, useState } from "react";
import { toast, Toaster } from "sonner";
import { AnimatePresence, motion } from "motion/react";
import { BarChart3, FileText, Layers, Loader2, Sparkles, Zap } from "lucide-react";
import { API, getSessionEmail, setUnauthorizedHandler, ApiError, UnauthorizedError } from "./api";
import { AppTopbar } from "./components/AppTopbar";
import { SpotlightTour } from "./components/SpotlightTour";
import { G } from "./lib/constants";
import { appIntroSteps, CurrencyContext, QuoteContext, RoleContext, SessionUserContext, TutorialContext, WorkbookEnabledContext, isTechRole, useTutorialState } from "./lib/contexts";
import { makeFmt, PENDING_PROJECT_KEY, projectIdFromLink, storedFxRate } from "./lib/utils";
import { LoginPage } from "./pages/auth/LoginPage";
import { ClientsPage } from "./pages/clients/ClientsPage";
import { OpsDashboard } from "./pages/dashboard/OpsDashboard";
import { TechDashboard } from "./pages/dashboard/TechDashboard";
import { DeviceLibrary } from "./pages/device-library/DeviceLibrary";
import { InstallTracker } from "./pages/install/InstallTracker";
import { InventoryPage } from "./pages/inventory/InventoryPage";
import { Dashboard } from "./pages/pipeline/Dashboard";
import { ProjectDetail } from "./pages/project-detail/ProjectDetail";
import { PortalApp, PortalMoved } from "./portal/PortalApp";
import { Workbook } from "./pages/workbook/Workbook";
import type { CatalogDevice, CurrencyCtx, Page, Quote, QuoteCtx, QuoteLineItem, Role, SessionUserInfo } from "./types";

const PORTAL_HOST = (() => { try { return import.meta.env.VITE_PORTAL_URL ? new URL(import.meta.env.VITE_PORTAL_URL).host : null; } catch { return null; } })();

export default function App() {
  // The client and contractor portal (F25): its own address (VITE_PORTAL_URL) shows nothing else,
  // and /portal on the staff address opens it too. The retired share links say access has moved.
  const path = window.location.pathname;
  if (/^\/portal\/(project|subcontractor)\//.test(path)) return <PortalMoved />;
  if ((PORTAL_HOST && window.location.host === PORTAL_HOST) || path === "/portal" || path.startsWith("/portal/")) return <PortalApp />;

  // A project link (/project/<id>) opens that project's Project Detail once signed in. The id is kept
  // across the sign-in redirect (which always returns to "/"), and the address bar goes back to "/".
  const linkedProjectId = projectIdFromLink(window.location.pathname);
  if (linkedProjectId) {
    localStorage.setItem(PENDING_PROJECT_KEY, linkedProjectId);
    window.history.replaceState({}, "", "/" + window.location.search + window.location.hash);
  }

  // Completes the Microsoft OAuth redirect: the server hands the session token back
  // in the URL fragment (never sent to a server on the next request) rather than a
  // query param, so pick it up here before AuthenticatedApp's initial state reads localStorage.
  if (window.location.hash.startsWith("#auth_token=")) {
    const token = decodeURIComponent(window.location.hash.slice("#auth_token=".length));
    localStorage.setItem("auth_token", token);
    localStorage.setItem("app_logged_in", "true");
    // A fresh login always lands on the Dashboard, regardless of whatever page was open
    // last session — in-session navigation is unaffected since that's persisted separately,
    // after this point, by AuthenticatedApp's own page-change effect.
    localStorage.setItem("app_page", "ops-dashboard");
    window.history.replaceState({}, "", window.location.pathname + window.location.search);
  }

  return <AuthenticatedApp />;
}

export function AuthenticatedApp() {
  const [page, setPage] = useState<Page>(() => {
    // Retired pages: the Calendar now lives on the Dashboard, and projects are found on the Pipeline.
    const stored = localStorage.getItem("app_page");
    const saved = stored === "calendar" ? "ops-dashboard" : stored === "projects" ? "pipeline" : stored;
    const loggedIn = localStorage.getItem("auth_token") || localStorage.getItem("app_logged_in");
    const linkedProject = localStorage.getItem(PENDING_PROJECT_KEY);
    if (loggedIn && linkedProject) {
      localStorage.removeItem(PENDING_PROJECT_KEY);
      localStorage.setItem("active_project_id", linkedProject);
      return "project-detail";
    }
    return loggedIn ? ((saved as Page) || "ops-dashboard") : "login";
  });
  // A token in localStorage only means a previous session logged in — it may since have expired
  // or been revoked server-side. Render nothing but a boot spinner until API.auth.me() confirms
  // it's still valid, so authenticated-only children (NotificationBell's polling, etc.) never
  // mount against a dead token.
  const [authChecking, setAuthChecking] = useState(() => !!(localStorage.getItem("auth_token") || localStorage.getItem("app_logged_in")));
  // The USD | JMD switch (F32), remembered per browser. The rate is the live one from API.fx.
  const [currency, setCurrencyState] = useState<"USD" | "JMD">(() => (localStorage.getItem("display_currency") === "JMD" ? "JMD" : "USD"));
  const setCurrency = useCallback((c: "USD" | "JMD") => { localStorage.setItem("display_currency", c); setCurrencyState(c); }, []);
  const [fx, setFx] = useState<{ rate: number; updated: string | null }>(() => ({ rate: storedFxRate(), updated: localStorage.getItem("fx_rate_updated") }));
  const [currentQuote, setCurrentQuote] = useState<Quote | null>(null);
  const onboardingKey = useMemo(() => `onboarding_complete:${getSessionEmail() || "local"}`, []);
  const [showOnboarding, setShowOnboarding] = useState(() => !localStorage.getItem(onboardingKey));
  const [role, setRole] = useState<Role>("admin");
  const [workbookEnabled, setWorkbookEnabled] = useState(false);
  const [sessionUser, setSessionUser] = useState<SessionUserInfo>({ name: "", email: "" });
  const tutorialState = useTutorialState();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      localStorage.removeItem("app_page");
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
        setRole(u.role); setWorkbookEnabled(u.workbookEnabled === true); setSessionUser({ name: u.name, email: u.email, displayName: u.displayName }); setAuthChecking(false);
        try { localStorage.setItem("session_identity", JSON.stringify({ role: u.role, name: u.name, email: u.email, displayName: u.displayName, workbookEnabled: u.workbookEnabled === true })); } catch { /* storage unavailable */ }
      })
      .catch((err) => {
        if (cancelled) return;
        // Offline (e.g. a tech in the field): keep the session with the last known identity so
        // offline-capable screens still work. Only an actual 401 ends the session.
        if (!(err instanceof UnauthorizedError) && !(err instanceof ApiError && err.status === 401)) {
          try {
            const id = JSON.parse(localStorage.getItem("session_identity") || "null");
            if (id) { setRole(id.role); setWorkbookEnabled(id.workbookEnabled === true); setSessionUser({ name: id.name, email: id.email, displayName: id.displayName }); setAuthChecking(false); return; }
          } catch { /* fall through to sign-out */ }
        }
        localStorage.removeItem("auth_token");
        localStorage.removeItem("app_logged_in");
        localStorage.removeItem("app_page");
        setPage("login");
        setAuthChecking(false);
      });
    return () => { cancelled = true; };
  }, [authChecking]);

  useEffect(() => { if (page !== "login") localStorage.setItem("app_page", page); }, [page]);
  useEffect(() => {
    const refresh = () => API.fx.getRate().then(() => setFx({ rate: storedFxRate(), updated: localStorage.getItem("fx_rate_updated") })).catch(() => {});
    refresh();
    const interval = setInterval(refresh, 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => { if (page !== "login" && !authChecking) API.auth.me().then((u) => { setRole(u.role); setWorkbookEnabled(u.workbookEnabled === true); setSessionUser({ name: u.name, email: u.email, displayName: u.displayName }); }).catch(() => {}); }, [page, authChecking]);
  // A saved last page of "workbook" opens the Dashboard while the Workbook is off (or for Tech).
  const canWorkbook = workbookEnabled && !isTechRole(role);
  useEffect(() => { if (!authChecking && !canWorkbook && page === "workbook") setPage("ops-dashboard"); }, [canWorkbook, page, authChecking]);

  const currencyCtx: CurrencyCtx = useMemo(() => ({ currency, setCurrency, fmt: makeFmt(currency, fx.rate), fmtCents: makeFmt(currency, fx.rate, 2), rate: fx.rate, rateUpdated: fx.updated }), [currency, setCurrency, fx]);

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
        jmdConversion: sellPrice * storedFxRate(),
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

  const breadcrumb = page === "project-detail" ? { label: "Pipeline", parent: "pipeline" as Page } : undefined;

  return (
    <RoleContext.Provider value={role}>
    <WorkbookEnabledContext.Provider value={workbookEnabled}>
    <SessionUserContext.Provider value={sessionUser}>
    <CurrencyContext.Provider value={currencyCtx}>
      <QuoteContext.Provider value={quoteCtx}>
      <TutorialContext.Provider value={tutorialState}>
        <div className="min-h-screen bg-background">
          <Toaster position="bottom-right" theme="dark" toastOptions={{ style: { background: "rgba(7,12,26,0.95)", border: "1px solid rgba(255,255,255,0.12)", color: "#e6edf3", backdropFilter: "blur(20px)" } }} />
          <AppTopbar page={page} navigate={setPage} breadcrumb={breadcrumb} />
          <div className="pt-14">
            <AnimatePresence mode="wait">
              <motion.div key={page} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2, ease: "easeOut" }}>
                {page === "ops-dashboard" && (isTechRole(role) ? <TechDashboard navigate={setPage} /> : <OpsDashboard navigate={setPage} />)}
                {page === "pipeline" && <Dashboard navigate={setPage} />}
                {page === "project-detail" && <ProjectDetail navigate={setPage} />}
                {page === "workbook" && canWorkbook && <Workbook navigate={setPage} />}
                {page === "clients" && <ClientsPage navigate={setPage} />}
                {page === "install-tracker" && <InstallTracker navigate={setPage} />}
                {page === "inventory" && <InventoryPage navigate={setPage} />}
                {page === "device-library" && <DeviceLibrary navigate={setPage} />}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        {showOnboarding && (
          <div className="fixed inset-0 z-[500] flex items-center justify-center p-4" onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); }}>
            <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(12px)" }} />
            <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.93 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[500px] rounded-3xl p-8 text-center" style={G.liquidGlass}>
              <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-5" style={{ background: "rgba(59,130,246,0.15)", border: "1px solid rgba(59,130,246,0.25)" }}><Zap className="w-8 h-8 text-blue-400" /></div>
              <h2 className="text-white text-[1.4rem] font-extrabold mb-2">Welcome to E-Tech Operations Center</h2>
              <p className="text-[#8b949e] text-[14px] mb-6">Your full-lifecycle security project platform. Take a 30-second guided tour to see where everything lives.</p>
              <div className="space-y-3 mb-6 text-left">
                {[
                  { icon: BarChart3, label: "Pipeline", desc: "Track sales deals and projects through every stage, and open any project for its assets, tasks and files", color: "#3b82f6" },
                  { icon: Layers, label: "Installation", desc: "Follow every active install device by device, with assignees, as-built details and photos", color: "#8b5cf6" },
                  ...(canWorkbook ? [{ icon: FileText, label: "Workbook", desc: "Price each quote version — Asset List, Cost & Margin, BOM and Synthesis", color: "#10b981" }] : []),
                ].map(item => (
                  <div key={item.label} className="flex items-start gap-3 p-3 rounded-xl" style={{ background: "rgba(255,255,255,0.03)" }}>
                    <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: `${item.color}20` }}><item.icon className="w-4 h-4" style={{ color: item.color }} /></div>
                    <div><p className="text-white text-[14px] font-bold">{item.label}</p><p className="text-[#8b949e] text-[12px]">{item.desc}</p></div>
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); }} className="h-11 px-4 rounded-xl text-[#8b949e] hover:text-white text-[14px] font-bold cursor-pointer" style={G.btn}>Skip</button>
                <button onClick={() => { setShowOnboarding(false); localStorage.setItem(onboardingKey, "true"); tutorialState.replay({ key: "app-intro", steps: appIntroSteps(canWorkbook) }); }} className="flex-1 h-11 rounded-xl text-white text-[15px] font-extrabold cursor-pointer flex items-center justify-center gap-2" style={{ background: "#3b82f6", boxShadow: "0 4px 20px rgba(59,130,246,0.4)" }}><Sparkles className="w-4 h-4" /> Start Tour</button>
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
