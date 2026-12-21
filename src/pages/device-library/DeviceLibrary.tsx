import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Search, Store, Upload } from "lucide-react";
import { API } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { G } from "../../lib/constants";
import { isTechRole, useAutoTutorial, useCurrency, useRole } from "../../lib/contexts";
import { DeviceImage } from "./DeviceImage";
import { DeviceSpecModal } from "./DeviceSpecModal";
import { CompareTick, DeviceCompare } from "./DeviceCompare";
import { MAX_COMPARE } from "./compare";
import { CAT_COLOR_DS, deviceTags, tagStyle } from "./shared";
import { NewFromSuppliers, PossiblyDiscontinuedBadge, SuppliersPanel } from "./Suppliers";
import { CutoutReview } from "./CutoutReview";
import type { CatalogDevice, DeviceTag, Page, SystemType, TutorialStep } from "../../types";
import { SELECTION_CHANGED } from "../../components/GlobalSearch";
import { themed } from "../../lib/contrast";

export const DEVICE_LIBRARY_STEPS: TutorialStep[] = [
  { target: "dl-search", title: "Search & Filter", description: "Search by model, SKU, or tag (such as Panoramic, IR, 4-Door or 16-Ch), or narrow down by category." },
  { target: "dl-import", title: "Bulk CSV Import", description: "Bring devices in as a CSV with Model, Manufacturer, Category, Price, SKU, Image URL, and Tags (separated by semicolons) columns. Suppliers' monthly syncs list new models under New from suppliers." },
  { target: "dl-card", title: "Device Cards", description: "Click any device to see its full spec sheet." },
];

export function DeviceLibrary({ navigate: _navigate }: { navigate: (p: Page) => void }) {
  const tech = isTechRole(useRole());
  useAutoTutorial("device-library", DEVICE_LIBRARY_STEPS);
  const [search, setSearch] = useState(() => { const s = localStorage.getItem("device_library_search") || ""; localStorage.removeItem("device_library_search"); return s; });
  useEffect(() => {
    const onChange = () => { const s = localStorage.getItem("device_library_search"); if (s !== null) { setSearch(s); localStorage.removeItem("device_library_search"); } };
    window.addEventListener(SELECTION_CHANGED, onChange);
    return () => window.removeEventListener(SELECTION_CHANGED, onChange);
  }, []);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [selectedDevice, setSelectedDevice] = useState<CatalogDevice | null>(null);
  const [devices, setDevices] = useState<CatalogDevice[]>([]);
  const [, setLoading] = useState(true);
  const { fmt } = useCurrency();
  const [csvUploading, setCsvUploading] = useState(false);
  // EEST-058 (admins): the library, models new on suppliers' sites, and the suppliers list.
  const [tab, setTab] = useState<"library" | "new" | "suppliers" | "cutouts">("library");
  const [newCount, setNewCount] = useState<number | null>(null);

  const fetchDevices = useCallback(async () => { setLoading(true); try { const data = await API.devices.list(); setDevices(data); } catch { setDevices([]); } finally { setLoading(false); } }, []);
  useEffect(() => { fetchDevices(); }, [fetchDevices]);
  useEffect(() => { if (!tech) API.deviceSuppliers.newProducts().then((r) => setNewCount(r.length)).catch(() => {}); }, [tech]);
  // EEST-066: up to four devices of one type ticked to compare.
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const compared = compareIds.map((id) => devices.find((d) => d.id === id)).filter((d): d is CatalogDevice => !!d);
  const toggleCompare = (id: string) => setCompareIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : ids.length >= MAX_COMPARE ? ids : [...ids, id]));
  const compareTick = (d: CatalogDevice) => {
    const checked = compareIds.includes(d.id);
    const why = checked ? undefined : compared[0] && compared[0].category !== d.category ? "Different type" : compareIds.length >= MAX_COMPARE ? `Up to ${MAX_COMPARE}` : undefined;
    return <CompareTick checked={checked} disabledReason={why} onToggle={() => toggleCompare(d.id)} label={`${d.manufacturer} ${d.model}`} />;
  };
  const onDeviceChanged = (d: CatalogDevice) => { setDevices((ds) => ds.map((x) => (x.id === d.id ? d : x))); setSelectedDevice(d); };

  const handleCSVUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    setCsvUploading(true);
    try {
      const text = await file.text();
      const lines = text.split("\n").filter(l => l.trim());
      const headers = lines[0].split(",").map(h => h.trim().replace(/"/g,""));
      const VALID_CATEGORIES: CatalogDevice["category"][] = ["camera", "access-control", "nvr", "analytics", "intercom", "other", "switch", "poe-injector", "patch-panel", "rack", "ups", "server"];
      const parseCategory = (raw: string | undefined): CatalogDevice["category"] => {
        const normalized = (raw || "").trim().toLowerCase().replace(/\s+/g, "-");
        return (VALID_CATEGORIES.find(c => c === normalized) || "other") as CatalogDevice["category"];
      };
      const parsed = lines.slice(1).map(line => {
        const vals = line.split(",").map(v => v.trim().replace(/"/g,""));
        const obj: any = {};
        headers.forEach((h,i) => { obj[h] = vals[i]; });
        return { model: obj.Model||obj.model||"", manufacturer: obj.Manufacturer||obj.manufacturer||"Unknown", category: parseCategory(obj.Category||obj.category), system: (obj.System as SystemType) || "VSS", cameraType: obj["Camera Type"]||undefined, resolution: obj["Max Video Resolution"]||undefined, lens: obj["Sensor/Lens/Horizontal FOV"]||undefined, price: parseFloat(obj.Price||"0")||undefined, sku: obj.SKU||obj.Model||undefined, imageUrl: obj["Image URL"]||obj.Image||undefined, tags: String(obj.Tags||obj.tags||"").split(/[;|]/).map((t: string) => t.trim()).filter(Boolean) as DeviceTag[] };
      });
      if (parsed.length > 0) { await API.devices.bulk(parsed); toast.success(`Imported ${parsed.length} devices`); fetchDevices(); }
    } catch { toast.error("CSV import failed"); }
    finally { setCsvUploading(false); e.target.value = ""; }
  };

  const categories: { id: string; label: string }[] = [{ id: "all", label: "All" },{ id: "camera", label: "Cameras" },{ id: "access-control", label: "Access" },{ id: "nvr", label: "NVR" },{ id: "server", label: "Server" },{ id: "storage", label: "Storage" },{ id: "monitor", label: "Monitor" },{ id: "analytics", label: "VMS" },{ id: "intercom", label: "Intercom" }];
  const filtered = useMemo(() => {
    let result = devices;
    if (categoryFilter !== "all") result = result.filter((d) => d.category === categoryFilter);
    if (search.trim()) { const q = search.toLowerCase(); result = result.filter((d) => d.model.toLowerCase().includes(q) || d.manufacturer.toLowerCase().includes(q) || (d.sku??"").toLowerCase().includes(q) || deviceTags(d).some(t=>t.toLowerCase().includes(q))); }
    return result;
  }, [devices, search, categoryFilter]);

  return (
    <div className="px-3 md:px-5 py-4 md:py-6">
      {selectedDevice && <DeviceSpecModal device={selectedDevice} onClose={() => setSelectedDevice(null)} onChanged={onDeviceChanged} compareTick={compareTick(selectedDevice)} />}
      {comparing && compared.length > 0 && <DeviceCompare devices={compared} onRemove={(id) => setCompareIds((ids) => ids.filter((x) => x !== id))} onClose={() => setComparing(false)} />}
      <div className="flex items-center justify-between mb-4 md:mb-6">
        <div><h1 className="text-ink font-extrabold text-2xl md:text-3xl tracking-tight">Device Library</h1><p className="text-muted text-body mt-0.5">{filtered.length} products</p></div>
      </div>
      {!tech && <div role="tablist" className="flex gap-1.5 mb-4 flex-wrap">
        {([["library", "Library"], ["new", `New from suppliers${newCount ? ` (${newCount})` : ""}`], ["suppliers", "Suppliers"], ["cutouts", "Check cut-outs"]] as const).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className="h-8 px-3 rounded-xl text-body font-bold cursor-pointer whitespace-nowrap" style={tab === id ? { background: "rgba(59,130,246,0.15)", color: "var(--color-c-blue-400)", border: "1px solid rgba(59,130,246,0.35)" } : { ...G.btn, color: "var(--color-muted)" }}>{label}</button>
        ))}
      </div>}
      {!tech && tab === "new" && <NewFromSuppliers onChanged={fetchDevices} onCount={setNewCount} />}
      {!tech && tab === "suppliers" && <SuppliersPanel onChanged={fetchDevices} />}
      {!tech && tab === "cutouts" && <CutoutReview onChanged={fetchDevices} />}
      {(tech || tab === "library") && <>
      <div className="mb-4 md:mb-5 flex items-center gap-2 flex-wrap">
        <div data-tour="dl-search" className="relative flex-1 min-w-[160px] max-w-sm"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search model, SKU, tags…" className="h-9 rounded-xl pl-9 w-full text-[14px] text-fg focus:outline-none" style={G.input} /></div>
        <div className="flex gap-1.5 flex-wrap">{categories.map((c) => (<button key={c.id} onClick={() => setCategoryFilter(c.id)} className="h-8 px-2.5 rounded-xl text-body font-bold cursor-pointer whitespace-nowrap" style={categoryFilter===c.id?{background:"rgba(59,130,246,0.15)",color:"var(--color-c-blue-400)",border:"1px solid rgba(59,130,246,0.35)"}:{...G.btn,color:"var(--color-muted)"}}>{c.label}</button>))}</div>
        {!tech && <label data-tour="dl-import" className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer" style={G.btn}><Upload className="w-3.5 h-3.5" /> {csvUploading ? "Importing…" : "Import CSV"}<input type="file" accept=".csv" className="hidden" onChange={handleCSVUpload} disabled={csvUploading} /></label>}
      </div>
      {devices.length === 0 ? <EmptyState icon={Store} title="Device store is empty" description="Import a CSV to populate the catalog." /> : filtered.length === 0 ? <EmptyState icon={Search} title="No devices match" description="Try adjusting filters." /> : (
        <div className="grid gap-3 md:gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
          {filtered.map((device) => {
            const cc = CAT_COLOR_DS[device.category] ?? CAT_COLOR_DS.other;
            return (
              <div key={device.id} data-tour="dl-card" onClick={() => setSelectedDevice(device)} className="rounded-2xl overflow-hidden cursor-pointer group transition-all md:hover:-translate-y-1" style={{ ...G.card }}>
                <div className="relative h-32 md:h-36 overflow-hidden" style={{ background: "rgba(var(--ink),0.03)" }}>
                  <DeviceImage device={device} className="w-full h-full object-contain p-3 opacity-70 group-hover:opacity-90" iconClassName="w-12 h-12 text-muted" />
                  <div className="absolute top-2.5 left-2.5 flex flex-wrap gap-1">
                    <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: cc.bg, color: themed(cc.text) }}>{cc.label}</span>
                    {device.cameraType && <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(var(--ink),0.08)", color: "var(--color-fg)" }}>{device.cameraType}</span>}
                  </div>
                </div>
                <div className="p-3">
                  <p className="text-muted text-meta font-bold">{device.manufacturer}</p>
                  <p className="text-ink text-[14px] font-extrabold mt-0.5 truncate">{device.model}</p>
                  {device.possiblyDiscontinued && !device.discontinued && <div className="mt-1"><PossiblyDiscontinuedBadge title={device.possiblyDiscontinuedReason} /></div>}
                  <div className="flex flex-wrap gap-1 mt-2">{deviceTags(device).slice(0,3).map((tag) => { const ts = tagStyle(tag, device.category); return <span key={tag} className="inline-block px-1.5 py-0.5 rounded-md text-label font-extrabold uppercase" style={{ background: ts.bg, color: themed(ts.text) }}>{tag}</span>; })}</div>
                  <div className="mt-2">{compareTick(device)}</div>
                  <div className="flex items-center justify-between mt-2 pt-2" style={{ borderTop: "1px solid rgba(var(--ink),0.06)" }}><span className="text-muted text-meta font-mono">{device.sku}</span><span className="font-extrabold text-body" style={{ color: themed(cc.text) }}>{device.price ? fmt(device.price) : "—"}</span></div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {compareIds.length > 0 && <div className="h-16" aria-hidden />}
      {compareIds.length > 0 && (
        <div role="region" aria-label="Devices to compare" className="fixed bottom-3 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-2 h-12 pl-4 pr-2 rounded-2xl max-w-[calc(100vw-24px)]" style={{ ...G.panel, background: "rgba(var(--panel),0.96)" }}>
          <span className="text-ink text-body font-extrabold whitespace-nowrap">Comparing {compareIds.length}</span>
          <span className="text-muted" aria-hidden>·</span>
          <button onClick={() => setComparing(true)} disabled={compareIds.length < 2} title={compareIds.length < 2 ? "Tick at least 2 devices" : undefined} className="h-8 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed" style={{ background: "var(--color-solid-blue)" }}>Compare</button>
          <span className="text-muted" aria-hidden>·</span>
          <button onClick={() => { setCompareIds([]); setComparing(false); }} className="h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer" style={G.btn}>Clear</button>
        </div>
      )}
      </>}
    </div>
  );
}
