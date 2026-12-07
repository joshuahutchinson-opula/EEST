// The Lead Data sheet's arithmetic (E-Tech_Sales_Forecast-2026.xlsx), shared by the Forecast tab,
// the Excel download and the admin dashboard (F30, F31) so they always agree. Pure functions, no
// imports: the frontend uses this file too.

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export interface ForecastFigures {
  value: number | null; // Potential Opportunity (USD)
  chance: number | null; // Chance of Sale, 0–1
}

// Weighted Forecast = Chance of Sale × Potential Opportunity, blank when Chance of Sale is blank:
// IFERROR(IF([Chance of Sale]<>"", [Chance of Sale]*[Potential Opportunity], ""), ""). Like Excel, a
// blank opportunity counts as 0.
export function weightedForecast(row: ForecastFigures): number | null {
  if (row.chance === null || row.chance === undefined) return null;
  return row.chance * (row.value ?? 0);
}

export interface ForecastSummary {
  totalProjected: number; // "Total Projected Forecast" = SUBTOTAL(109, Potential Opportunity)
  weighted: number; // "Weighted Forecast" = SUBTOTAL(109, Weighted Forecast)
  conservative: number; // "Conservative " = Weighted × 0.3
  conservativeProfit: number; // "Conservative Proffit " = Conservative × 0.25
  totalWon: number; // "Total Project Won" = SUMIF(Chance of Sale, 1, Weighted Forecast)
  wonProfit: number; // "Est Profit of Project Won" = Total Project Won × 0.25
}

// The totals row sums only the rows passed in (the visible ones, like SUBTOTAL(109)); the sheet's
// Total Project Won is a SUMIF over the whole table, so it takes all rows.
export function forecastSummary(visible: ForecastFigures[], all: ForecastFigures[] = visible): ForecastSummary {
  const totalProjected = visible.reduce((s, r) => s + (r.value ?? 0), 0);
  const weighted = visible.reduce((s, r) => s + (weightedForecast(r) ?? 0), 0);
  const conservative = weighted * 0.3;
  const totalWon = all.filter((r) => r.chance !== null && Math.abs(Number(r.chance) - 1) < 1e-9).reduce((s, r) => s + (weightedForecast(r) ?? 0), 0);
  return { totalProjected, weighted, conservative, conservativeProfit: conservative * 0.25, totalWon, wonProfit: totalWon * 0.25 };
}

// Weighted forecast per month (index 0 = January) and the running total, as the Forecasted Sales
// sheet's Total and Cumulative Total rows.
export function monthlyForecast(rows: (ForecastFigures & { closeMonth: number | null })[]): { monthly: number[]; cumulative: number[] } {
  const monthly = MONTHS.map((_, i) => rows.filter((r) => r.closeMonth === i + 1).reduce((s, r) => s + (weightedForecast(r) ?? 0), 0));
  const cumulative: number[] = [];
  monthly.forEach((m, i) => cumulative.push((cumulative[i - 1] ?? 0) + m));
  return { monthly, cumulative };
}
