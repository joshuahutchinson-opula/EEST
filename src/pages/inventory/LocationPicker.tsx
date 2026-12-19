import { useEffect, useState } from "react";
import { API } from "../../api";
import { G } from "../../lib/constants";
import type { ClientSummary, ItemLocation, ItemLocationType } from "../../types";

// EEST-057: where an item is, the same four choices everywhere a location is set (add/edit item,
// batch move, return to storage, receive into inventory). The second pick is required for
// Technician vehicle (which technician) and With client (which client; site optional).

export const LOCATION_TYPE_LABELS: Record<ItemLocationType, string> = {
  storage: "Storage unit", vehicle: "Technician vehicle", client: "With client", other: "Other",
};
export const STORAGE_UNIT: ItemLocation = { type: "storage" };

// The technicians and clients the picker offers, loaded once per page visit.
let lists: Promise<{ technicians: string[]; clients: ClientSummary[] }> | null = null;
export function locationLists() {
  lists ??= Promise.all([
    API.install.assignees().then((a) => a.technicians).catch(() => [] as string[]),
    API.clients.list().catch(() => [] as ClientSummary[]),
  ]).then(([technicians, clients]) => ({ technicians, clients: [...clients].sort((a, b) => a.name.localeCompare(b.name)) }));
  lists.catch(() => { lists = null; });
  return lists;
}
export function useLocationLists() {
  const [l, setL] = useState<{ technicians: string[]; clients: ClientSummary[] }>({ technicians: [], clients: [] });
  useEffect(() => { let on = true; locationLists().then((v) => on && setL(v)); return () => { on = false; }; }, []);
  return l;
}

// What's missing before a location can be saved (null when it's complete).
export function locationProblem(loc: ItemLocation): string | null {
  if (loc.type === "vehicle" && !loc.technician) return "Pick which technician's vehicle";
  if (loc.type === "client" && !loc.clientId) return "Pick which client";
  if (loc.type === "other" && !loc.note?.trim()) return "Add a short note for Other";
  return null;
}
export const sameLocation = (a?: ItemLocation, b?: ItemLocation) =>
  !!a && !!b && a.type === b.type && (a.technician || "") === (b.technician || "") && (a.clientId || "") === (b.clientId || "")
  && (a.siteId || "") === (b.siteId || "") && (a.note || "").trim() === (b.note || "").trim();

const selectCls = "mt-1 w-full h-9 rounded-lg px-3 text-body text-ink cursor-pointer";
const selectStyle = { ...G.input, background: "var(--color-canvas)" };

export function LocationPicker({ value, onChange, label = "Location", className = "" }: { value: ItemLocation; onChange: (v: ItemLocation) => void; label?: string; className?: string }) {
  const { technicians, clients } = useLocationLists();
  const client = clients.find((c) => c.id === value.clientId);
  const labelCls = "block text-muted text-meta font-bold";
  return (
    <div className={`grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2 ${className}`}>
      <label className={labelCls}>{label}
        <select value={value.type} onChange={(e) => onChange({ type: e.target.value as ItemLocationType })} className={selectCls} style={selectStyle} data-testid="location-type">
          {(Object.keys(LOCATION_TYPE_LABELS) as ItemLocationType[]).map((t) => <option key={t} value={t}>{LOCATION_TYPE_LABELS[t]}</option>)}
        </select>
      </label>
      {value.type === "vehicle" && (
        <label className={labelCls}>Which technician
          <select value={value.technician ?? ""} onChange={(e) => onChange({ type: "vehicle", technician: e.target.value || undefined })} className={selectCls} style={selectStyle} data-testid="location-technician">
            <option value="">Pick a technician</option>
            {technicians.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      )}
      {value.type === "client" && (
        <label className={labelCls}>Which client
          <select value={value.clientId ?? ""} onChange={(e) => onChange({ type: "client", clientId: e.target.value || undefined })} className={selectCls} style={selectStyle} data-testid="location-client">
            <option value="">Pick a client</option>
            {clients.filter((c) => !c.archived || c.id === value.clientId).map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} · ${c.name}` : c.name}</option>)}
          </select>
        </label>
      )}
      {value.type === "client" && client && client.sites.length > 0 && (
        <label className={labelCls}>Site (optional)
          <select value={value.siteId ?? ""} onChange={(e) => onChange({ ...value, siteId: e.target.value || undefined })} className={selectCls} style={selectStyle} data-testid="location-site">
            <option value="">No particular site</option>
            {client.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      {value.type === "other" && (
        <label className={labelCls}>Note
          <input value={value.note ?? ""} maxLength={120} onChange={(e) => onChange({ type: "other", note: e.target.value })} placeholder="e.g. Supplier for repair" className="mt-1 w-full h-9 rounded-lg px-3 text-body text-ink" style={G.input} data-testid="location-note" />
        </label>
      )}
    </div>
  );
}
