// lib/dateLabels.ts
// How dates and date ranges are written on screen, so every period label reads the same way and always says which
// year it is ("13 Dec 2025 – 12 Dec 2026", not "13 Dec–12 Dec"). Display only: no date maths happens here.
// Input dates are "YYYY-MM-DD" (as the API routes return them). Safe for the browser and the server.

type DateRange = { startDate: string; endDate: string };

const show = (d: string, o: Intl.DateTimeFormatOptions) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });

/** "12 Dec 2026" */
export const dayLabel = (d: string) => show(d, { day: "numeric", month: "short", year: "numeric" });

/**
 * "6 – 12 Dec 2026" (same month), "29 Nov – 5 Dec 2026" (same year), "13 Dec 2025 – 12 Dec 2026" (two years),
 * "12 Dec 2026" (one day). The year is always shown once, at the end, or on both sides when they differ.
 */
export function rangeLabel(r: DateRange) {
  const a = r.startDate;
  const b = r.endDate;
  if (a === b) return dayLabel(a);
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  const sameMonth = sameYear && a.slice(5, 7) === b.slice(5, 7);
  const start = sameMonth ? show(a, { day: "numeric" }) : sameYear ? show(a, { day: "numeric", month: "short" }) : dayLabel(a);
  return `${start} – ${dayLabel(b)}`;
}
