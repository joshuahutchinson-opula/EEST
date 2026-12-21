import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { ExternalLink, Link2, Loader2, Pencil, Plus, RefreshCw, X } from "lucide-react";
import { API, ApiError, fileHref } from "../../api";
import { G } from "../../lib/constants";
import { CAT_COLOR_DS } from "./shared";
import type { CatalogDevice, DeviceSupplier, SupplierDraft, SupplierMethod, SupplierProduct, SystemType } from "../../types";

// EEST-058: the Device Library's suppliers (admins only): the Suppliers list with Sync now,
// "New from suppliers" (Add, Add all, Ignore) and Add from link.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;
export const shortDate = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const METHOD_LABEL: Record<SupplierMethod, string> = { sync: "Monthly sync", link: "Paste a link", off: "Off" };
const RED = "var(--color-c-red-400)";
const AMBER = "var(--color-c-amber-400)";
const GREEN = "var(--color-c-emerald-400)";
const BLUE = "var(--color-c-blue-400)";
// Photos are copied onto white, so their frame stays white in both themes.
const PHOTO_BG = "#ffffff"; // colour-ok
const PHOTO_TEXT = "#475569"; // colour-ok
const selectStyle = { ...G.input, background: "var(--color-canvas)", color: "var(--color-fg)" } as React.CSSProperties;

export function PossiblyDiscontinuedBadge({ title }: { title?: string }) {
  return <span title={title} className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(245,158,11,0.15)", color: AMBER, border: "1px solid rgba(245,158,11,0.35)" }}>Possibly discontinued</span>;
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.7)", backdropFilter: "blur(10px)" }} />
      <motion.div role="dialog" aria-label={title} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} onClick={(e) => e.stopPropagation()} className={`relative z-10 w-full ${wide ? "max-w-[820px]" : "max-w-[560px]"} max-h-[90vh] overflow-y-auto rounded-3xl`} style={{ background: "rgba(var(--panel),0.97)", border: "1px solid rgba(var(--ink),0.13)", boxShadow: "0 40px 100px rgba(0,0,0,calc(0.95*var(--shadow-k)))" }}>
        <div className="px-5 pt-5 pb-3 flex items-center justify-between" style={{ borderBottom: "1px solid rgba(var(--ink),0.07)" }}>
          <h2 className="text-ink text-[1.15rem] font-extrabold">{title}</h2>
          <button aria-label="Close" onClick={onClose} className="w-8 h-8 rounded-xl flex items-center justify-center hover:bg-ink/[0.08] cursor-pointer min-w-[44px] min-h-[44px]" style={{ border: "1px solid rgba(var(--ink),0.10)" }}><X className="w-4 h-4 text-muted" /></button>
        </div>
        <div className="px-5 py-4">{children}</div>
      </motion.div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block mb-3"><span className="block text-muted text-label font-extrabold uppercase tracking-widest mb-1">{label}</span>{children}</label>;
}
const inputCls = "w-full h-9 rounded-xl px-3 text-[14px] text-fg focus:outline-none";

// ---------- Suppliers list ----------
function syncStatus(s: DeviceSupplier): { text: string; color?: string } {
  if (s.method === "link") return { text: "Paste a product link with Add from link" };
  if (s.method === "off") return { text: "Off" };
  if (s.syncing) return { text: "Syncing…", color: BLUE };
  if (!s.lastSyncAt) return { text: "Not synced yet" };
  if (s.lastSyncOk === false) return { text: `Last sync failed: ${s.lastSyncError || "unknown reason"}`, color: RED };
  const m = s.lastSyncSummary;
  return { text: `Last synced ${shortDate(s.lastSyncAt)}${m ? ` · ${m.found ?? 0} models, ${m.photos ?? 0} photos` : ""}`, color: GREEN };
}

export function SuppliersPanel({ onChanged }: { onChanged: () => void }) {
  const [suppliers, setSuppliers] = useState<DeviceSupplier[]>([]);
  const [readers, setReaders] = useState<string[]>([]);
  const [editing, setEditing] = useState<DeviceSupplier | "new" | null>(null);
  const load = useCallback(async () => { try { const r = await API.deviceSuppliers.list(); setSuppliers(r.suppliers); setReaders(r.readers); } catch (e) { toast.error(errText(e, "Couldn't load suppliers")); } }, []);
  useEffect(() => { load(); }, [load]);
  // While any supplier syncs, check every few seconds; then refresh the library once.
  const anySyncing = suppliers.some((s) => s.syncing);
  useEffect(() => {
    if (!anySyncing) return;
    const t = setInterval(load, 5000);
    return () => { clearInterval(t); onChanged(); };
  }, [anySyncing, load, onChanged]);

  const syncNow = async (s: DeviceSupplier) => {
    try { await API.deviceSuppliers.sync(s.id); toast.success(`Syncing ${s.name}…`); load(); } catch (e) { toast.error(errText(e, "Couldn't start the sync")); }
  };

  return (
    <div>
      {editing && <SupplierForm supplier={editing === "new" ? null : editing} readers={readers} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      <div className="flex items-center justify-between mb-3">
        <p className="text-muted text-body">Monthly syncs read each supplier's product pages. New models wait in "New from suppliers" for an admin.</p>
        <button onClick={() => setEditing("new")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer whitespace-nowrap" style={G.btn}><Plus className="w-3.5 h-3.5" /> Add supplier</button>
      </div>
      <div className="rounded-2xl overflow-hidden" style={G.card}>
        {suppliers.map((s, i) => {
          const st = syncStatus(s);
          return (
            <div key={s.id} className="px-4 py-3 flex items-center gap-3 flex-wrap" style={i ? { borderTop: "1px solid rgba(var(--ink),0.07)" } : undefined}>
              <div className="flex-1 min-w-[220px]">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-ink text-[14px] font-extrabold">{s.name}</p>
                  <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(var(--ink),0.08)", color: "var(--color-fg)" }}>{METHOD_LABEL[s.method]}</span>
                  {s.newCount > 0 && <span className="text-meta font-bold" style={{ color: BLUE }}>{s.newCount} new</span>}
                  {s.libraryCount > 0 && <span className="text-muted text-meta font-bold">{s.libraryCount} in library</span>}
                </div>
                {s.website && <a href={s.website} target="_blank" rel="noopener noreferrer" className="text-muted text-meta hover:text-ink break-all">{s.website}</a>}
                <p className="text-meta font-bold mt-0.5 break-words" style={{ color: st.color ?? "var(--color-muted)" }}>{st.text}</p>
              </div>
              <div className="flex items-center gap-1.5">
                {s.method === "sync" && <button onClick={() => syncNow(s)} disabled={s.syncing} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer disabled:opacity-60 disabled:cursor-default" style={G.btn}>{s.syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} {s.syncing ? "Syncing…" : "Sync now"}</button>}
                <button onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer" style={G.btn}><Pencil className="w-3.5 h-3.5" /> Edit</button>
              </div>
            </div>
          );
        })}
        {!suppliers.length && <p className="px-4 py-6 text-muted text-body">No suppliers yet.</p>}
      </div>
    </div>
  );
}

function SupplierForm({ supplier, readers, onClose, onSaved }: { supplier: DeviceSupplier | null; readers: string[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(supplier?.name ?? "");
  const [website, setWebsite] = useState(supplier?.website ?? "");
  const [method, setMethod] = useState<SupplierMethod>(supplier?.method ?? "link");
  const [reader, setReader] = useState(supplier?.reader ?? "generic");
  const [pages, setPages] = useState((supplier?.pages ?? []).join("\n"));
  const [categories, setCategories] = useState((supplier?.categories ?? []).join("\n"));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const data = { name, website, method, reader, pages: pages.split("\n").map((p) => p.trim()).filter(Boolean), categories: categories.split("\n").map((c) => c.trim()).filter(Boolean) };
    try {
      if (supplier) await API.deviceSuppliers.update(supplier.id, data); else await API.deviceSuppliers.create(data);
      toast.success("Supplier saved"); onSaved();
    } catch (e) { toast.error(errText(e, "Couldn't save the supplier")); } finally { setSaving(false); }
  };
  return (
    <Modal title={supplier ? `Edit ${supplier.name}` : "Add supplier"} onClose={onClose}>
      <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} style={G.input} /></Field>
      <Field label="Website"><input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" className={inputCls} style={G.input} /></Field>
      <Field label="Method">
        <select value={method} onChange={(e) => setMethod(e.target.value as SupplierMethod)} className={inputCls} style={selectStyle}>
          {(Object.keys(METHOD_LABEL) as SupplierMethod[]).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
        </select>
      </Field>
      {method === "sync" && <>
        <Field label="Pages to read (one link per line)"><textarea value={pages} onChange={(e) => setPages(e.target.value)} rows={4} className="w-full rounded-xl px-3 py-2 text-[13px] text-fg focus:outline-none font-mono" style={G.input} /></Field>
        <Field label="Categories to read (one per line; empty reads every category on those pages)"><textarea value={categories} onChange={(e) => setCategories(e.target.value)} rows={4} className="w-full rounded-xl px-3 py-2 text-[13px] text-fg focus:outline-none font-mono" style={G.input} /></Field>
        <Field label="How the site is read">
          <select value={reader} onChange={(e) => setReader(e.target.value)} className={inputCls} style={selectStyle}>
            {readers.map((r) => <option key={r} value={r}>{r === "generic" ? "Product pages (any site)" : r}</option>)}
          </select>
        </Field>
      </>}
      <div className="flex justify-end gap-2 mt-2">
        <button onClick={onClose} className="h-9 px-4 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer min-h-[44px]" style={G.btn}>Cancel</button>
        <button onClick={save} disabled={saving || !name.trim()} className="h-9 px-4 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60 min-h-[44px]" style={{ background: "var(--color-solid-blue)" }}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </Modal>
  );
}

// ---------- New from suppliers ----------
export function NewFromSuppliers({ onChanged, onCount }: { onChanged: () => void; onCount: (n: number) => void }) {
  const [items, setItems] = useState<SupplierProduct[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<SupplierProduct | null>(null);
  const load = useCallback(async () => { try { const r = await API.deviceSuppliers.newProducts(); setItems(r); onCount(r.length); } catch (e) { setItems([]); toast.error(errText(e, "Couldn't load new models")); } }, [onCount]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { toast.success(await fn()); setOpen(null); await load(); onChanged(); } catch (e) { toast.error(errText(e, "That didn't work")); } finally { setBusy(false); }
  };
  const add = (ids: string[]) => act(async () => { const r = await API.deviceSuppliers.add({ ids }); return r.linked ? `Added ${r.added}; ${r.linked} were already in the library and are now linked` : `Added ${r.added} to the library`; });
  const addAll = (supplierId?: string) => act(async () => { const r = await API.deviceSuppliers.add({ all: true, supplierId }); return `Added ${r.added} to the library${r.linked ? `; ${r.linked} linked` : ""}`; });
  const ignore = (ids: string[]) => act(async () => { const r = await API.deviceSuppliers.ignore(ids); return `Ignored ${r.ignored}`; });

  if (!items) return <p className="text-muted text-body">Loading…</p>;
  if (!items.length) return <p className="text-muted text-body">Nothing new from suppliers. Sync a supplier to look for new models.</p>;
  const groups = new Map<string, SupplierProduct[]>();
  for (const p of items) groups.set(p.supplierId, [...(groups.get(p.supplierId) ?? []), p]);

  return (
    <div>
      {open && <ProductDetail p={open} busy={busy} onAdd={() => add([open.id])} onIgnore={() => ignore([open.id])} onClose={() => setOpen(null)} />}
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <p className="text-muted text-body">{items.length} models found on suppliers' sites. Nothing joins the library until you add it.</p>
        <button onClick={() => addAll()} disabled={busy} className="h-8 px-3 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60" style={{ background: "var(--color-solid-blue)" }}>Add all ({items.length})</button>
      </div>
      {[...groups.values()].map((list) => (
        <div key={list[0].supplierId} className="mb-5">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-ink text-[15px] font-extrabold">{list[0].supplier} <span className="text-muted text-body font-bold">· {list.length}</span></h3>
            <button onClick={() => addAll(list[0].supplierId)} disabled={busy} className="h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer disabled:opacity-60" style={G.btn}>Add all from {list[0].supplier}</button>
          </div>
          <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" }}>
            {list.map((p) => {
              const cc = CAT_COLOR_DS[p.category] ?? CAT_COLOR_DS.other;
              return (
                <div key={p.id} className="rounded-2xl overflow-hidden flex flex-col" style={G.card}>
                  <button onClick={() => setOpen(p)} className="relative h-28 cursor-pointer" style={{ background: PHOTO_BG }} aria-label={`Details of ${p.model}`}>
                    {p.imageUrl ? <img src={fileHref(p.imageUrl)} alt={p.model} className="w-full h-full object-contain p-2" /> : <span className="text-meta font-bold" style={{ color: PHOTO_TEXT }}>No photo</span>}
                    <span className="absolute top-2 left-2 inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(15,23,42,0.85)", color: "var(--color-on-solid)" }}>{cc.label}</span>
                  </button>
                  <div className="p-3 flex-1 flex flex-col">
                    <p className="text-muted text-meta font-bold truncate">{p.manufacturer}{p.supplierCategory ? ` · ${p.supplierCategory}` : ""}</p>
                    <button onClick={() => setOpen(p)} className="text-left text-ink text-[14px] font-extrabold mt-0.5 hover:underline cursor-pointer break-words">{p.model}</button>
                    {p.name && p.name !== p.model && <p className="text-muted text-meta line-clamp-2">{p.name}</p>}
                    <p className="text-muted text-meta mt-1">{p.specs.length} specs{p.datasheetUrl ? " · datasheet" : ""}</p>
                    {p.possiblyDiscontinued && <div className="mt-1"><PossiblyDiscontinuedBadge title={p.endOfSale ? "Marked end of sale on the supplier's site" : "Missing from the supplier's site"} /></div>}
                    <div className="flex gap-1.5 mt-auto pt-2">
                      <button onClick={() => add([p.id])} disabled={busy} className="flex-1 h-8 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60" style={{ background: "var(--color-solid-blue)" }}>Add</button>
                      <button onClick={() => ignore([p.id])} disabled={busy} className="flex-1 h-8 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer disabled:opacity-60" style={G.btn}>Ignore</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function ProductDetail({ p, busy, onAdd, onIgnore, onClose }: { p: SupplierProduct; busy: boolean; onAdd: () => void; onIgnore: () => void; onClose: () => void }) {
  return (
    <Modal title={p.model} onClose={onClose} wide>
      <div className="flex flex-col md:flex-row gap-4">
        <div className="md:w-56 flex-shrink-0 rounded-2xl flex items-center justify-center" style={{ background: PHOTO_BG, minHeight: 180 }}>
          {p.imageUrl ? <img src={fileHref(p.imageUrl)} alt={p.model} className="max-h-60 object-contain p-3" /> : <span className="text-meta font-bold" style={{ color: PHOTO_TEXT }}>No photo</span>}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-muted text-body font-bold">{p.manufacturer}{p.supplierCategory ? ` · ${p.supplierCategory}` : ""}{p.partNumber ? ` · ${p.partNumber}` : ""}</p>
          {p.name && p.name !== p.model && <p className="text-ink text-[15px] font-bold">{p.name}</p>}
          {p.possiblyDiscontinued && <div className="mt-1"><PossiblyDiscontinuedBadge /></div>}
          {p.description && <p className="text-fg text-body mt-2">{p.description}</p>}
          <SourceLinks sourceUrl={p.sourceUrl} datasheetUrl={p.datasheetUrl} />
          <SpecList specs={p.specs} />
        </div>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onIgnore} disabled={busy} className="h-9 px-4 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer min-h-[44px] disabled:opacity-60" style={G.btn}>Ignore</button>
        <button onClick={onAdd} disabled={busy} className="h-9 px-4 rounded-xl text-on-solid text-body font-extrabold cursor-pointer min-h-[44px] disabled:opacity-60" style={{ background: "var(--color-solid-blue)" }}>Add to library</button>
      </div>
    </Modal>
  );
}

export function SourceLinks({ sourceUrl, datasheetUrl, from }: { sourceUrl?: string | null; datasheetUrl?: string | null; from?: string }) {
  if (!sourceUrl && !datasheetUrl) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-body font-bold">
      {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline" style={{ color: BLUE }}><ExternalLink className="w-3.5 h-3.5" /> {from ?? "Product page"}</a>}
      {datasheetUrl && <a href={datasheetUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline" style={{ color: BLUE }}><ExternalLink className="w-3.5 h-3.5" /> Datasheet</a>}
    </div>
  );
}

export function SpecList({ specs }: { specs?: { label: string; value: string }[] }) {
  if (!specs?.length) return null;
  return (
    <dl className="mt-3 rounded-xl overflow-hidden" style={G.subtle}>
      {specs.map((s, i) => (
        <div key={`${s.label}-${i}`} className="grid grid-cols-[minmax(110px,40%)_1fr] gap-3 px-3 py-1.5" style={i ? { borderTop: "1px solid rgba(var(--ink),0.06)" } : undefined}>
          <dt className="text-muted text-meta font-bold break-words">{s.label}</dt><dd className="text-ink text-meta break-words">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------- Add from link ----------
const CATEGORIES: { id: CatalogDevice["category"]; label: string }[] = [
  { id: "camera", label: "Camera" }, { id: "access-control", label: "Access control" }, { id: "nvr", label: "NVR" }, { id: "server", label: "Server" }, { id: "storage", label: "Storage" },
  { id: "monitor", label: "Monitor" }, { id: "analytics", label: "VMS" }, { id: "intercom", label: "Intercom" }, { id: "switch", label: "Switch" }, { id: "other", label: "Other" },
];
const DRAFT_FIELDS: { key: keyof CatalogDevice; label: string }[] = [
  { key: "resolution", label: "Resolution" }, { key: "sensor", label: "Sensor" }, { key: "lens", label: "Lens" }, { key: "frameRate", label: "Frame rate" },
  { key: "fov", label: "Field of view" }, { key: "nightVision", label: "Night vision" }, { key: "weatherRating", label: "Weather rating" }, { key: "powerInput", label: "Power" },
  { key: "storage", label: "Storage" }, { key: "channels", label: "Channels" }, { key: "readers", label: "Readers" }, { key: "authentication", label: "Authentication" },
  { key: "compression", label: "Compression" }, { key: "operatingTemp", label: "Operating temp" },
];

export function AddFromLinkModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [url, setUrl] = useState("");
  const [reading, setReading] = useState(false);
  const [draft, setDraft] = useState<SupplierDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: unknown) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const read = async () => {
    setReading(true);
    try { setDraft(await API.deviceSuppliers.fromLink(url.trim())); } catch (e) { toast.error(errText(e, "That page couldn't be read")); } finally { setReading(false); }
  };
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const fields = Object.fromEntries(DRAFT_FIELDS.map((f) => [f.key, (draft[f.key] as string | undefined)?.trim() || undefined]));
      await API.devices.create({
        model: draft.model, manufacturer: draft.manufacturer, category: draft.category, system: draft.system, sku: draft.sku || undefined, description: draft.description,
        specs: draft.specs, datasheetUrl: draft.datasheetUrl || undefined, sourceUrl: draft.sourceUrl, sourceImageUrl: draft.sourceImageUrl ?? undefined,
        sourceSupplierId: draft.supplierId ?? undefined, imageUrl: draft.photo ?? draft.sourceImageUrl ?? undefined, ...fields,
      });
      toast.success(`${draft.model} added to the library`); onSaved();
    } catch (e) { toast.error(errText(e, "Couldn't save the device")); } finally { setSaving(false); }
  };
  return (
    <Modal title="Add from link" onClose={onClose} wide>
      <div className="flex gap-2 mb-4">
        <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && url.trim()) read(); }} placeholder="Paste a product page's link" aria-label="Product page link" className={inputCls} style={G.input} />
        <button onClick={read} disabled={reading || !url.trim()} className="flex items-center gap-1.5 h-9 px-4 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60 whitespace-nowrap" style={{ background: "var(--color-solid-blue)" }}>{reading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />} {reading ? "Reading…" : "Fill form"}</button>
      </div>
      {draft && <>
        <div className="flex flex-col md:flex-row gap-4">
          <div className="md:w-48 flex-shrink-0 rounded-2xl flex items-center justify-center" style={{ background: PHOTO_BG, minHeight: 160 }}>
            {draft.photoUrl ? <img src={fileHref(draft.photoUrl)} alt={draft.model} className="max-h-52 object-contain p-3" /> : <span className="text-meta font-bold" style={{ color: PHOTO_TEXT }}>No photo</span>}
          </div>
          <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-x-3">
            <Field label="Model"><input value={draft.model ?? ""} onChange={(e) => set("model", e.target.value)} className={inputCls} style={G.input} /></Field>
            <Field label="Manufacturer"><input value={draft.manufacturer ?? ""} onChange={(e) => set("manufacturer", e.target.value)} className={inputCls} style={G.input} /></Field>
            <Field label="Category">
              <select value={draft.category} onChange={(e) => set("category", e.target.value)} className={inputCls} style={selectStyle}>{CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
            </Field>
            <Field label="System">
              <select value={draft.system} onChange={(e) => set("system", e.target.value as SystemType)} className={inputCls} style={selectStyle}>{["VSS", "EAC", "Intercom"].map((s) => <option key={s} value={s}>{s}</option>)}</select>
            </Field>
            <Field label="SKU / part number"><input value={draft.sku ?? ""} onChange={(e) => set("sku", e.target.value)} className={inputCls} style={G.input} /></Field>
            <Field label="Datasheet link"><input value={draft.datasheetUrl ?? ""} onChange={(e) => set("datasheetUrl", e.target.value)} className={inputCls} style={G.input} /></Field>
          </div>
        </div>
        <Field label="Description"><textarea value={draft.description ?? ""} onChange={(e) => set("description", e.target.value)} rows={3} className="w-full rounded-xl px-3 py-2 text-[14px] text-fg focus:outline-none" style={G.input} /></Field>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-x-3">
          {DRAFT_FIELDS.map((f) => <Field key={f.key} label={f.label}><input value={(draft[f.key] as string | undefined) ?? ""} onChange={(e) => set(f.key, e.target.value)} className={inputCls} style={G.input} /></Field>)}
        </div>
        <p className="text-muted text-meta">From {draft.supplierName ?? new URL(draft.sourceUrl ?? url).hostname} · {draft.specs?.length ?? 0} specs read from the page{draft.photo ? " · photo copied" : ""}.</p>
        <SourceLinks sourceUrl={draft.sourceUrl} datasheetUrl={draft.datasheetUrl || null} />
        <SpecList specs={draft.specs} />
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="h-9 px-4 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer min-h-[44px]" style={G.btn}>Cancel</button>
          <button onClick={save} disabled={saving || !draft.model?.trim()} className="h-9 px-4 rounded-xl text-on-solid text-body font-extrabold cursor-pointer disabled:opacity-60 min-h-[44px]" style={{ background: "var(--color-solid-blue)" }}>{saving ? "Saving…" : "Save to library"}</button>
        </div>
      </>}
    </Modal>
  );
}
