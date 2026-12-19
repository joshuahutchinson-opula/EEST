import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { ChevronDown, Eye, FlaskConical, LogOut, Palette } from "lucide-react";
import { API, setShowDemoData, showDemoData } from "../api";
import { isTechRole, useRole, useSessionUser } from "../lib/contexts";
import { teamMemberFor } from "../lib/utils";
import { switchView } from "../lib/viewAs";
import { setTheme, THEMES, useTheme } from "../lib/theme";

const switchFailed = () => toast.error("Couldn't switch the view. Try again.");

// EEST-031: shown at the top of every page while a view switcher is in tech view.
export function ViewAsBanner() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="sticky top-14 z-40 flex items-center justify-center gap-1.5 h-8 px-3 text-meta font-bold text-amber-200" style={{ background: "rgba(245,158,11,0.14)", borderBottom: "1px solid rgba(245,158,11,0.3)" }}>
      <Eye className="w-3.5 h-3.5" aria-hidden="true" /> Viewing as Tech ·
      <button disabled={busy} onClick={() => { setBusy(true); switchView("admin").catch(() => { setBusy(false); switchFailed(); }); }} className="underline hover:text-ink cursor-pointer disabled:opacity-60">Switch to Admin</button>
    </div>
  );
}

export function UserMenu() {
  const [open, setOpen] = useState(false);
  const session = useSessionUser();
  const me = teamMemberFor(session);
  const role = useRole();
  const theme = useTheme();
  // EEST-013: admins can see who is Admin (from ADMIN_EMAILS), fetched when the menu opens.
  const [admins, setAdmins] = useState<string[] | null>(null);
  useEffect(() => { if (open && !isTechRole(role) && admins === null) API.auth.me().then((u) => setAdmins(u.admins ?? [])).catch(() => {}); }, [open, role, admins]);
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="flex items-center gap-2 h-8 pl-1.5 pr-2.5 rounded-xl hover:bg-ink/[0.06] transition-colors cursor-pointer min-h-[44px] md:min-h-0">
        <div className="w-6 h-6 rounded-full flex items-center justify-center text-on-solid text-[11px] font-extrabold flex-shrink-0" style={{ background: "linear-gradient(135deg, var(--color-solid-blue), var(--color-solid-violet))", boxShadow: "0 0 12px rgba(139,92,246,0.5)" }}>{me.initials}</div>
        <span className="text-ink text-[14px] font-bold hidden md:inline">{session.displayName || session.name || me.name}</span>
        <ChevronDown className="w-3 h-3 text-muted hidden md:block" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-50" onClick={() => setOpen(false)} />
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: -8 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} className="absolute right-0 top-full mt-2 z-[60] w-56 rounded-2xl overflow-hidden" style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.12)", boxShadow: "0 8px 32px rgba(0,0,0,calc(0.8*var(--shadow-k)))", backdropFilter: "blur(20px)" }}>
            <div className="px-4 py-3 flex items-center gap-3" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
              <div className="w-8 h-8 rounded-full flex items-center justify-center text-on-solid text-body font-extrabold flex-shrink-0" style={{ background: "linear-gradient(135deg, var(--color-solid-blue), var(--color-solid-violet))", boxShadow: "0 0 12px rgba(139,92,246,0.5)" }}>{me.initials}</div>
              <div><p className="text-ink text-[14px] font-bold">{session.displayName || session.name || me.name}</p><p className="text-muted text-meta">{isTechRole(role) ? "Technician" : "Administrator"}</p></div>
            </div>
            {!isTechRole(role) && admins && admins.length > 0 && (
              <p className="px-4 py-2 text-muted text-meta" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>Admins: {admins.map((e) => e.split("@")[0]).map((n) => n.charAt(0).toUpperCase() + n.slice(1)).join(", ")}</p>
            )}
            {session.canSwitchView && (
              <div className="px-4 py-2.5 flex items-center gap-2" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
                <span className="text-muted text-meta font-bold flex-1">View as</span>
                <div role="radiogroup" aria-label="View as" className="flex rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--ink),0.12)" }}>
                  {(["admin", "tech"] as const).map((v) => {
                    const on = (v === "tech") === isTechRole(role);
                    return <button key={v} role="radio" aria-checked={on} onClick={() => { if (on) return; setOpen(false); switchView(v).catch(switchFailed); }} className={`px-2.5 h-7 text-meta font-bold cursor-pointer transition-colors ${on ? "bg-solid-blue text-on-solid" : "text-muted hover:text-ink hover:bg-ink/[0.06]"}`}>{v === "admin" ? "Admin" : "Tech"}</button>;
                  })}
                </div>
              </div>
            )}
            {/* EEST-052: as in CAMS; kept for this person on this device. */}
            <div className="px-4 py-2.5" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
              <span className="text-muted text-meta font-bold flex items-center gap-1.5 mb-1.5"><Palette className="w-3.5 h-3.5" aria-hidden="true" /> Theme</span>
              <div role="radiogroup" aria-label="Theme" className="flex rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--ink),0.12)" }}>
                {THEMES.map((t) => {
                  const on = theme === t.id;
                  return <button key={t.id} role="radio" aria-checked={on} onClick={() => setTheme(t.id, session.email)} className={`flex-auto px-1.5 h-7 whitespace-nowrap text-meta font-bold cursor-pointer transition-colors ${on ? "bg-solid-blue text-on-solid" : "text-muted hover:text-ink hover:bg-ink/[0.06]"}`}>{t.label}</button>;
                })}
              </div>
            </div>
            <div className="py-1">
              {/* Per browser; the page reloads so every list is fetched again with or without demo rows. */}
              <button role="switch" aria-checked={showDemoData()} onClick={() => { setShowDemoData(!showDemoData()); window.location.reload(); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-muted hover:text-ink hover:bg-ink/[0.05] transition-colors text-left cursor-pointer min-h-[44px] text-[14px] font-bold">
                <FlaskConical className="w-3.5 h-3.5 text-muted" /> <span className="flex-1">Show demo data</span>
                <span className="w-8 h-[18px] rounded-full relative transition-colors" style={{ background: showDemoData() ? "var(--color-solid-blue)" : "rgba(var(--ink),0.15)" }}><span className="absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all" style={{ left: showDemoData() ? 16 : 2 }} /></span>
              </button>
              <button onClick={() => { setOpen(false); localStorage.removeItem("auth_token"); localStorage.removeItem("app_logged_in"); localStorage.removeItem("app_page"); window.location.href = "/"; }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-muted hover:text-ink hover:bg-ink/[0.05] transition-colors text-left cursor-pointer min-h-[44px] text-[14px] font-bold"><LogOut className="w-3.5 h-3.5 text-rose-400" /> Sign Out</button>
            </div>
          </motion.div>
        </>
      )}
    </div>
  );
}
