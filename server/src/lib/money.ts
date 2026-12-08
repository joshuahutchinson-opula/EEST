// Money in exports and documents. The app is USD only: every amount is stored and shown in USD.

// "$1,234.00"; "" for no value.
export function fmtMoney(usd: number | null | undefined, decimals = 2): string {
  if (usd === null || usd === undefined || !Number.isFinite(Number(usd))) return "";
  const v = Number(usd);
  return `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

// Excel number format for USD amounts.
export function excelMoneyFormat(decimals = 2): string {
  return `"$"#,##0${decimals > 0 ? `.${"0".repeat(decimals)}` : ""}`;
}
