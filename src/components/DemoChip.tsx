// Marks seeded demo data (F24): clients, projects and inventory items.
export function DemoChip({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return (
    <span className="inline-flex items-center align-middle px-1.5 py-0.5 rounded-md text-label font-extrabold uppercase tracking-wider leading-none flex-shrink-0" style={{ background: "rgba(139,148,158,0.18)", color: "var(--color-muted)" }} title="Demo data">
      Demo
    </span>
  );
}
