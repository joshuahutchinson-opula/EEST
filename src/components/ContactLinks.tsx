// A contact's email and phone as mailto: / tel: links, separated by " · "; "—" when there are none.
export function ContactLinks({ email, phone, className = "text-[#8b949e] text-[12px]" }: { email?: string; phone?: string; className?: string }) {
  const items = [
    email?.trim() ? <a key="e" href={`mailto:${email.trim()}`} className="hover:text-white hover:underline">{email.trim()}</a> : null,
    phone?.trim() ? <a key="p" href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="hover:text-white hover:underline">{phone.trim()}</a> : null,
  ].filter(Boolean);
  return <p className={className}>{items.length === 0 ? "—" : items.flatMap((el, i) => (i === 0 ? [el] : [<span key={`s${i}`}> · </span>, el]))}</p>;
}
