// Procurement (F27): stages, carriers and the Late rule, shared by the server and the frontend.
// Pure, no imports.

export const PO_STAGES = ["ordered", "shipped", "arrived_jamaica", "received", "on_site"] as const;
export type PoStage = (typeof PO_STAGES)[number];
export const PO_STAGE_LABELS: Record<PoStage, string> = {
  ordered: "Ordered", shipped: "Shipped", arrived_jamaica: "Arrived in Jamaica", received: "Received", on_site: "On site",
};
export const isPoStage = (s: unknown): s is PoStage => typeof s === "string" && (PO_STAGES as readonly string[]).includes(s);
export const stageIndex = (s: PoStage) => PO_STAGES.indexOf(s);
// Received and On site both mean the goods are in E-Tech's hands.
export const isReceivedStage = (s: PoStage) => stageIndex(s) >= stageIndex("received");

export const CARRIERS = ["FedEx", "UPS", "DHL", "USPS", "Other"] as const;
export type Carrier = (typeof CARRIERS)[number];

// The carrier's own tracking page for a tracking number. "Other" uses the link entered on the order.
export function trackingUrl(carrier: string | null | undefined, tracking: string | null | undefined, otherUrl?: string | null): string | null {
  const t = encodeURIComponent((tracking || "").trim());
  switch (carrier) {
    case "FedEx": return t ? `https://www.fedex.com/fedextrack/?trknbr=${t}` : null;
    case "UPS": return t ? `https://www.ups.com/track?tracknum=${t}` : null;
    case "DHL": return t ? `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${t}` : null;
    case "USPS": return t ? `https://tools.usps.com/go/TrackConfirmAction?tLabels=${t}` : null;
    default: return otherUrl && /^https?:\/\//i.test(otherUrl) ? otherUrl : null;
  }
}

// Late: today is past the expected arrival and the order isn't Received yet. `today` is YYYY-MM-DD.
export function isLate(order: { stage: PoStage; expectedArrival?: string | null }, today: string): boolean {
  return !!order.expectedArrival && order.expectedArrival < today && !isReceivedStage(order.stage);
}
