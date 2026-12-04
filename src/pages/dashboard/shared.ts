import { localDay } from "../../lib/utils";

// Whole calendar days from today to a date-only value: 0 on the day itself, negative once it's past.
export function daysUntil(dateStr: string | undefined | null): number {
  const day = localDay(dateStr);
  if (!day) return Infinity;
  const today = new Date();
  return Math.round((day.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / (24 * 60 * 60 * 1000));
}
