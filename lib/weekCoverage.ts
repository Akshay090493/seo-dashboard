// lib/weekCoverage.ts
// Which part of a Monday–Sunday week (Search Console's Pacific time) the saved captures don't cover yet, and whether
// Search Console should already show it, so the capture extension can fetch it now. Used by components/WeekCoverage.tsx.
// Keep GOOGLE_LAG_DAYS in step with LAG_DAYS in chrome-extension/background.js.

export type CaptureKind = "crawl" | "indexing";
export type WeekGap = {
  kind: CaptureKind;
  area: string;
  note: string;
  fixableNow: boolean; // Search Console should already show at least part of what's missing
  readyOn?: string; // when the rest should show up in Search Console
};
/** What the weekly report found saved for the week, per Search Console property. */
export type SavedCoverage = Record<string, { crawlDays: string[] | null; indexingLatest: string | null }>;

/** Days Search Console usually takes to show a day. Raise these if captures keep coming back short. */
export const GOOGLE_LAG_DAYS: Record<CaptureKind, number> = { crawl: 2, indexing: 3 };
/** Search Console keeps about 90 days of Crawl stats and Page indexing history. */
const KEPT_DAYS = 88;

const DAY = 86400000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(toMs(d) + n * DAY);
const daysOf = (start: string, end: string) => {
  const out: string[] = [];
  for (let t = toMs(start); t <= toMs(end); t += DAY) out.push(iso(t));
  return out;
};

/** Today's date (YYYY-MM-DD) in Search Console's time zone. */
export function pacificToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function weekGaps(p: {
  weekStart: string; // "2026-11-30"
  weekEnd: string; // "2026-12-06"
  crawlDays: string[] | null; // days of this week with saved Crawl stats; null = no Crawl stats capture
  indexingLatest: string | null; // date of the Page indexing capture the report used; null = none
  today?: string;
}): WeekGap[] {
  const today = p.today ?? pacificToday();
  const shownBy = (k: CaptureKind) => addDays(today, -GOOGLE_LAG_DAYS[k]);
  const oldest = addDays(today, -KEPT_DAYS);
  const gaps: WeekGap[] = [];

  const have = new Set(p.crawlDays ?? []);
  const missing = daysOf(p.weekStart, p.weekEnd).filter((d) => !have.has(d));
  if (missing.length) {
    const now = missing.filter((d) => d <= shownBy("crawl") && d >= oldest);
    const later = missing.filter((d) => d > shownBy("crawl"));
    const gone = missing.every((d) => d < oldest);
    const readyOn = later.length ? addDays(later[later.length - 1], GOOGLE_LAG_DAYS.crawl) : undefined;
    const savedDays = 7 - missing.length;
    gaps.push({
      kind: "crawl",
      area: "Crawling",
      fixableNow: now.length > 0,
      readyOn,
      note:
        (savedDays ? `${savedDays} of 7 days of Crawl stats saved` : "No Crawl stats saved for this week") +
        (now.length ? ` · ${now.length} more day${now.length === 1 ? "" : "s"} can be captured now` : "") +
        (readyOn ? ` · Search Console shows the rest from about ${readyOn}` : "") +
        (gone ? " · Search Console no longer shows these days" : ""),
    });
  }

  if (!p.indexingLatest || p.indexingLatest < p.weekEnd) {
    const reach = p.weekEnd < shownBy("indexing") ? p.weekEnd : shownBy("indexing");
    const readyOn = p.weekEnd > shownBy("indexing") ? addDays(p.weekEnd, GOOGLE_LAG_DAYS.indexing) : undefined;
    const gone = p.weekEnd < oldest;
    gaps.push({
      kind: "indexing",
      area: "Indexing and 404s",
      fixableNow: !gone && (!p.indexingLatest || reach > p.indexingLatest),
      readyOn,
      note:
        (p.indexingLatest ? `Page indexing capture is from ${p.indexingLatest}` : "No Page indexing capture saved") +
        `; the week ends ${p.weekEnd}` +
        (readyOn ? ` · Search Console shows the end of the week from about ${readyOn}` : "") +
        (gone ? " · Search Console no longer shows this week" : ""),
    });
  }
  return gaps;
}
