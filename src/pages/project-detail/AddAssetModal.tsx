import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, BookOpen, Boxes, ChevronDown, ChevronRight, Loader2, PenLine, Search, X } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { ASSET_CATEGORY_LABELS, G } from "../../lib/constants";
import { DEVICE_CATEGORIES } from "../../../server/src/lib/categories";
import type { AccessControlType, AssetCategory, CableSpec, CatalogDevice, InstallZone, ProjectAsset, StockGroup, SystemType, TutorialStep } from "../../types";
import { useAutoTutorial, useCurrency } from "../../lib/contexts";
import { siteNameCase } from "../../lib/utils";

// Add asset (EEST-003): three choices, one tap each — From Inventory (stock we have; reserves it to
// the project), From the Device Library (to be ordered), or Manual. Site and location sit on the same
// short screen; purpose, notes and access-control type under More details. Editing an asset uses the
// same short form. Costs are never shown to techs (and the server never sends them).

export const ADD_ASSET_MODAL_STEPS: TutorialStep[] = [
  { target: "aam-modes", title: "Three ways to add", description: "From Inventory reserves stock we already have to this project, on the list or (Reserve only) just held for it. From the Device Library adds devices to be ordered. Manual is for anything else, including cable runs." },
  { target: "aam-pick", title: "Pick and set quantities", description: "Search, then set a quantity for each item you want. Add them all at once." },
  { target: "aam-where", title: "Site and location", description: "Which of the client's sites it's going to, and where there. Each unit becomes a device at that site on the Installation page." },
  { target: "aam-more", title: "More details", description: "Purpose, notes and the access-control type, when you need them." },
];

type Mode = "inventory" | "library" | "manual";
const DEFAULT_SYSTEM: Record<AssetCategory, SystemType> = { camera: "VSS", "access-control": "EAC", "network-hardware": "VSS", "cable-wire": "VSS", intercom: "Intercom", software: "VSS", other: "VSS" };
const ACCESS_TYPES: AccessControlType[] = ["Biometric", "Card Reader", "Push/Request Button", "Key Override", "Lock", "Buzzer"];
const CABLE_TYPES: CableSpec["cableType"][] = ["CAT-6", "CAT-6A", "Fiber-SM", "Fiber-MM", "Coax-RG59", "Power-18AWG", "Power-14AWG", "Speaker-Wire", "Other"];
const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" };
const label = "text-fg-3 text-meta font-bold block mb-1";
const field = "w-full h-9 rounded-xl px-3 text-body text-ink focus:outline-none";
const assetCategoryOf = (d: CatalogDevice): AssetCategory => ((DEVICE_CATEGORIES as Record<string, { assetCategory: AssetCategory }>)[d.category]?.assetCategory) || "other";

export interface AddAssetResult { assets: ProjectAsset[]; warnings: string[]; keepOpen: boolean; reserved?: number }

export function AddAssetModal({ projectId, tech, devices, zones, otherSites = [], createZone, editing, onDone, onClose }: {
  projectId: string;
  tech: boolean;
  devices: CatalogDevice[];
  // INT-12: the project's sites, and the client's sites not on the project yet.
  zones: InstallZone[];
  otherSites?: { id: string; name: string }[];
  createZone: (input: { siteId?: string; name?: string }) => Promise<InstallZone | null>;
  editing: ProjectAsset | null;
  onDone: (r: AddAssetResult & { edited?: ProjectAsset }) => void;
  onClose: () => void;
}) {
  const { fmtCents } = useCurrency();
  const [mode, setMode] = useState<Mode | null>(editing ? "manual" : null);
  useAutoTutorial("add-asset-modal", ADD_ASSET_MODAL_STEPS, !editing);
  const [saving, setSaving] = useState(false);
  // Where (all three) and More details.
  const [zoneId, setZoneId] = useState(editing?.zoneId || "");
  const [location, setLocation] = useState(editing?.location || "");
  const [newZone, setNewZone] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(!!(editing?.purpose || editing?.notes));
  const [purpose, setPurpose] = useState(editing?.purpose || "");
  const [notes, setNotes] = useState(editing?.notes || "");
  const [accessType, setAccessType] = useState<AccessControlType>(editing?.accessControlType || "Card Reader");
  // Picking (Inventory / Device Library): quantity per key.
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [stock, setStock] = useState<StockGroup[] | null>(null);
  // EEST-058: From Inventory can reserve stock to the project without adding it to the list.
  const [reserveOnly, setReserveOnly] = useState(false);
  const reservingOnly = mode === "inventory" && reserveOnly;
  // Reserving only takes stock from storage (what's already reserved here is already the project's).
  const pickable = (g: StockGroup) => (reserveOnly ? g.available - g.reservedHere : g.available);
  // Manual (and editing).
  const editDevice = editing?.deviceStoreRef ? devices.find((d) => d.id === editing.deviceStoreRef) : undefined;
  const [description, setDescription] = useState(editing?.description || "");
  const [quantity, setQuantity] = useState(String(editing?.quantity ?? 1));
  const [category, setCategory] = useState<AssetCategory>(editing?.category || "other");
  const [system, setSystem] = useState<SystemType>(editing?.system || "VSS");
  const [unitCost, setUnitCost] = useState(editing?.unitCost != null ? String(editing.unitCost) : "");
  const [saveToLibrary, setSaveToLibrary] = useState(false);
  const [cableType, setCableType] = useState<CableSpec["cableType"]>(editing?.cableSpec?.cableType || "CAT-6");
  const [lengthFt, setLengthFt] = useState(editing?.cableSpec?.lengthFt != null ? String(editing.cableSpec.lengthFt) : "");
  const [costPerFt, setCostPerFt] = useState(editing?.cableSpec?.costPerFt != null ? String(editing.cableSpec.costPerFt) : "");
  const [runDescription, setRunDescription] = useState(editing?.cableSpec?.runDescription || "");
  const [confirmRelease, setConfirmRelease] = useState(false);
  const [releaseChoice, setReleaseChoice] = useState(true);

  useEffect(() => { if (mode === "inventory" && stock === null) API.projectAssets.stock(projectId).then(setStock).catch(() => { setStock([]); toast.error("Couldn't load stock"); }); }, [mode, stock, projectId]);

  const q = search.trim().toLowerCase();
  const stockShown = useMemo(() => (stock ?? []).filter((g) => !q || `${g.name} ${g.model || ""} ${g.locations}`.toLowerCase().includes(q)), [stock, q]);
  const libraryShown = useMemo(() => devices.filter((d) => !q || `${d.manufacturer} ${d.model} ${d.category} ${ASSET_CATEGORY_LABELS[assetCategoryOf(d)] || ""}`.toLowerCase().includes(q)).slice(0, 80), [devices, q]);
  const pickedCount = Object.values(picked).filter((n) => n > 0).length;
  const setPick = (key: string, n: number, max?: number) => setPicked((p) => ({ ...p, [key]: Math.max(0, max !== undefined ? Math.min(n, max) : n) }));

  const where = { zoneId: category === "cable-wire" && mode === "manual" ? "" : zoneId, location: location.trim(), purpose: purpose.trim(), notes: notes.trim() || undefined };
  const reset = () => { setPicked({}); setSearch(""); setDescription(""); setQuantity("1"); setUnitCost(""); setSaveToLibrary(false); setLengthFt(""); setCostPerFt(""); setRunDescription(""); setPurpose(""); setNotes(""); };

  const submit = async (keepOpen: boolean) => {
    setSaving(true);
    try {
      if (mode === "inventory") {
        const lines = Object.entries(picked).filter(([, n]) => n > 0).map(([key, quantity]) => ({ key, quantity, category: stock?.find((g) => g.key === key)?.assetCategory }));
        if (!lines.length) { toast.error("Pick at least one item"); return; }
        const limit = (key: string) => { const g = stock?.find((x) => x.key === key); return g ? pickable(g) : 0; };
        const over = lines.find((l) => l.quantity > limit(l.key));
        if (over) { toast.error(`Only ${limit(over.key)} of that item available`); return; }
        if (reserveOnly) {
          const r = await API.projectAssets.fromInventory(projectId, { lines, reserveOnly: true });
          toast.success(`${r.reserved ?? 0} reserved for this project (not on the equipment list)`);
          setStock(null);
          onDone({ assets: [], warnings: [], reserved: r.reserved ?? 0, keepOpen });
          return;
        }
        const r = await API.projectAssets.fromInventory(projectId, { lines, ...where, accessControlType: accessType });
        toast.success(`${r.assets.length} asset${r.assets.length === 1 ? "" : "s"} added; stock reserved for this project`);
        setStock(null);
        onDone({ ...r, keepOpen });
      } else if (mode === "library") {
        const lines = Object.entries(picked).filter(([, n]) => n > 0);
        if (!lines.length) { toast.error("Pick at least one device"); return; }
        const payload = lines.map(([id, n]) => {
          const d = devices.find((x) => x.id === id)!;
          const cat = assetCategoryOf(d);
          return { category: cat, system: DEFAULT_SYSTEM[cat], deviceStoreRef: d.id, quantity: n, unitCost: tech ? undefined : (d.price ?? 0), accessControlType: cat === "access-control" ? accessType : undefined, ...where };
        });
        const r = await API.projectAssets.createMany(projectId, payload);
        toast.success(`${r.assets.length} asset${r.assets.length === 1 ? "" : "s"} added`);
        onDone({ ...r, keepOpen });
      } else {
        const qty = Math.max(1, parseInt(quantity) || 1);
        if (!editing && category !== "cable-wire" && !description.trim()) { toast.error("Add a description"); return; }
        // Lowering an asset below the stock it reserved asks whether that stock goes back to storage.
        if (editing && (editing.linkedQuantity ?? 0) > qty && !confirmRelease) { setConfirmRelease(true); return; }
        const cableSpec: CableSpec | undefined = category === "cable-wire" ? { cableType, lengthFt: parseFloat(lengthFt) || undefined, runDescription: runDescription.trim() || undefined, costPerFt: tech ? undefined : (parseFloat(costPerFt) || undefined) } : undefined;
        let deviceStoreRef = editing?.deviceStoreRef;
        if (!editing && saveToLibrary && !tech && category !== "cable-wire") {
          const dCat = (Object.entries(DEVICE_CATEGORIES).find(([, m]) => m.assetCategory === category)?.[0] || "other") as CatalogDevice["category"];
          try { deviceStoreRef = (await API.devices.create({ manufacturer: "", model: description.trim(), category: dCat, price: parseFloat(unitCost) || 0 } as Partial<CatalogDevice>)).id; }
          catch { toast.error("Couldn't save it to the Device Library; adding it anyway"); }
        }
        const payload: Partial<ProjectAsset> = {
          category, system, description: description.trim() || undefined, deviceStoreRef, cableSpec, quantity: qty,
          unitCost: tech || category === "cable-wire" ? undefined : (parseFloat(unitCost) || 0),
          accessControlType: category === "access-control" ? accessType : undefined, ...where,
        };
        if (editing) {
          const { warnings, ...updated } = await API.projectAssets.update(projectId, editing.id, { ...payload, releaseStock: confirmRelease ? releaseChoice : undefined });
          toast.success("Asset updated");
          onDone({ assets: [], edited: updated as ProjectAsset, warnings: warnings || [], keepOpen: false });
        } else {
          const { warnings, ...created } = await API.projectAssets.create(projectId, payload);
          toast.success("Asset added");
          onDone({ assets: [created as ProjectAsset], warnings: warnings || [], keepOpen });
        }
      }
      if (keepOpen) reset();
    } catch (err) {
      toast.error(((err as { body?: { error?: string } })?.body?.error) || "Couldn't save the asset");
    } finally { setSaving(false); }
  };

  const ModeButton = ({ m, icon: Icon, title, desc }: { m: Mode; icon: typeof Boxes; title: string; desc: string }) => (
    <button onClick={() => { setMode(m); setPicked({}); setSearch(""); }} className="w-full flex items-center gap-3 p-4 rounded-xl text-left cursor-pointer hover:bg-ink/[0.05] min-h-[64px]" style={G.subtle}>
      <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "rgba(59,130,246,0.15)" }}><Icon className="w-5 h-5 text-blue-400" /></div>
      <div className="flex-1 min-w-0"><p className="text-ink text-[15px] font-extrabold">{title}</p><p className="text-fg-3 text-body">{desc}</p></div>
      <ChevronRight className="w-4 h-4 text-fg-3" />
    </button>
  );
  const Qty = ({ value, onChange, max }: { value: number; onChange: (n: number) => void; max?: number }) => (
    <input type="number" min={0} max={max} value={value || ""} placeholder="0" onChange={(e) => onChange(parseInt(e.target.value) || 0)} onClick={(e) => e.stopPropagation()} className="w-16 h-8 rounded-lg px-2 text-body text-ink text-center" style={G.input} aria-label="Quantity" />
  );

  const title = editing ? "Edit asset" : mode === "inventory" ? "From Inventory" : mode === "library" ? "From the Device Library" : mode === "manual" ? "Manual" : "Add asset";
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <div onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[600px] max-h-[88vh] overflow-y-auto rounded-2xl p-5 md:p-6 space-y-3" style={G.liquidGlass}>
        <div className="flex items-center gap-2">
          {mode && !editing && <button onClick={() => setMode(null)} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" aria-label="Back"><ArrowLeft className="w-4 h-4 text-fg-3" /></button>}
          <h3 className="text-ink text-[17px] font-extrabold flex-1">{title}</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer" aria-label="Close"><X className="w-4 h-4 text-fg-3" /></button>
        </div>

        {!mode && (
          <div data-tour="aam-modes" className="space-y-2">
            {!tech && <ModeButton m="inventory" icon={Boxes} title="From Inventory" desc="Stock we already have. Adding it reserves it to this project (or reserve it without adding it to the list)." />}
            <ModeButton m="library" icon={BookOpen} title="From the Device Library" desc="Devices to be ordered. Pick several at once." />
            <ModeButton m="manual" icon={PenLine} title="Manual" desc="Anything else, including cable runs." />
          </div>
        )}

        {mode === "inventory" && (
          <div data-tour="aam-pick" className="space-y-2">
            <div className="relative"><Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" /><input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search stock by name, model or location" className={clsx(field, "pl-8")} style={G.input} /></div>
            {stock === null ? <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 text-blue-400 animate-spin" /></div>
              : stockShown.length === 0 ? <p className="text-fg-3 text-body py-4 text-center">{stock.length ? "Nothing matches." : "Nothing in storage right now. Add it from the Device Library to order it."}</p>
              : <div className="space-y-1 max-h-[300px] overflow-y-auto pr-1">{stockShown.map((g) => (
                <div key={g.key} className="flex items-center gap-3 px-3 py-2 rounded-xl" style={picked[g.key] ? { background: "rgba(59,130,246,0.10)", border: "1px solid rgba(59,130,246,0.3)" } : G.subtle}>
                  <div className="flex-1 min-w-0">
                    <p className="text-ink text-body font-bold truncate">{g.name}</p>
                    <p className="text-fg-3 text-meta truncate">{g.available} available{g.reservedHere ? ` (${g.reservedHere} already reserved here)` : ""}{g.locations ? ` · ${g.locations}` : ""}{g.kind === "bulk" ? " · bulk" : ""}{g.unitCost != null ? ` · ${fmtCents(g.unitCost)} ea` : ""}</p>
                  </div>
                  <Qty value={picked[g.key] || 0} max={pickable(g)} onChange={(n) => { if (n > pickable(g)) toast.error(`Only ${pickable(g)} available`); setPick(g.key, n, pickable(g)); }} />
                </div>
              ))}</div>}
            <label className="flex items-start gap-2 text-body text-fg-2 cursor-pointer" data-testid="reserve-only">
              <input type="checkbox" checked={reserveOnly} onChange={(e) => { setReserveOnly(e.target.checked); setPicked({}); }} className="mt-0.5 w-4 h-4 accent-blue-500" />
              <span><span className="font-bold text-ink">Reserve only, don't add to the equipment list</span><span className="block text-fg-3 text-meta">The stock is held for this project and shows under Other reserved stock.</span></span>
            </label>
          </div>
        )}

        {mode === "library" && (
          <div data-tour="aam-pick" className="space-y-2">
            <div className="relative"><Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" /><input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by manufacturer, model, name or category" className={clsx(field, "pl-8")} style={G.input} /></div>
            <div className="space-y-1 max-h-[300px] overflow-y-auto pr-1">{libraryShown.map((d) => (
              <div key={d.id} className="flex items-center gap-3 px-3 py-2 rounded-xl" style={picked[d.id] ? { background: "rgba(59,130,246,0.10)", border: "1px solid rgba(59,130,246,0.3)" } : G.subtle}>
                <div className="flex-1 min-w-0">
                  <p className="text-ink text-body font-bold truncate">{d.manufacturer} {d.model}</p>
                  <p className="text-fg-3 text-meta truncate">{ASSET_CATEGORY_LABELS[assetCategoryOf(d)]}{!tech && d.price ? ` · ${fmtCents(d.price)}` : ""}</p>
                </div>
                <Qty value={picked[d.id] || 0} onChange={(n) => setPick(d.id, n)} />
              </div>
            ))}{libraryShown.length === 0 && <p className="text-fg-3 text-body py-4 text-center">Nothing matches. Use Manual for anything not in the Device Library.</p>}</div>
            <p className="text-fg-3 text-meta">Category, system{tech ? "" : " and unit price"} come from each device; you can change them on the asset afterwards.</p>
          </div>
        )}

        {mode === "manual" && (
          <div data-tour="aam-pick" className="space-y-3">
            {editDevice ? <p className="text-ink text-[14px] font-bold">{editDevice.manufacturer} {editDevice.model}</p>
              : category !== "cable-wire" && <div><label className={label}>Description</label><input autoFocus={!editing} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. 42U wall-mount rack" className={field} style={G.input} /></div>}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div><label className={label}>Quantity</label><input type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} className={field} style={G.input} /></div>
              <div><label className={label}>Category</label><select value={category} onChange={(e) => { const c = e.target.value as AssetCategory; setCategory(c); setSystem(DEFAULT_SYSTEM[c]); }} className={field} style={selectStyle}>{(Object.keys(ASSET_CATEGORY_LABELS) as AssetCategory[]).map((c) => <option key={c} value={c}>{ASSET_CATEGORY_LABELS[c]}</option>)}</select></div>
              <div><label className={label}>System</label><select value={system} onChange={(e) => setSystem(e.target.value as SystemType)} className={field} style={selectStyle}><option value="VSS">VSS</option><option value="EAC">EAC</option><option value="Intercom">Intercom</option></select></div>
              {!tech && category !== "cable-wire" && <div><label className={label}>Unit cost (US$)</label><input type="number" min={0} step="0.01" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="0.00" className={field} style={G.input} /></div>}
            </div>
            {category === "cable-wire" && (
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>Cable type</label><select value={cableType} onChange={(e) => setCableType(e.target.value as CableSpec["cableType"])} className={field} style={selectStyle}>{CABLE_TYPES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
                <div><label className={label}>Length (ft)</label><input type="number" value={lengthFt} onChange={(e) => setLengthFt(e.target.value)} className={field} style={G.input} /></div>
                {!tech && <div><label className={label}>Cost / ft (US$)</label><input type="number" value={costPerFt} onChange={(e) => setCostPerFt(e.target.value)} className={field} style={G.input} /></div>}
                <div><label className={label}>Run description</label><input value={runDescription} onChange={(e) => setRunDescription(e.target.value)} placeholder="e.g. Camera 3 to IDF closet" className={field} style={G.input} /></div>
              </div>
            )}
            {!editing && !tech && category !== "cable-wire" && <label className="flex items-center gap-2 text-body text-fg-2 cursor-pointer"><input type="checkbox" checked={saveToLibrary} onChange={(e) => setSaveToLibrary(e.target.checked)} /> Save to Device Library for next time</label>}
            {editing && (editing.linkedQuantity ?? 0) > 0 && <p className="text-fg-3 text-meta">{editing.linkedQuantity} reserved from Inventory for this asset.</p>}
          </div>
        )}

        {mode && (
          <>
            {!(mode === "manual" && category === "cable-wire") && !reservingOnly && (
              <div data-tour="aam-where" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className={label}>Site</label>
                  {newZone !== null ? (
                    <div className="flex gap-2">
                      <input autoFocus value={newZone} onChange={(e) => setNewZone(e.target.value)} onBlur={() => setNewZone(siteNameCase(newZone))} placeholder="New site name" className={field} style={G.input} />
                      <button type="button" onClick={async () => { const z = await createZone({ name: newZone }); if (z) { setZoneId(z.id); setNewZone(null); } }} disabled={!newZone.trim()} title="Adds the site to the client too (and to CAMS)" className="h-9 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-40" style={{ background: "var(--color-solid-blue)" }}>Add</button>
                    </div>
                  ) : (
                    <select value={zoneId} onChange={async (e) => {
                      const v = e.target.value;
                      if (v === "__new") { setNewZone(""); return; }
                      if (v.startsWith("site:")) { const z = await createZone({ siteId: v.slice(5) }); if (z) setZoneId(z.id); return; }
                      setZoneId(v);
                    }} className={field} style={selectStyle}>
                      <option value="">No site</option>
                      {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                      {otherSites.length > 0 && <optgroup label="Other client sites">{otherSites.map((c) => <option key={c.id} value={`site:${c.id}`}>{c.name}</option>)}</optgroup>}
                      <option value="__new">+ New site</option>
                    </select>
                  )}
                </div>
                <div><label className={label}>Location</label><input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. North parking entrance" className={field} style={G.input} /></div>
              </div>
            )}
            {!reservingOnly && <div data-tour="aam-more">
              <button onClick={() => setMoreOpen((v) => !v)} className="flex items-center gap-1 text-body font-bold text-fg-3 hover:text-ink cursor-pointer">{moreOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />} More details</button>
              {moreOpen && (
                <div className="mt-2 space-y-3">
                  {(mode !== "manual" || category === "access-control") && <div><label className={label}>Access-control type{mode !== "manual" ? " (for access-control devices)" : ""}</label><select value={accessType} onChange={(e) => setAccessType(e.target.value as AccessControlType)} className={field} style={selectStyle}>{ACCESS_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></div>}
                  <div><label className={label}>Purpose</label><input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. LPR capture at vehicle entry" className={field} style={G.input} /></div>
                  <div><label className={label}>Notes</label><textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="w-full rounded-xl px-3 py-2 text-body text-ink focus:outline-none resize-none" style={G.input} /></div>
                </div>
              )}
            </div>}

            {confirmRelease && editing && (
              <div className="rounded-xl p-3 space-y-2" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.3)" }}>
                <p className="text-ink text-body font-bold">Return the reserved stock to storage?</p>
                <p className="text-fg-2 text-meta">{(editing.linkedQuantity ?? 0) - (parseInt(quantity) || 1)} reserved from Inventory for this asset is no longer needed.</p>
                <div className="flex gap-3 text-body text-fg-2">
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" checked={releaseChoice} onChange={() => setReleaseChoice(true)} /> Yes, back to storage</label>
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" checked={!releaseChoice} onChange={() => setReleaseChoice(false)} /> No, keep it reserved for the project</label>
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-1 flex-wrap">
              <button onClick={onClose} className="h-10 px-4 rounded-xl text-fg-3 text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
              <div className="flex-1" />
              {!editing && <button onClick={() => submit(true)} disabled={saving} className="h-10 px-4 rounded-xl text-ink text-[14px] font-bold cursor-pointer disabled:opacity-50" style={G.btn}>{reservingOnly ? "Reserve and reserve another" : "Add and add another"}</button>}
              <button onClick={() => submit(false)} disabled={saving} className="h-10 px-5 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-50" style={{ background: "var(--color-solid-blue)" }}>{saving ? "Saving…" : editing ? "Save" : mode === "manual" ? "Add" : `${reservingOnly ? "Reserve" : "Add"}${pickedCount ? ` ${pickedCount}` : ""}`}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
