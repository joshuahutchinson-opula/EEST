import { Lock } from "lucide-react";
import { G } from "../lib/constants";
import type { Page } from "../types";

// Shown for an address the person can't open (EEST-004), or an item that no longer exists (EEST-008),
// instead of a blank screen.
export function NoAccess({ navigate, title = "You don't have access to this page", message, back }: {
  navigate: (p: Page) => void;
  title?: string;
  message?: string;
  back?: { label: string; page: Page };
}) {
  const target = back ?? { label: "Go to the Dashboard", page: "ops-dashboard" as Page };
  return (
    <div className="px-3 md:px-5 py-16 flex justify-center">
      <div className="max-w-[440px] w-full rounded-2xl p-8 text-center" style={G.card}>
        <div className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center" style={{ background: "rgba(245,158,11,0.15)" }}><Lock className="w-6 h-6 text-amber-400" /></div>
        <h1 className="text-ink text-[18px] font-extrabold mb-2">{title}</h1>
        {message && <p className="text-fg-3 text-[14px] mb-5">{message}</p>}
        <button onClick={() => navigate(target.page)} className="h-10 px-4 rounded-xl text-on-solid text-[14px] font-bold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}>{target.label}</button>
      </div>
    </div>
  );
}

// A link to an item (task, change order, order, device) that was deleted or that the person can no
// longer see (EEST-008): says so, with a way on to the project or list it belonged to.
export function ItemGone({ what, actionLabel, onAction }: { what: string; actionLabel: string; onAction: () => void }) {
  return (
    <div className="fixed inset-0 z-[450] flex items-center justify-center p-4" onClick={onAction}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(6px)" }} />
      <div onClick={(e) => e.stopPropagation()} className="relative z-10 max-w-[420px] w-full rounded-2xl p-6 text-center" style={G.liquidGlass}>
        <div className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center" style={{ background: "rgba(245,158,11,0.15)" }}><Lock className="w-6 h-6 text-amber-400" /></div>
        <h2 className="text-ink text-[17px] font-extrabold mb-2">This {what} is no longer available</h2>
        <p className="text-fg-3 text-[14px] mb-5">It may have been deleted, or you no longer have access to it.</p>
        <button onClick={onAction} className="h-10 px-4 rounded-xl text-on-solid text-[14px] font-bold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}>{actionLabel}</button>
      </div>
    </div>
  );
}
