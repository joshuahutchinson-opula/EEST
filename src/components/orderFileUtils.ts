import { ApiError } from "../api";

// Shared by the order file pieces (EEST-017) and the New order form (EEST-029).
export const ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.xlsx,.xls,.doc,.docx";
export const errText = (err: unknown, fallback: string) => (err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null) || fallback;
// A value the file didn't give: highlighted until filled in. A value read from the file: blue.
export const warnRing = { boxShadow: "0 0 0 1px rgba(245,158,11,0.7)" };
export const readRing = { boxShadow: "0 0 0 1px rgba(96,165,250,0.8)" };
