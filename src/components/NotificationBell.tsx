import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { Bell } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../api";
import { G } from "../lib/constants";
import { projectIdFromLink } from "../lib/utils";
import { goTo } from "../lib/router";
import type { NotificationItem, Page } from "../types";
import { SELECTION_CHANGED } from "./GlobalSearch";

export function NotificationBell({ navigate }: { navigate: (p: Page) => void }) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const unreadCount = notifications.filter(n => !n.isRead).length;
  // Task emails (EEST-019): one email each, or one daily digest. Per person.
  const [digest, setDigest] = useState<boolean | null>(null);
  useEffect(() => { if (open && digest === null) API.myTasks.settings().then((s) => setDigest(s.digest)).catch(() => {}); }, [open, digest]);
  const changeDigest = (on: boolean) => { setDigest(on); API.myTasks.setDigest(on).catch(() => setDigest(!on)); };

  useEffect(() => {
    API.notifications.list().then(setNotifications).catch(() => {});
    const interval = setInterval(() => { API.notifications.list().then(setNotifications).catch(() => {}); }, 30000);
    return () => clearInterval(interval);
  }, []);

  const handleMarkAllRead = async () => { await API.notifications.markAllRead(); setNotifications(prev => prev.map(n => ({ ...n, isRead: true }))); };

  const handleNotificationClick = (n: NotificationItem) => {
    API.notifications.markRead(n.id).catch(() => {});
    setNotifications(prev => prev.map(x => x.id === n.id ? { ...x, isRead: true } : x));
    // A notification opens its exact item (EEST-008): its link is an EEST address, opened in place.
    if (n.actionUrl && n.actionUrl.startsWith("/") && !n.actionUrl.startsWith("//")) { setOpen(false); goTo(n.actionUrl); return; }
    const projectId = projectIdFromLink(n.actionUrl) || n.projectId;
    if (projectId) {
      localStorage.setItem("active_project_id", projectId);
      setOpen(false);
      navigate("project-detail");
      window.dispatchEvent(new Event(SELECTION_CHANGED));
    }
  };

  const filtered = filter === "unread" ? notifications.filter(n => !n.isRead) : notifications;

  const grouped = useMemo(() => {
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400000).toDateString();
    const groups: { label: string; items: NotificationItem[] }[] = [
      { label: "Today", items: [] },
      { label: "Yesterday", items: [] },
      { label: "Earlier", items: [] },
    ];
    for (const n of filtered) {
      const d = new Date(n.timestamp).toDateString();
      if (d === today) groups[0].items.push(n);
      else if (d === yesterday) groups[1].items.push(n);
      else groups[2].items.push(n);
    }
    return groups.filter(g => g.items.length > 0);
  }, [filtered]);

  return (
    <div className="relative">
      <button data-tour="tour-notifications" onClick={() => setOpen(!open)} className="relative w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] transition-colors cursor-pointer" style={G.btn}>
        <Bell className="w-3.5 h-3.5 text-muted" />
        {unreadCount > 0 && <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-solid-red text-on-solid text-[10px] font-extrabold flex items-center justify-center">{unreadCount > 9 ? "9+" : unreadCount}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-50" onClick={() => setOpen(false)} />
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: -8 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} className="absolute right-0 top-full mt-2 z-[60] w-80 rounded-2xl overflow-hidden" style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.12)", boxShadow: "0 8px 32px rgba(0,0,0,calc(0.8*var(--shadow-k)))", backdropFilter: "blur(20px)" }}>
            <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
              <p className="text-ink text-[14px] font-extrabold">Notifications</p>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && <button onClick={handleMarkAllRead} className="text-meta text-blue-400 font-bold hover:text-blue-300 cursor-pointer">Mark all read</button>}
                <button onClick={() => setFilter(filter === "all" ? "unread" : "all")} className="text-meta text-muted font-bold cursor-pointer">{filter === "all" ? "Unread" : "All"}</button>
              </div>
            </div>
            <div className="max-h-[360px] overflow-y-auto" style={{ scrollbarWidth: "none" }}>
              {filtered.length === 0 ? (
                <div className="px-4 py-10 text-center"><Bell className="w-8 h-8 text-muted mx-auto mb-2" /><p className="text-muted text-body">No notifications</p></div>
              ) : (
                grouped.map(group => (
                  <div key={group.label}>
                    <div className="px-4 py-2 text-muted text-label font-extrabold uppercase tracking-widest" style={{ background: "rgba(var(--ink),0.02)" }}>{group.label}</div>
                    {group.items.map(n => (
                      <div key={n.id} className={clsx("px-4 py-3 hover:bg-ink/[0.03] transition-colors cursor-pointer", !n.isRead && "bg-ink/[0.02]")} style={{ borderBottom: "1px solid rgba(var(--ink),0.03)" }} onClick={() => handleNotificationClick(n)}>
                        <div className="flex items-start gap-2">
                          <div className={clsx("w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0", !n.isRead ? "bg-blue-400" : "bg-transparent")} />
                          <div className="flex-1 min-w-0">
                            <p className="text-ink text-body font-bold">{n.event}</p>
                            {n.details && <p className="text-muted text-meta mt-0.5">{n.details}</p>}
                            <p className="text-muted text-meta mt-1">{new Date(n.timestamp).toLocaleString()}</p>
                            {n.notificationType === "change-order-approved" && n.actionUrl?.startsWith("/") && <button onClick={(e) => { e.stopPropagation(); API.notifications.markRead(n.id).catch(() => {}); setNotifications(prev => prev.map(x => x.id === n.id ? { ...x, isRead: true } : x)); setOpen(false); goTo(`${n.actionUrl}${n.actionUrl!.includes("?") ? "&" : "?"}action=order`); }} className="mt-1.5 h-6 px-2 rounded-lg text-ink text-meta font-bold cursor-pointer" style={G.btn}>Create order</button>}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
            {digest !== null && (
              <div className="px-4 py-2.5 flex items-center justify-between gap-2" style={{ borderTop: "1px solid rgba(var(--ink),0.07)" }}>
                <span className="text-meta text-muted">Task emails</span>
                <select value={digest ? "digest" : "each"} onChange={(e) => changeDigest(e.target.value === "digest")} className="h-6 rounded-lg px-1.5 text-meta cursor-pointer" style={{ ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" }}>
                  <option value="each">One email each</option>
                  <option value="digest">Daily digest (7am)</option>
                </select>
              </div>
            )}
          </motion.div>
        </>
      )}
    </div>
  );
}
