import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { API, fileHref } from "../../api";
import { G } from "../../lib/constants";
import type { PhotoCutout } from "../../types";
import { photoTile } from "./DeviceImage";

// EEST-068: Check cut-outs. Each library device's original photo beside its cut-out, with Keep cut-out /
// Use original; photos whose original was kept say why. An admin's choice is kept through syncs.
type Filter = "check" | "cut" | "kept" | "all";
const FILTERS: [Filter, string][] = [["check", "Not checked"], ["cut", "Cut out"], ["kept", "Kept original"], ["all", "All"]];

export function CutoutReview({ onChanged }: { onChanged: () => void }) {
  const [rows, setRows] = useState<PhotoCutout[] | null>(null);
  const [filter, setFilter] = useState<Filter>("check");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => { API.devices.cutouts().then(setRows).catch(() => { setRows([]); toast.error("Couldn't load the cut-outs"); }); }, []);
  useEffect(load, [load]);
  const choose = async (r: PhotoCutout, original: boolean) => {
    setBusy(r.id);
    try { await API.devices.photo(r.id, original); toast.success(original ? "Using the original photo" : "Keeping the cut-out"); load(); onChanged(); }
    catch { toast.error("Couldn't change the photo"); } finally { setBusy(null); }
  };
  if (!rows) return <p className="text-muted text-body">Loading…</p>;
  const shown = rows.filter((r) => filter === "all" || (filter === "check" ? r.status === "cut" && !r.reviewed : r.status === filter));
  const count = (f: Filter) => rows.filter((r) => f === "all" || (f === "check" ? r.status === "cut" && !r.reviewed : r.status === f)).length;
  const pane = (label: string, url: string | null, tile: boolean, note?: string) => (
    <figure className="flex-1 min-w-[120px]">
      <figcaption className="text-muted text-label font-extrabold uppercase tracking-widest mb-1">{label}</figcaption>
      <div className="h-40 rounded-xl flex items-center justify-center overflow-hidden" style={tile ? { background: "var(--photo-tile)" } : G.subtle}>
        {url ? <img src={fileHref(url)} alt={label} className="max-w-full max-h-full object-contain p-2" style={tile ? photoTile(".cutv2.png") : undefined} /> : <span className="text-muted text-meta px-3 text-center">{note}</span>}
      </div>
    </figure>
  );
  return (
    <div>
      <p className="text-muted text-body mb-3">Each photo's plain background is taken out only when the cut is clean; otherwise the original is kept. Check a cut-out against its original and keep whichever looks right.</p>
      <div role="tablist" className="flex gap-1.5 mb-4 flex-wrap">
        {FILTERS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={filter === id} onClick={() => setFilter(id)} className="h-8 px-3 rounded-xl text-body font-bold cursor-pointer whitespace-nowrap"
            style={filter === id ? { background: "rgba(59,130,246,0.15)", color: "var(--color-c-blue-400)", border: "1px solid rgba(59,130,246,0.35)" } : { ...G.btn, color: "var(--color-muted)" }}>{label} ({count(id)})</button>
        ))}
      </div>
      {shown.length === 0 ? <p className="text-muted text-body">Nothing here.</p> : (
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))" }}>
          {shown.map((r) => (
            <div key={r.id} className="rounded-2xl p-3" style={G.card}>
              <p className="text-muted text-meta font-bold">{r.manufacturer}</p>
              <p className="text-ink text-body font-extrabold truncate" title={r.model}>{r.model}</p>
              <div className="flex gap-2 mt-2">
                {pane("Before", r.originalUrl, false)}
                {pane("After", r.cutUrl, true, r.status === "kept" ? "Original kept" : "Not checked yet")}
              </div>
              {r.status === "kept" && <p className="text-fg text-meta mt-2">Kept original: {r.reason}</p>}
              {r.status === "cut" && (
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <span className="text-muted text-meta flex-1">{r.usingOriginal ? "Showing the original" : "Showing the cut-out"}{r.reviewed ? " · checked" : ""}</span>
                  <button disabled={busy === r.id} aria-pressed={!r.usingOriginal && r.reviewed} onClick={() => choose(r, false)} className="h-8 px-3 rounded-xl text-on-solid text-meta font-extrabold cursor-pointer disabled:opacity-60" style={{ background: "var(--color-solid-blue)" }}>Keep cut-out</button>
                  <button disabled={busy === r.id} aria-pressed={r.usingOriginal} onClick={() => choose(r, true)} className="h-8 px-3 rounded-xl text-fg text-meta font-bold cursor-pointer disabled:opacity-60" style={G.btn}>Use original</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
