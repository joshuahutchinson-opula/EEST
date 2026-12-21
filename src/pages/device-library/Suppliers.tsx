import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { ExternalLink, Loader2, Pencil, Plus, RefreshCw, X } from "lucide-react";
import { API, ApiError, fileHref } from "../../api";
import { G } from "../../lib/constants";
import { CAT_COLOR_DS } from "./shared";
import { PHOTO_TILE } from "./DeviceImage";
import type { DeviceSupplier, SupplierMethod, SupplierProduct } from "../../types";

// EEST-058: the Device Library's suppliers (admins only): the Suppliers list with Sync now,
// "New from suppliers" (Add, Add all, Ignore). Suppliers are Monthly sync or Off.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : null) || fallback;
export const shortDate = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const METHOD_LABEL: Record<SupplierMethod, string> = { sync: "Monthly sync", off: "Off" };
const RED = "var(--color-c-red-400)";
const AMBER = "var(--color-c-amber-400)";
const GREEN = "var(--color-c-emerald-400)";
const BLUE = "var(--color-c-blue-400)";
// EEST-069: the same backdrop as the library's photo tiles; photos are multiplied onto it.
const PHOTO_BG = PHOTO_TILE.background as string;
const PHOTO_TEXT = "var(--photo-tile-text)";
const PHOTO_IMG: React.CSSProperties = { mixBlendMode: "multiply" };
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
// How long a sync took: "40 s", "2 min".
const took = (ms: number | null) => (ms == null ? "" : ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
function syncStatus(s: DeviceSupplier): { text: string; color?: string } {
  if (s.method === "off") return { text: "Off" };
  if (s.syncing) return { text: s.progress?.total ? `Syncing · ${s.progress.done} of ${s.progress.total}` : "Syncing · reading the site's lists", color: BLUE };
  if (s.queued) return { text: "Queued", color: BLUE };
  const next = s.nextSyncAt ? ` · Next sync ${shortDate(s.nextSyncAt)}` : "";
  if (!s.lastSyncAt) return { text: `Not synced yet${next}` };
  const t = took(s.lastSyncMs);
  if (s.lastSyncOk === false) return { text: `Failed: ${s.lastSyncError || "unknown reason"}${t ? ` (after ${t})` : ""} · ${shortDate(s.lastSyncAt)}${next}`, color: RED };
  const m = s.lastSyncSummary;
  return { text: `${t ? `Done · ${t} · ` : ""}Last synced ${shortDate(s.lastSyncAt)}${m ? ` · ${m.found ?? 0} models, ${m.photos ?? 0} photos` : ""}${next}`, color: GREEN };
}

export function SuppliersPanel({ onChanged }: { onChanged: () => void }) {
  const [suppliers, setSuppliers] = useState<DeviceSupplier[]>([]);
  const [readers, setReaders] = useState<string[]>([]);
  const [editing, setEditing] = useState<DeviceSupplier | "new" | null>(null);
  const load = useCallback(async () => { try { const r = await API.deviceSuppliers.list(); setSuppliers(r.suppliers); setReaders(r.readers); } catch (e) { toast.error(errText(e, "Couldn't load suppliers")); } }, []);
  useEffect(() => { load(); }, [load]);
  // While any supplier syncs or waits, check every few seconds; then refresh the library once.
  const anySyncing = suppliers.some((s) => s.syncing || s.queued);
  useEffect(() => {
    if (!anySyncing) return;
    const t = setInterval(load, 3000);
    return () => { clearInterval(t); onChanged(); };
  }, [anySyncing, load, onChanged]);

  const syncNow = async (s: DeviceSupplier) => {
    try { await API.deviceSuppliers.sync(s.id); toast.success(`Syncing ${s.name}…`); load(); } catch (e) { toast.error(errText(e, "Couldn't start the sync")); }
  };
  const syncAll = async () => {
    try {
      const r = await API.deviceSuppliers.syncAll();
      toast.success(r.queued ? `Syncing ${r.queued} suppliers, up to 6 at a time` : "Every supplier is already syncing");
      load();
    } catch (e) { toast.error(errText(e, "Couldn't start the syncs")); }
  };

  return (
    <div>
      {editing && <SupplierForm supplier={editing === "new" ? null : editing} readers={readers} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      <div className="flex items-center justify-between mb-3">
        <p className="text-muted text-body">Monthly syncs read each supplier's product pages, up to 6 suppliers at once. New models wait in "New from suppliers" for an admin.</p>
        <div className="flex items-center gap-1.5">
          <button onClick={syncAll} disabled={!suppliers.some((s) => s.method === "sync" && !s.syncing && !s.queued)} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-default" style={G.btn}><RefreshCw className="w-3.5 h-3.5" /> Sync all</button>
          <button onClick={() => setEditing("new")} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer whitespace-nowrap" style={G.btn}><Plus className="w-3.5 h-3.5" /> Add supplier</button>
        </div>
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
                {s.method === "sync" && <button onClick={() => syncNow(s)} disabled={s.syncing || s.queued} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-muted text-body font-bold hover:text-ink cursor-pointer disabled:opacity-60 disabled:cursor-default" style={G.btn}>{s.syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} {s.syncing ? "Syncing…" : s.queued ? "Queued" : "Sync now"}</button>}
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
  const [method, setMethod] = useState<SupplierMethod>(supplier?.method ?? "sync");
  const [needsBrowser, setNeedsBrowser] = useState(supplier?.needsBrowser ?? false);
  const [reader, setReader] = useState(supplier?.reader ?? "generic");
  const [pages, setPages] = useState((supplier?.pages ?? []).join("\n"));
  const [categories, setCategories] = useState((supplier?.categories ?? []).join("\n"));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const data = { name, website, method, reader, needsBrowser, pages: pages.split("\n").map((p) => p.trim()).filter(Boolean), categories: categories.split("\n").map((c) => c.trim()).filter(Boolean) };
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
        <label className="flex items-center gap-2 mb-3 text-fg text-body cursor-pointer">
          <input type="checkbox" checked={needsBrowser} onChange={(e) => setNeedsBrowser(e.target.checked)} className="w-4 h-4" />
          Needs a browser (the site is built by JavaScript)
        </label>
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
                    {p.imageUrl ? <img src={fileHref(p.imageUrl)} alt={p.model} className="w-full h-full object-contain p-2" style={PHOTO_IMG} /> : <span className="text-meta font-bold" style={{ color: PHOTO_TEXT }}>No photo</span>}
                    <span className="absolute top-2 left-2 inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(15,23,42,0.85)", color: "var(--color-on-solid)" }}>{cc.label}</span>
                  </button>
                  <div className="p-3 flex-1 flex flex-col">
                    <p className="text-muted text-meta font-bold truncate">{p.manufacturer}{p.supplierCategory ? ` · ${p.supplierCategory}` : ""}</p>
                    <button onClick={() => setOpen(p)} className="text-left text-ink text-[14px] font-extrabold mt-0.5 hover:underline cursor-pointer break-words">{p.model}</button>
                    {p.name && p.name !== p.model && <p className="text-muted text-meta line-clamp-2">{p.name}</p>}
                    {p.specsNote ? <div className="mt-1"><SpecsNotFoundBadge note={p.specsNote} /></div>
                      : <p className="text-muted text-meta mt-1">{p.specs.length} specs{p.datasheetUrl ? " · datasheet" : ""}{p.importSource === "web" ? " · from the web" : ""}</p>}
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
          {p.imageUrl ? <img src={fileHref(p.imageUrl)} alt={p.model} className="max-h-60 object-contain p-3" style={PHOTO_IMG} /> : <span className="text-meta font-bold" style={{ color: PHOTO_TEXT }}>No photo</span>}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-muted text-body font-bold">{p.manufacturer}{p.supplierCategory ? ` · ${p.supplierCategory}` : ""}{p.partNumber ? ` · ${p.partNumber}` : ""}</p>
          {p.name && p.name !== p.model && <p className="text-ink text-[15px] font-bold">{p.name}</p>}
          {p.possiblyDiscontinued && <div className="mt-1"><PossiblyDiscontinuedBadge /></div>}
          {p.description && <p className="text-fg text-body mt-2">{p.description}</p>}
          {p.importSource === "web" ? <WebImportLinks p={p} /> : <SourceLinks sourceUrl={p.sourceUrl} datasheetUrl={p.datasheetUrl} />}
          {p.imageUrl && p.photoSource === "datasheet" && <p className="text-muted text-meta mt-1">Photo from the datasheet</p>}
          {p.specsNote && <div className="mt-2"><SpecsNotFoundBadge note={p.specsNote} /></div>}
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

function SpecsNotFoundBadge({ note }: { note: string }) {
  return (
    <span className="inline-block px-2 py-0.5 rounded-lg text-label font-extrabold uppercase" style={{ background: "rgba(245,158,11,0.15)", color: AMBER, border: "1px solid rgba(245,158,11,0.35)" }}
      title="No page could confirm this model's specs, so only its name and description were taken.">{note}</span>
  );
}

// A model imported from the web: the page its specs came from, the maker's own page, and the photo's page.
function WebImportLinks({ p }: { p: SupplierProduct }) {
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline" style={{ color: BLUE }}><ExternalLink className="w-3.5 h-3.5" /> {text}</a>
  );
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-body font-bold">
        {p.sourceUrl && link(p.sourceUrl, `Specs from ${host(p.sourceUrl)}`)}
        {p.officialUrl && link(p.officialUrl, `${p.manufacturer} page`)}
        {p.imageUrl && p.photoPageUrl && p.photoPageUrl !== p.sourceUrl && link(p.photoPageUrl, `Photo from ${host(p.photoPageUrl)}`)}
      </div>
      <p className="text-muted text-meta mt-1">Imported from the web, not read from {p.manufacturer}'s site.</p>
    </div>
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
