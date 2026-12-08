import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Paperclip, Plus, Trash2, Upload, UserCheck } from "lucide-react";
import { API, fileHref } from "../../api";
import { EmptyState } from "../../components/EmptyState";
import { Skeleton } from "../../components/Skeleton";
import { G } from "../../lib/constants";
import { isTechRole, useRole } from "../../lib/contexts";
import type { ContractorCompany, Subcontractor } from "../../types";

export function SubcontractorTab({ projectId }: { projectId: string }) {
  const tech = isTechRole(useRole());
  const [subs, setSubs] = useState<Subcontractor[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [trade, setTrade] = useState("");
  const [email, setEmail] = useState("");
  const [showDocs, setShowDocs] = useState<string | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState<string | null>(null);
  const [companies, setCompanies] = useState<ContractorCompany[]>([]);
  const [companyId, setCompanyId] = useState("");

  useEffect(() => { API.subcontractors.list(projectId).then(setSubs).catch(() => setSubs([])).finally(() => setLoading(false)); }, [projectId]);
  useEffect(() => { if (!tech) API.externalAccess.contractors().then((c) => setCompanies(c.filter((x) => !x.archived))).catch(() => setCompanies([])); }, [tech]);

  const handleAdd = async () => {
    if (!name.trim()) return;
    try { const created = await API.subcontractors.add(projectId, { name: name.trim(), trade: trade.trim(), email: email.trim(), contractorCompanyId: companyId || undefined }); setSubs(prev => [...prev, { ...created, contractorCompanyName: companies.find((c) => c.id === companyId)?.name ?? null }]); setName(""); setTrade(""); setEmail(""); setCompanyId(""); setShowAdd(false); toast.success("Subcontractor added"); } catch { toast.error("Failed to add"); }
  };

  const handleDelete = async (subId: string) => { API.subcontractors.delete(subId).then(() => { setSubs(prev => prev.filter(x => x.id !== subId)); toast.success("Removed"); }).catch(() => toast.error("Failed to delete")); };

  // Which contractor company this is (admin): its portal users then see this project (F25).
  const setCompany = async (sub: Subcontractor, companyId: string) => {
    try {
      const r = await API.subcontractors.setCompany(sub.id, companyId || null);
      setSubs((prev) => prev.map((x) => (x.id === sub.id ? { ...x, contractorCompanyId: r.contractorCompanyId, contractorCompanyName: r.contractorCompanyName } : x)));
      toast.success(companyId ? `Linked to ${r.contractorCompanyName}` : "Unlinked");
    } catch { toast.error("Failed to save"); }
  };

  const handleDocUpload = async (subId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingDoc(subId);
    try {
      const result = await API.documents.upload(projectId, file);
      await API.subcontractors.addDoc(subId, { filename: file.name, fileUrl: result.fileUrl });
      const updated = await API.subcontractors.list(projectId);
      setSubs(updated);
      toast.success("Document uploaded");
    } catch { toast.error("Upload failed"); }
    setUploadingDoc(null);
    e.target.value = "";
  };

  if (loading) return <Skeleton className="h-48 rounded-2xl" />;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between"><p className="text-[#8b949e] text-[13px]">{subs.length} subcontractors</p><button onClick={() => setShowAdd(!showAdd)} className="flex items-center gap-1 h-8 px-3 rounded-xl text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#3b82f6" }}><Plus className="w-3 h-3" /> Add</button></div>
      {showAdd && (
        <div className="rounded-xl p-3 space-y-2" style={G.card}>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Company name" className="w-full h-8 rounded-lg px-2 text-[13px] text-white" style={G.input} />
          <input value={trade} onChange={e => setTrade(e.target.value)} placeholder="Trade (e.g. Electrical)" className="w-full h-8 rounded-lg px-2 text-[13px] text-white" style={G.input} />
          <input value={email} onChange={e => setEmail(e.target.value)} placeholder="Email" className="w-full h-8 rounded-lg px-2 text-[13px] text-white" style={G.input} />
          {!tech && <select value={companyId} onChange={(e) => { setCompanyId(e.target.value); const c = companies.find((x) => x.id === e.target.value); if (c && !name.trim()) setName(c.name); }} className="w-full h-8 rounded-lg px-2 text-[13px]" style={{ ...G.input, background: "#0d1117", color: "#e6edf3" }}><option value="">No portal company</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          <button onClick={handleAdd} className="w-full h-8 rounded-lg text-white text-[13px] font-extrabold cursor-pointer" style={{ background: "#10b981" }}>Save</button>
        </div>
      )}
      {subs.length === 0 && !showAdd ? <EmptyState icon={UserCheck} title="No subcontractors" description="Add subcontractors working on this project." /> : subs.map((sub) => (
        <div key={sub.id} className="rounded-xl p-3" style={G.card}>
          <div className="flex items-center justify-between">
            <div className="flex-1 min-w-0"><p className="text-white text-[14px] font-bold">{sub.name}</p><p className="text-[#8b949e] text-[12px]">{sub.trade}{sub.email ? ` · ${sub.email}` : ""}{sub.contractorCompanyName ? ` · portal: ${sub.contractorCompanyName}` : ""}</p></div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {!tech && <select value={sub.contractorCompanyId || ""} onChange={(e) => setCompany(sub, e.target.value)} title="Contractor company (portal access)" className="h-7 max-w-[180px] rounded-lg px-2 text-[12px] font-bold cursor-pointer" style={{ ...G.btn, background: "#0d1117", color: sub.contractorCompanyId ? "#e6edf3" : "#8b949e" }}><option value="">No portal company</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}{sub.contractorCompanyId && !companies.some((c) => c.id === sub.contractorCompanyId) && <option value={sub.contractorCompanyId}>{sub.contractorCompanyName || "Company"}</option>}</select>}
              <button onClick={() => setShowDocs(showDocs === sub.id ? null : sub.id)} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-white/10" style={G.btn}><Paperclip className="w-3.5 h-3.5 text-[#8b949e]" /></button>
              <button onClick={() => handleDelete(sub.id)} className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-rose-500/10"><Trash2 className="w-3 h-3 text-rose-400" /></button>
            </div>
          </div>
          {showDocs === sub.id && (
            <div className="mt-2 pt-2 space-y-1" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              <div className="flex items-center justify-between">
                <p className="text-[#8b949e] text-[11px] font-extrabold uppercase">Documents</p>
                <label className="text-[12px] text-blue-400 cursor-pointer flex items-center gap-1">{uploadingDoc === sub.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}{uploadingDoc === sub.id ? "Uploading..." : "Upload"}<input type="file" className="hidden" onChange={(e) => handleDocUpload(sub.id, e)} disabled={uploadingDoc === sub.id} /></label>
              </div>
              {sub.documents.length === 0 ? <p className="text-[#8b949e] text-[12px]">No documents</p> : sub.documents.map(doc => (<div key={doc.id} className="flex items-center gap-2"><Paperclip className="w-3 h-3 text-[#8b949e]" /><a href={fileHref(doc.fileUrl)} target="_blank" rel="noopener noreferrer" className="text-white text-[12px] font-bold hover:text-blue-400">{doc.filename}</a></div>))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
