import type { Request } from "express";
import { getLiveExchangeRate } from "./exchangeRate";

// Money in exports (F32). Every amount is stored in USD. An export follows the USD | JMD switch the
// person had selected: the frontend sends ?currency=JMD&fxRate=157.2&fxAt=<ISO> (the live rate on
// their screen and when it was fetched), and a JMD export converts every amount and prints that rate
// and time on the file. USD exports carry no rate.

export interface ExportCurrency {
  currency: "USD" | "JMD";
  rate: number; // JMD per USD; 1 for USD
  at: Date | null; // when the rate was fetched
}

export const USD_EXPORT: ExportCurrency = { currency: "USD", rate: 1, at: null };

export async function exportCurrency(req: Request): Promise<ExportCurrency> {
  if (String(req.query.currency || "").toUpperCase() !== "JMD") return USD_EXPORT;
  const sent = Number(req.query.fxRate);
  const atRaw = typeof req.query.fxAt === "string" ? new Date(req.query.fxAt) : null;
  const at = atRaw && !Number.isNaN(atRaw.getTime()) ? atRaw : null;
  if (Number.isFinite(sent) && sent > 1 && sent < 10_000) return { currency: "JMD", rate: sent, at };
  return { currency: "JMD", rate: await getLiveExchangeRate(), at: new Date() };
}

export const convert = (usd: number, cur: ExportCurrency) => usd * cur.rate;

// "$1,234.00" / "J$193,987.65"; "" for no value.
export function fmtMoney(usd: number | null | undefined, cur: ExportCurrency, decimals = 2): string {
  if (usd === null || usd === undefined || !Number.isFinite(Number(usd))) return "";
  const v = Number(usd) * cur.rate;
  const sym = cur.currency === "JMD" ? "J$" : "$";
  return `${v < 0 ? "-" : ""}${sym}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

// Excel number format for amounts in the export's currency.
export function excelMoneyFormat(cur: ExportCurrency, decimals = 2): string {
  const d = decimals > 0 ? `.${"0".repeat(decimals)}` : "";
  return cur.currency === "JMD" ? `"J$"#,##0${d}` : `"$"#,##0${d}`;
}

// Printed on a JMD export: "Amounts in JMD at 1 USD = J$157.20 (rate updated 2:30 PM, Dec 7, 2026)".
export function rateNote(cur: ExportCurrency): string | null {
  if (cur.currency !== "JMD") return null;
  const when = cur.at
    ? ` (rate updated ${cur.at.toLocaleString("en-US", { timeZone: "America/Jamaica", hour: "numeric", minute: "2-digit", month: "short", day: "numeric", year: "numeric" }).replace(/^(.*), (\d{4}), (.*)$/, "$3, $1, $2")})`
    : "";
  return `Amounts in JMD at 1 USD = J$${cur.rate.toFixed(2)}${when}`;
}

export const currencyLabel = (cur: ExportCurrency) => cur.currency;
