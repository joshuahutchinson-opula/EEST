import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { clsx } from "clsx";
import { KeyRound, Loader2, MailPlus, MapPin, MoreHorizontal, Pencil, Power, RotateCcw, Send, Trash2, X, ShieldOff } from "lucide-react";
import { API } from "../../api";
import { G } from "../../lib/constants";
import { fmtDateFull } from "../../lib/utils";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { CamsPortalInvite, CamsPortalRole, CamsPortalUser } from "../../types";
import { apiErrorText, inputCls, Modal } from "./ClientModals";

// CAMS client portal users, managed here (INT-8). CAMS keeps the accounts, sign-in and passwords;
// every change goes to CAMS straight away and every list is read live from CAMS, so changes made in
// CAMS (a client admin adding a teammate) show here too. Admins only (the server checks).

const labelCls = "block text-muted text-label font-extrabold uppercase tracking-widest mb-1";
const roleLabel = (r: CamsPortalRole) => (r === "client_admin" ? "Client admin" : "Client user");
const personName = (p: { first_name: string | null; last_name: string | null }) => [p.first_name, p.last_name].map((s) => (s || "").trim()).filter(Boolean).join(" ");
const statusCls = (s: string) => (s === "active" ? "bg-emerald-500/15 text-emerald-300" : s === "disabled" ? "bg-rose-500/15 text-rose-300" : "bg-ink/[0.08] text-muted");
const statusLabel = (s: string) => (s === "active" ? "Active" : s === "disabled" ? "Disabled" : "Pending");

export interface InviteDraft { firstName: string; lastName: string; email: string; role: CamsPortalRole; zoneIds: number[] }
export const blankInvite = (role: CamsPortalRole = "client_admin"): InviteDraft => ({ firstName: "", lastName: "", email: "", role, zoneIds: [] });
export const inviteDraftError = (d: InviteDraft) =>
  !d.firstName.trim() || !d.lastName.trim() ? "Enter their first and last name" : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim()) ? "Enter a valid email address" : null;

// Name, email, role and (for a client user) zones. Also used by Add client's "Portal users" step.
export function InviteFields({ value, onChange, zones, roleFixed }: { value: InviteDraft; onChange: (d: InviteDraft) => void; zones?: { id: number; name: string }[]; roleFixed?: boolean }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div><label className={labelCls}>First name *</label><input value={value.firstName} maxLength={80} onChange={(e) => onChange({ ...value, firstName: e.target.value })} className={inputCls} style={G.input} /></div>
        <div><label className={labelCls}>Last name *</label><input value={value.lastName} maxLength={80} onChange={(e) => onChange({ ...value, lastName: e.target.value })} className={inputCls} style={G.input} /></div>
      </div>
      <div><label className={labelCls}>Email *</label><input type="email" value={value.email} onChange={(e) => onChange({ ...value, email: e.target.value })} placeholder="name@client.com" className={inputCls} style={G.input} /></div>
      {!roleFixed && (
        <div>
          <label className={labelCls}>Role</label>
          <div className="flex gap-2">
            {(["client_admin", "client_user"] as const).map((r) => (
              <button key={r} type="button" onClick={() => onChange({ ...value, role: r })} className={clsx("h-8 px-3 rounded-lg text-body font-bold cursor-pointer", value.role === r ? "text-on-solid" : "text-muted")} style={value.role === r ? { background: "var(--color-solid-blue)" } : G.btn}>{roleLabel(r)}</button>
            ))}
          </div>
          <p className="text-muted text-meta mt-1">{value.role === "client_admin" ? "Sees all of the client's sites and manages their own team in CAMS." : "Sees only the sites you pick."}</p>
        </div>
      )}
      {value.role === "client_user" && zones && <ZonePicker zones={zones} value={value.zoneIds} onChange={(zoneIds) => onChange({ ...value, zoneIds })} />}
    </div>
  );
}

function ZonePicker({ zones, value, onChange }: { zones: { id: number; name: string }[]; value: number[]; onChange: (ids: number[]) => void }) {
  return (
    <div>
      <label className={labelCls}>Sites they can see</label>
      {zones.length === 0 ? <p className="text-muted text-meta">This client has no sites in CAMS yet.</p> : (
        <div className="max-h-44 overflow-y-auto rounded-xl p-2 space-y-1" style={G.input}>
          {zones.map((z) => (
            <label key={z.id} className="flex items-center gap-2 text-body text-ink cursor-pointer">
              <input type="checkbox" checked={value.includes(z.id)} onChange={(e) => onChange(e.target.checked ? [...value, z.id] : value.filter((id) => id !== z.id))} />
              {z.name}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function SaveRow({ onCancel, onSave, saving, label, disabled }: { onCancel: () => void; onSave: () => void; saving: boolean; label: string; disabled?: boolean }) {
  return (
    <div className="flex gap-2 pt-2">
      <button type="button" onClick={onCancel} className="flex-1 h-10 rounded-xl text-muted text-[14px] font-bold cursor-pointer" style={G.btn}>Cancel</button>
      <button type="button" onClick={onSave} disabled={saving || disabled} className="flex-1 h-10 rounded-xl text-on-solid text-[14px] font-extrabold cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5" style={{ background: "var(--color-solid-blue)" }}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{label}</button>
    </div>
  );
}

type Confirm = { title: string; message: string; label: string; danger?: boolean; run: () => Promise<unknown>; done: string };

// The actions on one user or invite, shared by the client tab and the all-users view.
function useActions(reload: () => void) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const run = async (fn: () => Promise<unknown>, done: string, fail: string) => {
    try { await fn(); toast.success(done); reload(); } catch (err) { toast.error(apiErrorText(err, fail)); }
  };
  const userMenu = (u: CamsPortalUser) => [
    u.status === "active"
      ? { icon: Power, label: "Disable", act: () => setConfirm({ title: "Disable this user?", message: `${personName(u) || u.email} won't be able to sign in to CAMS until re-enabled.`, label: "Disable", run: () => API.camsUsers.setStatus(u.id, "disabled"), done: "User disabled" }) }
      : { icon: Power, label: "Re-enable", act: () => run(() => API.camsUsers.setStatus(u.id, "active"), "User re-enabled", "Failed to re-enable") },
    ...(u.status === "active" ? [{ icon: KeyRound, label: "Send password reset", act: () => setConfirm({ title: "Send a password reset?", message: `Emails ${u.email} a link to choose a new password. The link works once, for 1 hour.`, label: "Send", danger: false, run: () => API.camsUsers.passwordReset(u.id), done: "Password reset email sent" }) }] : []),
    // FEAT-013: shown when the person signs in with a code. They set it up again at their next sign-in if it's required.
    ...(u.twofa_method ? [{ icon: ShieldOff, label: "Reset two-factor", act: () => setConfirm({ title: "Reset two-factor sign-in?", message: `${personName(u) || u.email} stops using ${u.twofa_method === "app" ? "their authenticator app and recovery codes" : "emailed codes"}, and every device they trusted asks again.${u.role === "client_admin" ? " As a client admin, they set it up again at their next sign-in." : ""}`, label: "Reset", run: () => API.camsUsers.resetTwoFactor(u.id), done: "Two-factor sign-in reset" }) }] : []),
    { icon: RotateCcw, label: "Reset walkthrough", act: () => setConfirm({ title: "Reset the walkthrough?", message: `${personName(u) || u.email} will see the CAMS walkthrough again the next time they sign in.`, label: "Reset", danger: false, run: () => API.camsUsers.resetWalkthrough(u.id), done: "Walkthrough reset" }) },
    { icon: Trash2, label: "Remove", act: () => setConfirm({ title: "Remove this user?", message: `${personName(u) || u.email} will be removed from CAMS and can no longer sign in.`, label: "Remove", run: () => API.camsUsers.remove(u.id), done: "User removed" }) },
  ];
  const inviteMenu = (i: CamsPortalInvite) => [
    { icon: Send, label: "Resend", act: () => run(() => API.camsUsers.resendInvite(i.id), "Invite resent", "Failed to resend the invite") },
    { icon: X, label: "Revoke", act: () => setConfirm({ title: "Revoke this invite?", message: `The invite link sent to ${i.email} stops working.`, label: "Revoke", run: () => API.camsUsers.revokeInvite(i.id), done: "Invite revoked" }) },
  ];
  const dialog = (
    <ConfirmDialog open={!!confirm} title={confirm?.title ?? ""} message={confirm?.message ?? ""} confirmLabel={confirm?.label} danger={confirm?.danger !== false}
      onCancel={() => setConfirm(null)}
      onConfirm={() => { const c = confirm!; setConfirm(null); run(c.run, c.done, "That didn't work"); }} />
  );
  return { userMenu, inviteMenu, dialog };
}

// The menu is drawn over the page (not inside the list's card, which clips it), lined up with
// the button's right edge, and opens upwards when there isn't room below.
function RowMenu({ items }: { items: { icon: typeof Power; label: string; act: () => void }[] }) {
  const [pos, setPos] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (pos) { setPos(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const height = items.length * 32 + 8;
    const right = window.innerWidth - r.right;
    setPos(r.bottom + 4 + height > window.innerHeight - 8 && r.top - 4 - height > 8 ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 });
  };
  useEffect(() => {
    if (!pos) return;
    const close = () => setPos(null);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); };
  }, [pos]);
  return (
    <div className="relative">
      <button onClick={toggle} className="h-7 w-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-ink/[0.08]" aria-label="More actions" aria-expanded={!!pos}><MoreHorizontal className="w-4 h-4 text-muted" /></button>
      {pos && createPortal(<>
        <div className="fixed inset-0 z-[300]" onClick={() => setPos(null)} />
        <div className="fixed z-[310] min-w-[190px] rounded-xl p-1" style={{ ...G.panel, background: "rgba(var(--panel),0.97)", right: pos.right, top: pos.top, bottom: pos.bottom }}>
          {items.map((it) => (
            <button key={it.label} onClick={() => { setPos(null); it.act(); }} className="w-full flex items-center gap-2 px-3 h-8 rounded-lg text-body text-fg-2 hover:bg-ink/[0.06] cursor-pointer text-left"><it.icon className="w-3.5 h-3.5" /> {it.label}</button>
          ))}
        </div>
      </>, document.body)}
    </div>
  );
}

const PersonCell = ({ p }: { p: { first_name: string | null; last_name: string | null; email: string } }) => {
  const n = personName(p);
  return <div className="min-w-0">{n && <p className="text-ink text-body font-bold truncate">{n}</p>}<p className={clsx("truncate", n ? "text-muted text-meta" : "text-ink text-body font-bold")}>{p.email}</p></div>;
};

// A client's page › Portal users.
export function ClientPortalUsers({ clientId, clientName, linked, onLink }: { clientId: string; clientName: string; linked: boolean; onLink: () => void }) {
  const [data, setData] = useState<{ users: CamsPortalUser[]; invites: CamsPortalInvite[]; zones: { id: number; name: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [draft, setDraft] = useState<InviteDraft>(blankInvite());
  const [saving, setSaving] = useState(false);
  const [zonesFor, setZonesFor] = useState<CamsPortalUser | null>(null);
  const [zoneIds, setZoneIds] = useState<number[]>([]);
  const [nameFor, setNameFor] = useState<CamsPortalUser | null>(null);
  const [name, setName] = useState({ first: "", last: "" });

  const load = useCallback(() => {
    if (!linked) return;
    setError(null);
    API.camsUsers.forClient(clientId)
      .then((d) => setData({ users: d.users, invites: d.invites, zones: d.zones ?? [] }))
      .catch((err) => setError(apiErrorText(err, "Couldn't load portal users from CAMS")));
  }, [clientId, linked]);
  useEffect(() => { setData(null); load(); }, [load]);
  const { userMenu, inviteMenu, dialog } = useActions(load);

  if (!linked) {
    return (
      <div className="rounded-2xl p-5" style={G.card}>
        <p className="text-ink text-[15px] font-extrabold mb-1">Portal users</p>
        <p className="text-muted text-body">Link to CAMS first. {clientName}'s portal users live in CAMS. <button onClick={onLink} className="text-blue-400 font-bold cursor-pointer">Link</button></p>
      </div>
    );
  }
  const sendInvite = async () => {
    const err = inviteDraftError(draft);
    if (err) { toast.error(err); return; }
    setSaving(true);
    try {
      await API.camsUsers.invite({ client: clientId, firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), email: draft.email.trim(), role: draft.role, zoneIds: draft.zoneIds });
      toast.success(`Invite sent to ${draft.email.trim()}`);
      setInviting(false); setDraft(blankInvite()); load();
    } catch (e) { toast.error(apiErrorText(e, "Failed to send the invite")); }
    setSaving(false);
  };
  const saveZones = async () => {
    if (!zonesFor) return;
    setSaving(true);
    try { await API.camsUsers.setZones(zonesFor.id, zoneIds); toast.success("Sites updated"); setZonesFor(null); load(); }
    catch (e) { toast.error(apiErrorText(e, "Failed to update sites")); }
    setSaving(false);
  };
  const saveName = async () => {
    if (!nameFor || !name.first.trim() || !name.last.trim()) { toast.error("Enter their first and last name"); return; }
    setSaving(true);
    try { await API.camsUsers.setName(nameFor.id, name.first.trim(), name.last.trim()); toast.success("Name updated"); setNameFor(null); load(); }
    catch (e) { toast.error(apiErrorText(e, "Failed to update the name")); }
    setSaving(false);
  };

  return (
    <div className="space-y-4">
      {dialog}
      {inviting && (
        <Modal title={`Invite to ${clientName}'s CAMS portal`} onClose={() => setInviting(false)}>
          <InviteFields value={draft} onChange={setDraft} zones={data?.zones} />
          <p className="text-muted text-meta mt-3">CAMS emails them an invite to set their password.</p>
          <SaveRow onCancel={() => setInviting(false)} onSave={sendInvite} saving={saving} label="Send invite" />
        </Modal>
      )}
      {zonesFor && (
        <Modal title={`Sites for ${personName(zonesFor) || zonesFor.email}`} onClose={() => setZonesFor(null)}>
          <ZonePicker zones={data?.zones ?? []} value={zoneIds} onChange={setZoneIds} />
          <SaveRow onCancel={() => setZonesFor(null)} onSave={saveZones} saving={saving} label="Save" />
        </Modal>
      )}
      {nameFor && (
        <Modal title="Edit name" onClose={() => setNameFor(null)}>
          <div className="grid grid-cols-2 gap-2">
            <div><label className={labelCls}>First name *</label><input value={name.first} maxLength={80} onChange={(e) => setName({ ...name, first: e.target.value })} className={inputCls} style={G.input} /></div>
            <div><label className={labelCls}>Last name *</label><input value={name.last} maxLength={80} onChange={(e) => setName({ ...name, last: e.target.value })} className={inputCls} style={G.input} /></div>
          </div>
          <SaveRow onCancel={() => setNameFor(null)} onSave={saveName} saving={saving} label="Save" />
        </Modal>
      )}

      <div className="rounded-2xl overflow-hidden" style={G.card}>
        <div className="flex items-center justify-between gap-2 px-5 py-3" style={{ borderBottom: "1px solid rgba(var(--ink),0.06)" }}>
          <p className="text-ink text-[15px] font-extrabold">CAMS portal users</p>
          <button onClick={() => { setDraft(blankInvite()); setInviting(true); }} disabled={!data} className="h-8 px-3 rounded-lg text-on-solid text-body font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-40" style={{ background: "var(--color-solid-blue)" }}><MailPlus className="w-3.5 h-3.5" /> Invite</button>
        </div>
        {error ? <p className="text-amber-300 text-body p-5">{error}</p> : !data ? <p className="text-muted text-body p-5 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading from CAMS…</p>
          : data.users.length === 0 ? <p className="text-muted text-body p-5">No one has portal access yet. Invite the client's main contact as a client admin.</p>
          : data.users.map((u) => (
            <div key={u.id} className="flex items-center gap-3 px-5 py-3 flex-wrap md:flex-nowrap" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
              <div className="flex-1 min-w-[180px]"><PersonCell p={u} /></div>
              <div className="text-meta text-fg-2 w-28">{roleLabel(u.role)}</div>
              <div className="text-meta text-muted w-40 truncate" title={u.zones.join(", ")}>{u.role === "client_admin" ? "All sites" : u.zones.length ? u.zones.join(", ") : "No sites"}</div>
              <span className={clsx("text-meta font-extrabold px-2 py-0.5 rounded-full", statusCls(u.status))}>{statusLabel(u.status)}</span>
              <div className="text-meta text-muted w-36">Added {fmtDateFull(u.created_at)}<br />Walkthrough: {u.onboarded_at ? "done" : "not yet"}</div>
              <div className="flex items-center gap-1 ml-auto">
                {u.role === "client_user" && <button onClick={() => { setZonesFor(u); setZoneIds(u.zones.map((n) => data.zones.find((z) => z.name === n)?.id).filter((id): id is number => id != null)); }} className="h-7 px-2 rounded-lg text-meta font-bold text-fg-2 cursor-pointer flex items-center gap-1" style={G.btn}><MapPin className="w-3 h-3" /> Sites</button>}
                <button onClick={() => { setNameFor(u); setName({ first: u.first_name ?? "", last: u.last_name ?? "" }); }} className="h-7 px-2 rounded-lg text-meta font-bold text-fg-2 cursor-pointer flex items-center gap-1" style={G.btn}><Pencil className="w-3 h-3" /> Name</button>
                <RowMenu items={userMenu(u)} />
              </div>
            </div>
          ))}
      </div>

      {data && data.invites.length > 0 && (
        <div className="rounded-2xl overflow-hidden" style={G.card}>
          <p className="px-5 py-3 text-ink text-[15px] font-extrabold" style={{ borderBottom: "1px solid rgba(var(--ink),0.06)" }}>Pending invites</p>
          {data.invites.map((i) => (
            <div key={i.id} className="flex items-center gap-3 px-5 py-3" style={{ borderBottom: "1px solid rgba(var(--ink),0.04)" }}>
              <div className="flex-1 min-w-0"><PersonCell p={i} /></div>
              <div className="text-meta text-fg-2 w-28">{roleLabel(i.role)}</div>
              <div className="text-meta text-muted w-40 truncate">{i.role === "client_user" ? (i.zones.length ? i.zones.join(", ") : "No sites") : ""}</div>
              <div className="text-meta text-muted w-36">Expires {fmtDateFull(i.expires_at)}</div>
              <RowMenu items={inviteMenu(i)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
