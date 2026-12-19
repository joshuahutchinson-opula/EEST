import { useState } from "react";
import { G } from "../../lib/constants";
import { memberOf } from "./taskPlanUtils";
import { solidFill } from "../../lib/contrast";

// Small pieces shared by the planner, the details panel and My Tasks (EEST-019).

export function Avatars({ names, size = 18 }: { names: string[]; size?: number }) {
  return (
    <span className="flex items-center -space-x-1">
      {names.slice(0, 4).map((n) => {
        const m = memberOf(n);
        return <span key={n} title={n} className="rounded-full flex items-center justify-center font-extrabold text-on-solid ring-1 ring-canvas" style={{ width: size, height: size, fontSize: size * 0.48, background: solidFill(m?.color ?? "#475569") }}>{m?.initials ?? n.slice(0, 2).toUpperCase()}</span>;
      })}
      {names.length > 4 && <span className="text-meta text-muted pl-1.5">+{names.length - 4}</span>}
    </span>
  );
}

// Simple rich text for notes: **bold**, *italic* and "- " bullets, kept as readable plain text (the
// same notes show in emails and the contractor portal).
export function RichText({ text }: { text: string }) {
  const inline = (s: string, k: string) => s.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={`${k}-${i}`}>{part.slice(2, -2)}</strong>
      : part.startsWith("*") && part.endsWith("*") && part.length > 2 ? <em key={`${k}-${i}`}>{part.slice(1, -1)}</em> : part);
  const lines = text.split("\n");
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = (k: number) => { if (bullets.length) { out.push(<ul key={`u${k}`} className="list-disc pl-5">{bullets.map((b, i) => <li key={i}>{inline(b, `b${k}-${i}`)}</li>)}</ul>); bullets = []; } };
  lines.forEach((l, i) => {
    if (/^\s*[-•]\s+/.test(l)) bullets.push(l.replace(/^\s*[-•]\s+/, ""));
    else { flush(i); out.push(<p key={i} className="min-h-[1em]">{inline(l, `l${i}`)}</p>); }
  });
  flush(lines.length);
  return <div className="text-body text-fg space-y-0.5 break-words">{out}</div>;
}

// Completing a CAMS service request task asks for closing notes, which go to CAMS with the close.
export function ClosingNotesDialog({ srCode, onCancel, onComplete }: { srCode?: string | null; onCancel: () => void; onComplete: (notes: string) => void }) {
  const [notes, setNotes] = useState("");
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onCancel}>
      <div className="w-full max-w-md rounded-2xl p-4 space-y-3" style={{ ...G.card, background: "var(--color-surface)" }} onClick={(e) => e.stopPropagation()}>
        <p className="text-ink font-bold text-[15px]">Complete and close {srCode || "the request"} in CAMS</p>
        <p className="text-muted text-meta">CAMS marks the request Resolved with your name and these notes, and emails the client as usual.</p>
        <textarea autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What was done (optional)" rows={3} className="w-full rounded-lg px-2.5 py-2 text-body text-fg resize-none focus:outline-none" style={G.input} />
        <div className="flex justify-end gap-2">
          <button onClick={onCancel} className="h-8 px-3 rounded-lg text-meta font-bold cursor-pointer text-fg" style={G.btn}>Cancel</button>
          <button onClick={() => onComplete(notes)} className="h-8 px-3 rounded-lg text-meta font-extrabold text-on-solid cursor-pointer" style={{ background: "var(--color-solid-emerald)" }}>Complete</button>
        </div>
      </div>
    </div>
  );
}

