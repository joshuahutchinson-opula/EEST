import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { API } from "../../api";
import { G } from "../../lib/constants";
import type { Lead } from "../../types";

// "Link leads" (adding a client): businesses on deals with no client record. Ticked leads' deals and
// contacts attach to the client once it's added. With no search typed, leads matching the
// client's name are shown.
export function LinkLeadsPicker({ clientName, selected, onChange }: { clientName: string; selected: string[]; onChange: (names: string[]) => void }) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => { API.clients.leads().then(setLeads).catch(() => setLeads([])); }, []);
  const q = (search.trim() || clientName.trim()).toLowerCase();
  const shown = useMemo(() => (leads || []).filter((l) => selected.includes(l.name) || (q ? l.name.toLowerCase().includes(q) : true)), [leads, q, selected]);
  const toggle = (name: string, on: boolean) => onChange(on ? [...selected, name] : selected.filter((n) => n !== name));
  return (
    <div>
      <p className="text-ink text-body font-extrabold mb-1">Link leads</p>
      <p className="text-muted text-meta mb-2">Tick the leads that are this client: their deals and contacts attach to it.</p>
      <div className="flex items-center gap-2 h-9 px-3 rounded-xl mb-2" style={G.input}><Search className="w-3.5 h-3.5 text-muted" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search lead business names" className="flex-1 bg-transparent text-ink text-body focus:outline-none" /></div>
      <div className="rounded-xl max-h-48 overflow-y-auto" style={G.subtle}>
        {leads === null ? <p className="text-muted text-meta p-2.5">Loading leads…</p>
          : shown.length === 0 ? <p className="text-muted text-meta p-2.5">{q ? "No leads match." : "No leads."}</p>
          : shown.map((l) => (
            <label key={l.name} className="flex items-center gap-2 px-2.5 py-1.5 text-body text-fg cursor-pointer hover:bg-ink/[0.04]">
              <input type="checkbox" checked={selected.includes(l.name)} onChange={(e) => toggle(l.name, e.target.checked)} />
              <span className="flex-1 min-w-0 truncate font-bold">{l.name}</span>
              <span className="text-muted text-meta flex-shrink-0">{l.deals.length} deal{l.deals.length === 1 ? "" : "s"}{l.contacts.length ? ` · ${l.contacts.length} contact${l.contacts.length === 1 ? "" : "s"}` : ""}</span>
            </label>
          ))}
      </div>
    </div>
  );
}
