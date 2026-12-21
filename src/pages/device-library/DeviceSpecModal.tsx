import { motion } from "motion/react";
import { X } from "lucide-react";
import { G } from "../../lib/constants";
import { isTechRole, useCurrency, useRole } from "../../lib/contexts";
import { useState } from "react";
import { toast } from "sonner";
import { API } from "../../api";
import { PossiblyDiscontinuedBadge, shortDate, SourceLinks, SpecList } from "./Suppliers";
import { DeviceImage } from "./DeviceImage";
import { CAT_COLOR_DS, deviceTags, tagStyle } from "./shared";
import type { CatalogDevice } from "../../types";
import { themed } from "../../lib/contrast";

export function DeviceSpecModal({ device, onClose, onChanged, compareTick }: { device: CatalogDevice; onClose: () => void; onChanged?: (d: CatalogDevice) => void; compareTick?: React.ReactNode }) {
  const admin = !isTechRole(useRole());
  const [saving, setSaving] = useState(false);
  // EEST-058: an admin confirms "Possibly discontinued" (sets Discontinued) or clears the flag.
  const decide = async (data: Partial<CatalogDevice>, done: string) => {
    setSaving(true);
    try { const d = await API.devices.update(device.id, data); onChanged?.(d); toast.success(done); } catch { toast.error("Couldn't save"); } finally { setSaving(false); }
  };
  const { fmt } = useCurrency();
  const cc = CAT_COLOR_DS[device.category] ?? CAT_COLOR_DS.other;
  const specs: { label: string; value?: string }[] = [
    { label: "SKU", value: device.sku },
    { label: "Category", value: cc.label },
    { label: "Camera Type", value: device.cameraType },
    { label: "Resolution", value: device.resolution },
    { label: "Sensor", value: device.sensor },
    { label: "Lens", value: device.lens },
    { label: "Frame Rate", value: device.frameRate },
    { label: "Compression", value: device.compression },
    { label: "FOV", value: device.fov },
    { label: "Night Vision", value: device.nightVision },
    { label: "Weather Rating", value: device.weatherRating },
    { label: "Power Input", value: device.powerInput },
    { label: "Storage", value: device.storage },
    { label: "Operating Temp", value: device.operatingTemp },
    { label: "Authentication", value: device.authentication },
    { label: "Channels", value: device.channels },
    { label: "Readers", value: device.readers },
  ].filter((s) => !!s.value);
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.7)", backdropFilter: "blur(10px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.93, y: 18 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.93, y: 18 }} transition={{ type: "spring", damping: 26, stiffness: 340 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-w-[780px] max-h-[90vh] overflow-y-auto rounded-3xl flex flex-col md:flex-row" style={{ background: "rgba(var(--panel),0.95)", backdropFilter: "blur(52px) saturate(200%)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "0 40px 100px rgba(0,0,0,calc(0.95*var(--shadow-k)))" }}>
        <div className="w-full md:w-56 flex-shrink-0 relative flex items-center justify-center" style={{ background: "rgba(var(--ink),0.03)", minHeight: "250px" }}>
          <DeviceImage device={device} className="w-full h-full object-contain p-4" style={{ maxHeight: "320px" }} iconClassName="w-16 h-16 text-muted" />
          <div className="absolute bottom-4 left-4 flex flex-wrap gap-1.5">
            <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: cc.bg, color: themed(cc.text) }}>{cc.label}</span>
            {device.cameraType && <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(var(--ink),0.08)", color: "var(--color-fg)" }}>{device.cameraType}</span>}
            {deviceTags(device).map((tag) => { const ts = tagStyle(tag, device.category); return <span key={tag} className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: ts.bg, color: themed(ts.text), border: `1px solid ${ts.border}` }}>{tag}</span>; })}
          </div>
        </div>
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="px-5 md:px-6 pt-5 md:pt-6 pb-4 flex items-start justify-between flex-shrink-0" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
            <div><p className="text-muted text-body font-bold">{device.manufacturer}</p><h2 className="text-ink text-[1.3rem] font-extrabold mt-0.5">{device.model}</h2>{compareTick && <div className="mt-1">{compareTick}</div>}{device.discontinued ? <p className="text-meta font-extrabold uppercase mt-1" style={{ color: "var(--color-c-red-400)" }}>Discontinued</p> : device.possiblyDiscontinued && <div className="mt-1"><PossiblyDiscontinuedBadge title={device.possiblyDiscontinuedReason} /></div>}{device.price && <p className="text-[1.1rem] font-extrabold mt-1" style={{ color: themed(cc.text) }}>{fmt(device.price)} <span className="text-muted text-meta font-medium">/ unit</span></p>}</div>
            <button onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer min-w-[44px] min-h-[44px]" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-4 h-4 text-muted" /></button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 md:px-6 py-4">
            {device.sourceSupplier && <p className="text-muted text-meta font-bold mb-2">{device.sourceUrl ? <a href={device.sourceUrl} target="_blank" rel="noopener noreferrer" className="hover:underline" style={{ color: "var(--color-c-blue-400)" }}>From {device.sourceSupplier}</a> : `From ${device.sourceSupplier}`}{device.sourceUpdatedAt ? ` · updated ${shortDate(device.sourceUpdatedAt)}` : ""}</p>}
            {admin && device.possiblyDiscontinued && !device.discontinued && <div className="rounded-xl p-3 mb-3" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.30)" }}>
              <p className="text-ink text-body font-bold">{device.possiblyDiscontinuedReason || "This model may be discontinued."}</p>
              <div className="flex gap-2 mt-2 flex-wrap">
                <button disabled={saving} onClick={() => decide({ discontinued: true }, "Marked discontinued")} className="h-8 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60" style={{ background: "var(--color-solid-blue)" }}>Confirm discontinued</button>
                <button disabled={saving} onClick={() => decide({ possiblyDiscontinued: false }, "Flag cleared")} className="h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer disabled:opacity-60" style={G.btn}>Not discontinued</button>
              </div>
            </div>}
            {admin && device.photoKeptReason && <p className="text-muted text-meta mb-3">Kept original: {device.photoKeptReason}</p>}
            {admin && (device.photoCutOut || device.photoOriginal) && <div className="flex items-center gap-2 flex-wrap mb-3">
              <span className="text-muted text-meta">{device.photoCutOut ? "Photo background removed." : "Showing the original photo."}</span>
              <button disabled={saving} onClick={async () => { setSaving(true); try { const d = await API.devices.photo(device.id, !!device.photoCutOut); onChanged?.(d); toast.success(device.photoCutOut ? "Using the original photo" : "Using the cut-out photo"); } catch { toast.error("Couldn't change the photo"); } finally { setSaving(false); } }} className="h-7 px-2.5 rounded-lg text-meta font-bold text-fg cursor-pointer disabled:opacity-60" style={G.btn}>{device.photoCutOut ? "Use original photo" : "Use cut-out photo"}</button>
            </div>}
            {device.description && <p className="text-fg text-body mb-3">{device.description}</p>}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 md:gap-3">{specs.map((s) => (<div key={s.label} className="rounded-xl p-3" style={G.subtle}><p className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">{s.label}</p><p className="text-ink text-body font-bold">{s.value}</p></div>))}</div>
            <SourceLinks sourceUrl={device.sourceUrl} datasheetUrl={device.datasheetUrl} />
            <SpecList specs={device.specs} />
            {admin && device.supplierChangeNote && <p className="text-muted text-meta mt-3">{device.supplierChangeNote}</p>}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
