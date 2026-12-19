import { useState } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { G } from "../lib/constants";
import type { AsBuilt, CamsDetails, DoorAssignment, DoorInput, DoorPart, InstallDoor } from "../types";

const FIELDS: { key: keyof AsBuilt; label: string; placeholder: string; type?: string }[] = [
  { key: "serialNumber", label: "Serial number", placeholder: "e.g. ACCC8E123456" },
  { key: "macAddress", label: "MAC address", placeholder: "AA:BB:CC:DD:EE:FF" },
  { key: "ipAddress", label: "IP address", placeholder: "192.168.1.20" },
  { key: "firmware", label: "Firmware", placeholder: "e.g. 11.8.64" },
  { key: "warrantyExpiry", label: "Warranty expiry", placeholder: "", type: "date" },
];

// CAMS's own dropdown values for doors (INT-2), so what's chosen here goes across unchanged.
const LOCK_TYPES = ["Maglock", "Wireless", "Door Stripe"];
const CONTROLLER_TYPES = ["1DBC", "2DBC", "4DBC", "8DBC", "8DC", "Area Controller", "Door Controller", "ISC", "RIM", "Gateway"];
const SWINGS = ["Swing In", "Swing Out"];
const ACCESS_TYPES = ["Read In", "Read In/Read Out", "Read In/RTE Out", "APB Free Flow"];
const PARTS: { value: DoorPart; label: string }[] = [
  { value: "reader", label: "Reader" }, { value: "lock", label: "Lock" }, { value: "controller", label: "Controller" }, { value: "other", label: "Other door hardware (exit button, door contact…)" },
];
// Each part's own detail for CAMS.
const PART_DETAIL: Partial<Record<DoorPart, { key: keyof CamsDetails; label: string; options?: string[] }>> = {
  reader: { key: "reader", label: "Reader model" },
  lock: { key: "lockType", label: "Lock type", options: LOCK_TYPES },
  controller: { key: "controllerType", label: "Controller type", options: CONTROLLER_TYPES },
};
const CAMERA_FIELDS: { key: keyof CamsDetails; label: string; type?: string }[] = [
  { key: "cameraUsername", label: "Camera login username" },
  { key: "cameraPassword", label: "Camera login password", type: "password" },
];

// As-built details for an installed device (serial, MAC, IP, firmware, warranty expiry). Cameras
// also take the camera login (camsDetails given). Access control hardware (camsKind "door", door
// given) is a part of a door: which part, which door (pick one in the zone or type a new one; a
// controller can serve several), the part's own detail for CAMS (camsDetails given) and, for one
// door, that door's swing, access type and anti-passback.
export function AsBuiltModal({ deviceName, value, onSave, onClose, camsKind, camsDetails, door, zoneDoors }: {
  deviceName: string; value?: AsBuilt; onSave: (v: AsBuilt, details?: Partial<CamsDetails>, door?: DoorInput) => void; onClose: () => void;
  camsKind?: "door" | "camera" | "other"; camsDetails?: CamsDetails; door?: DoorAssignment; zoneDoors?: InstallDoor[];
}) {
  const [draft, setDraft] = useState<AsBuilt>({ serialNumber: value?.serialNumber ?? "", macAddress: value?.macAddress ?? "", ipAddress: value?.ipAddress ?? "", firmware: value?.firmware ?? "", warrantyExpiry: value?.warrantyExpiry ?? "" });
  const isDoorPart = camsKind === "door" && !!door;
  const [part, setPart] = useState<DoorPart>(door?.part ?? "other");
  const [doorNames, setDoorNames] = useState<string[]>(door?.doors ?? []);
  const [typed, setTyped] = useState(door && door.part !== "controller" ? door.doors[0] ?? "" : "");
  const known = (name: string) => (zoneDoors || []).find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  const firstDoor = known(door?.doors[0] ?? "");
  const [doorDetail, setDoorDetail] = useState({ doorSwing: firstDoor?.doorSwing ?? "", accessType: firstDoor?.accessType ?? "", antiPassback: firstDoor?.antiPassback ?? "" });
  const detailKeys: (keyof CamsDetails)[] = !camsDetails ? [] : camsKind === "camera" ? CAMERA_FIELDS.map((f) => f.key) : camsKind === "door" ? ["reader", "lockType", "controllerType"] : [];
  const [details, setDetails] = useState<Partial<CamsDetails>>(() => Object.fromEntries(detailKeys.map((k) => [k, camsDetails?.[k] ?? ""])));
  const input = "mt-1 w-full h-9 rounded-lg px-3 text-body text-ink";
  const selectStyle = { ...G.input, background: "var(--color-canvas)", colorScheme: "var(--scheme)" };
  const chosen = part === "controller" ? doorNames : typed.trim() ? [typed.trim()] : [];
  // The door's details when this part has exactly one door; picking a known door shows its details.
  const pickDoor = (name: string) => {
    setTyped(name);
    const k = known(name);
    if (k) setDoorDetail({ doorSwing: k.doorSwing ?? "", accessType: k.accessType ?? "", antiPassback: k.antiPassback ?? "" });
  };
  const toggleDoor = (name: string) => setDoorNames((list) => (list.some((n) => n.toLowerCase() === name.toLowerCase()) ? list.filter((n) => n.toLowerCase() !== name.toLowerCase()) : [...list, name]));
  const addTypedDoor = () => { const n = typed.trim(); if (n) { if (!doorNames.some((x) => x.toLowerCase() === n.toLowerCase())) setDoorNames([...doorNames, n]); setTyped(""); } };
  const changePart = (p: DoorPart) => {
    if (p === "controller" && part !== "controller") { setDoorNames(typed.trim() ? [typed.trim()] : []); setTyped(""); }
    if (p !== "controller" && part === "controller") setTyped(doorNames[0] ?? "");
    setPart(p);
  };
  const save = () => {
    const doorInput: DoorInput | undefined = isDoorPart ? { part, doors: chosen, ...(chosen.length === 1 ? doorDetail : {}) } : undefined;
    onSave(draft, detailKeys.length ? details : undefined, doorInput);
  };
  const partDetail = PART_DETAIL[part];
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[460px] max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-3" style={G.liquidGlass}>
        <div className="flex items-center justify-between">
          <div><h3 className="text-ink text-[16px] font-extrabold">As-built details</h3><p className="text-muted text-meta">{deviceName}</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer"><X className="w-4 h-4 text-muted" /></button>
        </div>
        {FIELDS.map((f) => (
          <label key={f.key} className="block text-muted text-meta font-bold">{f.label}
            <input type={f.type || "text"} value={draft[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} className={input} style={{ ...G.input, colorScheme: "var(--scheme)" }} />
          </label>
        ))}
        {isDoorPart && (
          <div className="space-y-2 pt-1">
            <p className="text-ink text-body font-bold">Door <span className="text-muted text-meta font-normal">(fills in the door's record in CAMS)</span></p>
            <label className="block text-muted text-meta font-bold">This device is the door's
              <select value={part} onChange={(e) => changePart(e.target.value as DoorPart)} className={`${input} cursor-pointer`} style={selectStyle}>
                {PARTS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </label>
            {part === "controller" ? (
              <div className="space-y-1.5">
                <p className="text-muted text-meta font-bold">Doors it serves</p>
                <div className="flex flex-wrap gap-1.5">
                  {[...new Set([...(zoneDoors || []).map((x) => x.name), ...doorNames])].map((n) => {
                    const on = doorNames.some((x) => x.toLowerCase() === n.toLowerCase());
                    return <button key={n} type="button" onClick={() => toggleDoor(n)} aria-pressed={on} className="h-7 px-2.5 rounded-lg text-meta font-bold cursor-pointer" style={on ? { background: "var(--color-solid-blue)", color: "var(--color-on-solid)" } : { ...G.btn, color: "var(--color-muted)" }}>{n}</button>;
                  })}
                </div>
                <div className="flex gap-2">
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTypedDoor(); } }} placeholder="New door, e.g. Server room" className={input} style={G.input} />
                  <button type="button" onClick={addTypedDoor} className="mt-1 h-9 px-3 rounded-lg text-meta font-bold text-ink cursor-pointer" style={G.btn}>Add</button>
                </div>
              </div>
            ) : (
              <label className="block text-muted text-meta font-bold">Door
                <input list="asbuilt-zone-doors" value={typed} onChange={(e) => pickDoor(e.target.value)} placeholder="Pick a door at this site or type a new one" className={input} style={G.input} />
                <datalist id="asbuilt-zone-doors">{(zoneDoors || []).map((x) => <option key={x.id} value={x.name} />)}</datalist>
              </label>
            )}
            {camsDetails && partDetail && (
              <label className="block text-muted text-meta font-bold">{partDetail.label}
                {partDetail.options
                  ? <select value={details[partDetail.key] ?? ""} onChange={(e) => setDetails({ ...details, [partDetail.key]: e.target.value })} className={`${input} cursor-pointer`} style={selectStyle}><option value="">Not set</option>{partDetail.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                  : <input value={details[partDetail.key] ?? ""} onChange={(e) => setDetails({ ...details, [partDetail.key]: e.target.value })} placeholder="Defaults to its catalog model" className={input} style={G.input} />}
              </label>
            )}
            {chosen.length === 1 && (
              <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                <label className="block text-muted text-meta font-bold">Door swing
                  <select value={doorDetail.doorSwing} onChange={(e) => setDoorDetail({ ...doorDetail, doorSwing: e.target.value })} className={`${input} cursor-pointer`} style={selectStyle}><option value="">Not set</option>{SWINGS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                </label>
                <label className="block text-muted text-meta font-bold">Access type
                  <select value={doorDetail.accessType} onChange={(e) => setDoorDetail({ ...doorDetail, accessType: e.target.value })} className={`${input} cursor-pointer`} style={selectStyle}><option value="">Not set</option>{ACCESS_TYPES.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                </label>
                <label className="block text-muted text-meta font-bold col-span-2">Anti-passback
                  <input value={doorDetail.antiPassback} onChange={(e) => setDoorDetail({ ...doorDetail, antiPassback: e.target.value })} className={input} style={G.input} />
                </label>
              </div>
            )}
          </div>
        )}
        {camsKind === "camera" && camsDetails && <p className="text-ink text-body font-bold pt-1">Camera login for CAMS <span className="text-muted text-meta font-normal">(E-Tech staff only: admins and techs, never clients or contractors)</span></p>}
        {camsKind === "camera" && camsDetails && CAMERA_FIELDS.map((f) => (
          <label key={f.key} className="block text-muted text-meta font-bold">{f.label}
            <input type={f.type || "text"} autoComplete="off" value={details[f.key] ?? ""} onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })} className={input} style={G.input} />
          </label>
        ))}
        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button onClick={save} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer" style={{ background: "var(--color-solid-blue)" }}>Save</button>
        </div>
      </motion.div>
    </div>
  );
}
