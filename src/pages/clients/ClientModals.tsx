import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { motion } from "motion/react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { API, ApiError } from "../../api";
import { G } from "../../lib/constants";
import { clientLabel, clientMatches } from "../../lib/utils";
import type { ClientMergePreview, ClientSummary } from "../../types";

export const apiErrorText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;

export const inputCls = "w-full h-9 rounded-xl px-3 text-[14px] text-white placeholder:text-[#484f58] focus:outline-none";
const labelCls = "block text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest mb-1";

export function Modal({ title, onClose, children, width = 480 }: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(8px)" }} />
      <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", damping: 26, stiffness: 360 }} onClick={(e) => e.stopPropagation()} className="relative z-10 w-full max-h-[90vh] overflow-y-auto rounded-2xl p-5" style={{ ...G.liquidGlass, maxWidth: width, background: "rgba(7,12,26,0.94)" }}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-white text-[16px] font-extrabold">{title}</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"><X className="w-4 h-4 text-[#8b949e]" /></button>
        </div>
        {children}
      </motion.div>
    </div>
  );
}

// Add client: name, short code, a first contact and a first site.
export function AddClientModal({ onClose, onAdded }: { onClose: () => void; onAdded: (c: ClientSummary) => void }) {
  const [f, setF] = useState({ name: "", code: "", contactName: "", contactTitle: "", contactEmail: "", contactPhone: "", siteName: "", siteAddress: "" });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === "code" ? e.target.value.toUpperCase() : e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.name.trim() || saving) return;
    setSaving(true);
    try {
      const c = await API.clients.create({
        name: f.name.trim(),
        code: f.code.trim() || undefined,
        contacts: f.contactName.trim() ? [{ name: f.contactName.trim(), title: f.contactTitle.trim(), email: f.contactEmail.trim(), phone: f.contactPhone.trim() }] : [],
        site: f.siteName.trim() ? { name: f.siteName.trim(), address: f.siteAddress.trim() } : undefined,
      });
      toast.success("Client added");
      onAdded(c);
    } catch (err) { toast.error(apiErrorText(err, "Failed to add client")); setSaving(false); }
  };
  const field = (k: keyof typeof f, label: string, placeholder = "", type = "text") => (
    <div><label className={labelCls}>{label}</label><input type={type} value={f[k]} onChange={set(k)} placeholder={placeholder} className={inputCls} style={G.input} /></div>
  );
  return (
    <Modal title="Add client" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-[1fr_120px] gap-3">{field("name", "Name *", "e.g. Kingston Wharves Limited")}{field("code", "Code", "e.g. KWL")}</div>
        <div>
          <p className="text-white text-[13px] font-extrabold mb-2">First contact</p>
          <div className="grid grid-cols-2 gap-2">{field("contactName", "Name")}{field("contactTitle", "Title")}{field("contactEmail", "Email", "", "email")}{field("contactPhone", "Phone")}</div>
        </div>
        <div>
          <p className="text-white text-[13px] font-extrabold mb-2">First site</p>
          <div className="grid grid-cols-2 gap-2">{field("siteName", "Site name", "e.g. Head Office")}{field("siteAddress", "Address")}</div>
        </div>
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
          <button type="submit" disabled={!f.name.trim() || saving} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#3b82f6" }}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Add client</button>
        </div>
      </form>
    </Modal>
  );
}

// Merge: pick the duplicate to fold into this client, see what will move, then confirm.
export function MergeClientModal({ client, onClose, onMerged }: { client: ClientSummary; onClose: () => void; onMerged: () => void }) {
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [q, setQ] = useState("");
  const [fromId, setFromId] = useState<string | null>(null);
  const [preview, setPreview] = useState<ClientMergePreview | null>(null);
  const [merging, setMerging] = useState(false);
  useEffect(() => { API.clients.list({ archived: true }).then((l) => setClients(l.filter((c) => c.id !== client.id))).catch(() => toast.error("Failed to load clients")); }, [client.id]);
  useEffect(() => {
    setPreview(null);
    if (!fromId) return;
    API.clients.mergePreview(client.id, fromId).then(setPreview).catch((err) => toast.error(apiErrorText(err, "Failed to preview merge")));
  }, [client.id, fromId]);
  const matches = useMemo(() => clients.filter((c) => clientMatches(c, q)).slice(0, 30), [clients, q]);

  const merge = async () => {
    if (!fromId || merging) return;
    setMerging(true);
    try { const r = await API.clients.merge(client.id, fromId); toast.success(`Merged: ${r.movedProjects} project${r.movedProjects === 1 ? "" : "s"} moved`); onMerged(); }
    catch (err) { toast.error(apiErrorText(err, "Failed to merge clients")); setMerging(false); }
  };

  return (
    <Modal title={`Merge into ${clientLabel(client)}`} onClose={onClose} width={520}>
      {!preview ? (
        <div className="space-y-2">
          <p className="text-[#8b949e] text-[13px]">Pick the duplicate client to fold into this one.</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or code" className={inputCls} style={G.input} autoFocus />
          <div className="max-h-72 overflow-y-auto rounded-xl" style={G.subtle}>
            {matches.length === 0 ? <p className="text-[#8b949e] text-[13px] p-3">No other clients</p> : matches.map((c) => (
              <button key={c.id} onClick={() => setFromId(c.id)} className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-white/[0.05] cursor-pointer" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span className="text-white text-[13px] font-bold truncate">{clientLabel(c)}{c.archived && <span className="text-[#8b949e] font-normal"> · archived</span>}</span>
                <span className="text-[#8b949e] text-[12px] flex-shrink-0">{c.projectCount} project{c.projectCount === 1 ? "" : "s"}</span>
              </button>
            ))}
          </div>
          {fromId && <p className="text-[#8b949e] text-[12px] flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Checking what will move…</p>}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl p-3 flex gap-2" style={{ background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.25)" }}>
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <p className="text-amber-200 text-[13px]"><b>{clientLabel(preview.from)}</b> will be deleted and everything below moves to <b>{clientLabel(client)}</b>. This can't be undone.</p>
          </div>
          <MoveList title="Projects" items={preview.projects.map((p) => p.name)} />
          <MoveList title="Sites" items={preview.sites.map((s) => (s.mergesInto ? `${s.name} → joins ${s.mergesInto}` : s.name))} />
          <MoveList title="Contacts" items={preview.contacts} />
          <div className="flex gap-2 pt-1">
            <button onClick={() => { setFromId(null); setPreview(null); }} className="flex-1 h-10 rounded-xl text-[#8b949e] text-[14px] font-bold cursor-pointer" style={G.btn}>Back</button>
            <button onClick={merge} disabled={merging} className="flex-1 h-10 rounded-xl text-white text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "#f43f5e" }}>{merging && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Merge</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function MoveList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest mb-1">{title} ({items.length})</p>
      {items.length === 0 ? <p className="text-[#484f58] text-[13px]">None</p> : <ul className="text-white text-[13px] space-y-0.5 max-h-32 overflow-y-auto">{items.map((t, i) => <li key={i}>· {t}</li>)}</ul>}
    </div>
  );
}
