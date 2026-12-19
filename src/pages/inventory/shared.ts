import type { InventoryAction, InventoryItem, InventoryTransaction, UnitStatus } from "../../types";

// EEST-009: inventory is materials for projects. Items with serial numbers are tracked one by one
// behind the scenes; items without are counted. The page never says "unit", "bulk" or "kind".

export const UNIT_STATUS_META: Record<UnitStatus, { label: string; color: string; bg: string }> = {
  in_storage: { label: "In storage", color: "#34d399", bg: "rgba(16,185,129,0.14)" },
  reserved: { label: "Reserved", color: "#a78bfa", bg: "rgba(139,92,246,0.14)" },
  installed: { label: "Installed", color: "#22d3ee", bg: "rgba(6,182,212,0.14)" },
  defective: { label: "Defective", color: "#fb7185", bg: "rgba(244,63,94,0.14)" },
  under_repair: { label: "Under repair", color: "#fbbf24", bg: "rgba(245,158,11,0.14)" },
  to_be_returned: { label: "To be returned", color: "#fb923c", bg: "rgba(249,115,22,0.14)" },
  returned_to_supplier: { label: "Returned to supplier", color: "var(--color-muted)", bg: "rgba(var(--ink),0.06)" },
  retired: { label: "Retired", color: "var(--color-faint)", bg: "rgba(var(--ink),0.04)" },
};

// The four tabs across the top. Gone isn't counted in totals.
export type StatusGroup = "available" | "in_use" | "attention" | "gone";
export const STATUS_GROUPS: { id: StatusGroup; label: string; statuses: UnitStatus[]; color: string }[] = [
  { id: "available", label: "Available", statuses: ["in_storage"], color: "#34d399" },
  { id: "in_use", label: "In use", statuses: ["reserved", "installed"], color: "#a78bfa" },
  { id: "attention", label: "Needs attention", statuses: ["defective", "under_repair", "to_be_returned"], color: "#fb7185" },
  { id: "gone", label: "Gone", statuses: ["returned_to_supplier", "retired"], color: "var(--color-muted)" },
];
export const groupOf = (s: UnitStatus | undefined): StatusGroup => STATUS_GROUPS.find((g) => s && g.statuses.includes(s))?.id ?? "available";

// History wording. Old rows keep their action ("check_out" from before EEST-009 reads as taken out).
export const ACTION_LABELS: Record<InventoryAction, string> = {
  received: "Received",
  check_out: "Taken out for a project",
  check_in: "Returned to storage",
  reserve: "Assigned to project",
  install: "Installed",
  remove_from_site: "Removed from site",
  mark_defective: "Problem reported",
  send_for_repair: "Sent for repair",
  send_to_supplier: "Sent back to supplier",
  retire: "Retired",
  adjust: "Quantity adjusted",
  move: "Moved",
};

// Pre-F19 log rows keep their original free-text action ("Sold", "Loaned", …).
export const actionLabel = (tx: InventoryTransaction) => ACTION_LABELS[tx.action as InventoryAction] ?? tx.action;

// Mirrors the server's rules (server/src/lib/inventory.ts) so only valid buttons are shown; the
// server still enforces them.
export const UNIT_ACTIONS_FROM: Partial<Record<InventoryAction, UnitStatus[]>> = {
  reserve: ["in_storage"],
  check_in: ["reserved", "to_be_returned", "under_repair", "defective"],
  mark_defective: ["in_storage", "reserved", "installed", "to_be_returned", "under_repair"],
  send_for_repair: ["defective", "in_storage", "to_be_returned"],
  send_to_supplier: ["in_storage", "defective", "under_repair", "to_be_returned"],
  retire: ["in_storage", "defective", "under_repair", "to_be_returned", "returned_to_supplier"],
};
// The three main actions; everything else sits under More (admins).
export const MAIN_ACTIONS: InventoryAction[] = ["reserve", "check_in", "mark_defective"];
export const TECH_ACTIONS: InventoryAction[] = ["check_in", "mark_defective"];
export const TECH_RETURN_FROM: UnitStatus[] = ["reserved", "to_be_returned"];
export const BULK_ACTIONS: InventoryAction[] = ["reserve", "check_in", "mark_defective", "received", "adjust"];

export const ACTION_BUTTON_LABELS: Record<InventoryAction, string> = {
  received: "Add stock", check_out: "Take out", check_in: "Return to storage", reserve: "Assign to project", install: "Install",
  remove_from_site: "Remove from site", mark_defective: "Report a problem", send_for_repair: "Send for repair",
  send_to_supplier: "Send back to supplier", retire: "Retire", adjust: "Adjust quantity", move: "Move",
};

export const itemTitle = (i: InventoryItem) => i.name || [i.manufacturer, i.model].filter(Boolean).join(" ");
// Own photos first, falling back to the Device Library image.
export const itemPhoto = (i: InventoryItem) => i.photos[0] || i.deviceImageUrl;
export const isLowStock = (i: InventoryItem) => i.kind === "bulk" && i.lowStockLevel !== undefined && i.quantityOnHand <= i.lowStockLevel;

// Where the item is: the project for reserved/installed items, else location (+ storage spot).
export function whereLabel(i: InventoryItem): string {
  if ((i.status === "installed" || i.status === "reserved") && i.projectName) return i.projectName;
  return [i.locationName, i.storageSpot].filter(Boolean).join(" · ") || "—";
}

// One row per product: by Device Library link, else make + model, else the name.
export const productKey = (i: InventoryItem) => (i.deviceId ? `d:${i.deviceId}` : `n:${([i.manufacturer, i.model].filter(Boolean).join(" ") || itemTitle(i)).trim().toLowerCase()}`);
export const productTitle = (i: InventoryItem) => (i.deviceId || i.manufacturer || i.model ? [i.manufacturer, i.model].filter(Boolean).join(" ") || itemTitle(i) : itemTitle(i));

export interface ProductCounts { total: number; available: number; inUse: number; attention: number; gone: number; reservedBy: Map<string, number>; installed: number }

// A product's counts across its serial-numbered items and its counted stock.
export function productCounts(items: InventoryItem[]): ProductCounts {
  const c: ProductCounts = { total: 0, available: 0, inUse: 0, attention: 0, gone: 0, reservedBy: new Map(), installed: 0 };
  const reserve = (name: string, n: number) => c.reservedBy.set(name, (c.reservedBy.get(name) || 0) + n);
  for (const i of items) {
    if (i.kind === "unit") {
      const g = groupOf(i.status);
      if (g === "gone") { c.gone += 1; continue; }
      c.total += 1;
      if (g === "available") c.available += 1;
      else if (g === "attention") c.attention += 1;
      else { c.inUse += 1; if (i.status === "installed") c.installed += 1; else reserve(i.projectName || "a project", 1); }
    } else {
      c.available += i.quantityOnHand;
      c.total += i.quantityOnHand;
      for (const p of i.projects ?? []) {
        c.inUse += p.reserved + p.installed; c.total += p.reserved + p.installed;
        c.installed += p.installed;
        if (p.reserved) reserve(p.projectName, p.reserved);
      }
    }
  }
  return c;
}

// "12 · 7 available · 3 reserved for PAJ · 2 installed"
export function countsInWords(c: ProductCounts): string {
  const parts = [String(c.total), `${c.available} available`];
  for (const [name, n] of c.reservedBy) parts.push(`${n} reserved for ${name}`);
  if (c.installed) parts.push(`${c.installed} installed`);
  if (c.attention) parts.push(`${c.attention} need${c.attention === 1 ? "s" : ""} attention`);
  return parts.join(" · ");
}
