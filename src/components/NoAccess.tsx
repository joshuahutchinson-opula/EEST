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
        <h1 className="text-white text-[18px] font-extrabold mb-2">{title}</h1>
        {message && <p className="text-[#a3acb9] text-[14px] mb-5">{message}</p>}
        <button onClick={() => navigate(target.page)} className="h-10 px-4 rounded-xl text-white text-[14px] font-bold cursor-pointer" style={{ background: "#3b82f6" }}>{target.label}</button>
      </div>
    </div>
  );
}
