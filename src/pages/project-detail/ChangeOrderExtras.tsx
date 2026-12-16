import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FileText, Loader2, Package, Trash2, Upload } from "lucide-react";
import { clsx } from "clsx";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { fmtDateFull } from "../../lib/utils";
import { goTo } from "../../lib/router";
import type { ChangeOrder, ChangeOrderDocument } from "../../types";

// A change order's documents, "Show cost to client" and follow-through (EEST-020). Admins and techs
// add files; admins share them with the client (CAMS), mark "Has prices: admins only" (techs never
// see those) and remove them. After approval, admins choose Create order; what came from the change
// order is listed on it.

const usd = (n: number) => `US$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const clientCostLabel = (n: number) => (n > 0 ? `Adds ${usd(n)}` : n < 0 ? `Reduces by ${usd(n)}` : "No change in cost");

export function ChangeOrderExtras({ co, projectId, tech, onChanged, onCreateOrder }: { co: ChangeOrder; projectId: string; tech: boolean; onChanged: (co: ChangeOrder) => void; onCreateOrder: (co: ChangeOrder) => void }) {
  const [docs, setDocs] = useState<ChangeOrderDocument[] | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { API.changeOrders.documents(projectId, co.id).then(setDocs).catch(() => setDocs([])); }, [projectId, co.id]);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try { const added = await API.changeOrders.uploadDocuments(projectId, co.id, files); setDocs((p) => [...added, ...(p ?? [])]); toast.success(files.length === 1 ? `${files[0].name} added` : `${files.length} files added`); }
    catch { toast.error("Couldn't add the files"); }
    finally { setBusy(false); }
  };
  const setDoc = async (d: ChangeOrderDocument, patch: Partial<Pick<ChangeOrderDocument, "sharedWithClient" | "hasPrices">>) => {
    try { const u = await API.changeOrders.updateDocument(projectId, co.id, d.id, patch); setDocs((p) => (p ?? []).map((x) => (x.id === d.id ? u : x))); }
    catch { toast.error("Couldn't save that"); }
  };
  const remove = async (d: ChangeOrderDocument) => {
    try { await API.changeOrders.deleteDocument(projectId, co.id, d.id); setDocs((p) => (p ?? []).filter((x) => x.id !== d.id)); }
    catch { toast.error("Couldn't remove it"); }
  };
  const setShowCost = async (on: boolean) => {
    try { onChanged(await API.changeOrders.update(projectId, co.id, { showCostToClient: on })); toast.success(on ? "The client will see the cost of this change order" : "The cost is hidden from the client"); }
    catch { toast.error("Couldn't save that"); }
  };
  const decided = co.status === "approved" || co.status === "rejected";
  return (
    <div className={clsx("mt-3 pt-3 space-y-2 rounded-lg transition-colors", drag && "ring-2 ring-blue-500/60")} style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); upload(Array.from(e.dataTransfer.files)); }}>
      {!tech && (
        <div className="flex items-center gap-3 flex-wrap text-meta">
          <label className="flex items-center gap-1.5 text-[#c9d1d9] cursor-pointer" title="Off: CAMS shows no amount, as for every other change order. On: the client sees the cost of this change order only, next to Approve and Decline.">
            <input type="checkbox" checked={!!co.showCostToClient} onChange={(e) => setShowCost(e.target.checked)} className="accent-blue-500 cursor-pointer" /> Show cost to client{co.showCostToClient ? ` (${clientCostLabel(co.costImpact)})` : ""}
          </label>
          {decided && co.clientSaw !== undefined && <span className="text-[#8b949e]">Client saw: {co.clientSaw === null ? "no amount (not shown)" : clientCostLabel(co.clientSaw)}</span>}
        </div>
      )}
      {(co.orders ?? []).length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-meta">
          <span className="text-[#8b949e]">From this change order:</span>
          {co.orders!.map((o) => <button key={o.id} onClick={() => goTo(`/procurement/${o.id}`)} className="text-blue-300 font-bold cursor-pointer hover:underline flex items-center gap-1"><Package className="w-3 h-3" />{o.poNumber ? `${o.poNumber} created` : `Order created${o.supplier ? ` (${o.supplier})` : ""}`}</button>)}
        </div>
      )}
      {!tech && co.status === "approved" && (
        <div className="flex items-center gap-2">
          <button onClick={() => onCreateOrder(co)} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer flex items-center gap-1" style={G.btn}><Package className="w-3 h-3" /> Create order</button>
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-[#8b949e] text-label font-extrabold uppercase">Documents</span>
        <button onClick={() => fileRef.current?.click()} className="h-7 px-2.5 rounded-lg text-white text-meta font-bold cursor-pointer flex items-center gap-1" style={G.btn}>{busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />} Add files</button>
      </div>
      <input ref={fileRef} type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.heic,.doc,.docx,.xls,.xlsx,.csv" className="hidden" onChange={(e) => { upload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      {docs === null ? null : docs.length === 0 ? <p className="text-[#8b949e] text-meta">Drop files here: the revised quote, drawings, site photos, the client's PO.</p> : (
        <div className="space-y-1">
          {docs.map((d) => (
            <div key={d.id} className="flex items-center gap-2 text-body flex-wrap">
              <FileText className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
              <a href={d.fileUrl} target="_blank" rel="noreferrer" className="truncate max-w-[260px] text-[#c9d1d9] hover:text-white hover:underline">{d.filename}</a>
              <span className="text-[#8b949e] text-meta">{d.uploadedBy ? `${d.uploadedBy} · ` : ""}{fmtDateFull(d.createdAt)}</span>
              {!tech && (
                <span className="ml-auto flex items-center gap-3 text-meta">
                  <label className="flex items-center gap-1 text-[#c9d1d9] cursor-pointer" title="The client sees it on this change order in CAMS"><input type="checkbox" checked={d.sharedWithClient} onChange={(e) => setDoc(d, { sharedWithClient: e.target.checked })} className="accent-blue-500 cursor-pointer" /> Share with client</label>
                  <label className="flex items-center gap-1 text-[#c9d1d9] cursor-pointer" title="Techs never see files with prices"><input type="checkbox" checked={d.hasPrices} onChange={(e) => setDoc(d, { hasPrices: e.target.checked })} className="accent-amber-500 cursor-pointer" /> Has prices: admins only</label>
                  <button onClick={() => remove(d)} className="w-6 h-6 rounded-lg flex items-center justify-center hover:bg-rose-500/10 cursor-pointer" aria-label="Remove document"><Trash2 className="w-3 h-3 text-rose-400" /></button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
