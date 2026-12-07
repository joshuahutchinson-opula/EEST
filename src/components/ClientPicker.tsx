import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, Plus } from "lucide-react";
import { API } from "../api";
import { G } from "../lib/constants";
import { clientLabel, clientMatches } from "../lib/utils";
import type { ClientContact, ClientSummary } from "../types";

// Searchable client picker backed by /clients (archived clients left out), matching name or code, with "+ New client" for a name that isn't on the
// list yet (the server creates the record when the project is saved). A typed name that matches
// no record still works, so old free-text projects keep their client.
export function ClientPicker({ value, onPick, className, style, placeholder = "Search or add a client" }: {
  value: string;
  onPick: (name: string, client: ClientSummary | null) => void;
  className?: string;
  style?: React.CSSProperties;
  placeholder?: string;
}) {
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { API.clients.list().then(setClients).catch(() => setClients([])); }, []);
  useEffect(() => { setQuery(value); }, [value]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => clients.filter((c) => clientMatches(c, q)).slice(0, 50), [clients, q]);
  const exactOf = (text: string) => { const t = text.trim().toLowerCase(); return clients.find((c) => c.name.trim().toLowerCase() === t || (!!c.code && c.code.toLowerCase() === t)) || null; };
  const exact = exactOf(query);

  const pick = (name: string, client: ClientSummary | null) => { setQuery(name); setOpen(false); onPick(name, client); };

  return (
    <div ref={box} className="relative">
      <input
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); const hit = exactOf(e.target.value); onPick(hit ? hit.name : e.target.value, hit); }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        className={className}
        style={style}
        autoComplete="off"
      />
      {open && (matches.length > 0 || (q && !exact)) && (
        <div className="absolute left-0 right-0 top-full mt-1 z-[500] max-h-56 overflow-y-auto rounded-xl p-1" style={G.liquidGlass}>
          {matches.map((c) => (
            <button key={c.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c.name, c)} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-white/[0.06] cursor-pointer">
              <Building2 className="w-3 h-3 text-blue-400 flex-shrink-0" />
              <span className="flex-1 min-w-0 text-white text-[13px] font-bold truncate">{clientLabel(c)}</span>
              {c.sites.length > 0 && <span className="text-[#8b949e] text-[11px]">{c.sites.length} site{c.sites.length === 1 ? "" : "s"}</span>}
            </button>
          ))}
          {q && !exact && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(query.trim(), null)} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-white/[0.06] cursor-pointer">
              <Plus className="w-3 h-3 text-emerald-400 flex-shrink-0" /><span className="text-emerald-400 text-[13px] font-bold truncate">New client "{query.trim()}"</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// The picked client's contacts, each with a checkbox to add it to the project.
export function ClientContactsOffer({ contacts, existing, onAdd }: { contacts: ClientContact[]; existing: { name: string }[]; onAdd: (c: ClientContact) => void }) {
  const available = contacts.filter((c) => !existing.some((e) => e.name.trim().toLowerCase() === c.name.trim().toLowerCase()));
  if (available.length === 0) return null;
  return (
    <div className="rounded-xl p-2.5 space-y-1" style={G.subtle}>
      <p className="text-[#8b949e] text-[11px] font-extrabold uppercase tracking-widest">Client contacts</p>
      {available.map((c) => (
        <button key={c.name} type="button" onClick={() => onAdd(c)} className="w-full flex items-center gap-2 text-left px-1.5 py-1 rounded-lg hover:bg-white/[0.05] cursor-pointer">
          <Plus className="w-3 h-3 text-blue-400 flex-shrink-0" />
          <span className="text-white text-[13px] font-bold">{c.name}</span>
          <span className="text-[#8b949e] text-[12px] truncate">{[c.title, c.email, c.phone].filter(Boolean).join(" · ")}</span>
        </button>
      ))}
    </div>
  );
}
