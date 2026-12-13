import { useState } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { G } from "../lib/constants";
import type { AsBuilt, CamsDetails } from "../types";

const FIELDS: { key: keyof AsBuilt; label: string; placeholder: string; type?: string }[] = [
  { key: "serialNumber", label: "Serial number", placeholder: "e.g. ACCC8E123456" },
  { key: "macAddress", label: "MAC address", placeholder: "AA:BB:CC:DD:EE:FF" },
  { key: "ipAddress", label: "IP address", placeholder: "192.168.1.20" },
  { key: "firmware", label: "Firmware", placeholder: "e.g. 11.8.64" },
  { key: "warrantyExpiry", label: "Warranty expiry", placeholder: "", type: "date" },
];

// CAMS's own dropdown values for doors (INT-2), so what's chosen here goes across unchanged.
const DOOR_CHOICES: { key: keyof CamsDetails; label: string; options?: string[] }[] = [
  { key: "reader", label: "Reader" },
  { key: "lockType", label: "Lock type", options: ["Maglock", "Wireless", "Door Stripe"] },
  { key: "doorSwing", label: "Door swing", options: ["Swing In", "Swing Out"] },
  { key: "accessType", label: "Access type", options: ["Read In", "Read In/Read Out", "Read In/RTE Out", "APB Free Flow"] },
  { key: "antiPassback", label: "Anti-passback" },
  { key: "controllerType", label: "Controller type", options: ["1DBC", "2DBC", "4DBC", "8DBC", "8DC", "Area Controller", "Door Controller", "ISC", "RIM", "Gateway"] },
];
const CAMERA_FIELDS: { key: keyof CamsDetails; label: string; type?: string }[] = [
  { key: "cameraUsername", label: "Camera login username" },
  { key: "cameraPassword", label: "Camera login password", type: "password" },
];

// As-built details for an installed device (serial, MAC, IP, firmware, warranty expiry). For doors
// and cameras (camsKind) also what CAMS needs: door details, or the camera login.
export function AsBuiltModal({ deviceName, value, onSave, onClose, camsKind, camsDetails }: { deviceName: string; value?: AsBuilt; onSave: (v: AsBuilt, details?: Partial<CamsDetails>) => void; onClose: () => void; camsKind?: "door" | "camera" | "other"; camsDetails?: CamsDetails }) {
  const [draft, setDraft] = useState<AsBuilt>({ serialNumber: value?.serialNumber ?? "", macAddress: value?.macAddress ?? "", ipAddress: value?.ipAddress ?? "", firmware: value?.firmware ?? "", warrantyExpiry: value?.warrantyExpiry ?? "" });
  const detailKeys = camsKind === "door" ? DOOR_CHOICES.map((f) => f.key) : camsKind === "camera" ? CAMERA_FIELDS.map((f) => f.key) : [];
  const [details, setDetails] = useState<Partial<CamsDetails>>(() => Object.fromEntries(detailKeys.map((k) => [k, camsDetails?.[k] ?? ""])));
  const input = "mt-1 w-full h-9 rounded-lg px-3 text-body text-white";
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[420px] rounded-2xl p-6 space-y-3" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-white text-[16px] font-extrabold">As-built details</h3><p className="text-[#8b949e] text-meta">{deviceName}</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        {FIELDS.map((f) => (
          <label key={f.key} className="block text-[#8b949e] text-meta font-bold">{f.label}
            <input type={f.type || "text"} value={draft[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} className={input} style={{ ...G.input, colorScheme: "dark" }} />
          </label>
        ))}
        {camsKind === "door" && <p className="text-white text-body font-bold pt-1">Door details for CAMS</p>}
        {camsKind === "door" && <div className="grid grid-cols-2 gap-x-3 gap-y-2">{DOOR_CHOICES.map((f) => (
          <label key={f.key} className="block text-[#8b949e] text-meta font-bold">{f.label}
            {f.options
              ? <select value={details[f.key] ?? ""} onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })} className={`${input} cursor-pointer`} style={{ ...G.input, background: "#0d1117", colorScheme: "dark" }}><option value="">Not set</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
              : <input value={details[f.key] ?? ""} onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })} className={input} style={G.input} />}
          </label>
        ))}</div>}
        {camsKind === "camera" && <p className="text-white text-body font-bold pt-1">Camera login for CAMS <span className="text-[#8b949e] text-meta font-normal">(only CAMS admins see it there)</span></p>}
        {camsKind === "camera" && CAMERA_FIELDS.map((f) => (
          <label key={f.key} className="block text-[#8b949e] text-meta font-bold">{f.label}
            <input type={f.type || "text"} autoComplete="off" value={details[f.key] ?? ""} onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })} className={input} style={G.input} />
          </label>
        ))}
        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button onClick={() => onSave(draft, detailKeys.length ? details : undefined)} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}>Save</button>
        </div>
      </motion.div>
    </div>
  );
}
