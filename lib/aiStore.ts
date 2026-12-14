// lib/aiStore.ts
// Shared by the browser and the server. Saved data from Search Console's Generative AI report (AI Overviews + AI Mode):
// daily site-wide AI impressions merged by date, plus page / country / device totals kept per update,
// because the report only gives those for its whole date range.
import { addDays } from "./dates";

// Clicks (Google added them to the report in December 2026) sit next to the impressions in optional fields, so data
// saved before then, and everything that reads impressions, stays exactly as it was.
export type AiSnapshot = {
  file: string;
  from: string;
  to: string;
  importedAt: string;
  by?: string;
  pages: Record<string, number>;
  countries: Record<string, number>;
  devices: Record<string, number>;
  pageClicks?: Record<string, number>;
  countryClicks?: Record<string, number>;
  deviceClicks?: Record<string, number>;
};
export type AiImport = { file: string; at: string; by?: string; from: string; to: string; days: number; pages: number };
export type AiStore = {
  days: Record<string, number>;
  snapshots: AiSnapshot[];
  imports: AiImport[];
  /** Daily AI clicks, merged by date like days. Missing for dates saved before Google showed clicks. */
  clickDays?: Record<string, number>;
};
/** What one parsed export or bookmark copy contains. */
export type AiParsed = {
  file: string;
  from: string;
  to: string;
  days: Record<string, number>;
  pages: Record<string, number>;
  countries: Record<string, number>;
  devices: Record<string, number>;
  clickDays?: Record<string, number>;
  pageClicks?: Record<string, number>;
  countryClicks?: Record<string, number>;
  deviceClicks?: Record<string, number>;
};

/** Kept small enough for one Upstash Redis value. */
export const AI_MAX_SNAPSHOTS = 6;
export const AI_MAX_PAGES = 1000;
export const AI_MAX_DAYS = 1100;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const emptyAiStore = (): AiStore => ({ days: {}, snapshots: [], imports: [] });

function counts(v: unknown, keep: (k: string) => boolean, max: number) {
  const out: Record<string, number> = {};
  if (!v || typeof v !== "object") return out;
  let n = 0;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (n >= max) break;
    const x = Number(raw);
    if (keep(k) && Number.isFinite(x) && x >= 0) {
      out[k.slice(0, 2000)] = x;
      n++;
    }
  }
  return out;
}

/** Cleans untrusted input (the API route runs it on every save). Null when no daily data is left. */
export function sanitizeAiParsed(v: any): AiParsed | null {
  const days = counts(v?.days, (k) => DATE.test(k), 500);
  const dates = Object.keys(days).sort();
  if (!dates.length) return null;
  const out: AiParsed = {
    file: String(v?.file || "Generative AI export").slice(0, 200),
    from: dates[0],
    to: dates[dates.length - 1],
    days,
    pages: counts(v?.pages, (k) => /^https?:\/\//i.test(k), AI_MAX_PAGES),
    countries: counts(v?.countries, (k) => k.length > 0 && k.length <= 80, 300),
    devices: counts(v?.devices, (k) => k.length > 0 && k.length <= 40, 10),
  };
  // Clicks: only for dates, pages, countries and devices that have impressions in this same update.
  const clickDays = counts(v?.clickDays, (k) => k in days, 500);
  if (size(clickDays)) {
    out.clickDays = clickDays;
    const pageClicks = counts(v?.pageClicks, (k) => k in out.pages, AI_MAX_PAGES);
    const countryClicks = counts(v?.countryClicks, (k) => k in out.countries, 300);
    const deviceClicks = counts(v?.deviceClicks, (k) => k in out.devices, 10);
    if (size(pageClicks)) out.pageClicks = pageClicks;
    if (size(countryClicks)) out.countryClicks = countryClicks;
    if (size(deviceClicks)) out.deviceClicks = deviceClicks;
  }
  return out;
}

function size(m: Record<string, number>) {
  return Object.keys(m).length;
}

/** Adds one update. Newer updates replace the same dates; an update with the same date range replaces its older split,
 *  but keeps the older country / device split if the new one has none. */
export function mergeAi(store: AiStore, p: AiParsed, by?: string): AiStore {
  const at = new Date().toISOString();
  const days = { ...store.days, ...p.days };
  const keep = Object.keys(days).sort().slice(-AI_MAX_DAYS);
  const hasSplit = size(p.pages) > 0 || size(p.countries) > 0 || size(p.devices) > 0;
  const old = store.snapshots.find((s) => s.from === p.from && s.to === p.to);
  const newPages = size(p.pages) >= size(old?.pages || {});
  // Each clicks list goes with the impressions list it was read with.
  const pageClicks = newPages ? p.pageClicks : old?.pageClicks;
  const countryClicks = size(p.countries) ? p.countryClicks : old?.countryClicks;
  const deviceClicks = size(p.devices) ? p.deviceClicks : old?.deviceClicks;
  const snap: AiSnapshot = {
    file: p.file,
    from: p.from,
    to: p.to,
    importedAt: at,
    ...(by ? { by } : {}),
    pages: newPages ? p.pages : old!.pages,
    countries: size(p.countries) ? p.countries : old?.countries || {},
    devices: size(p.devices) ? p.devices : old?.devices || {},
    ...(pageClicks && size(pageClicks) ? { pageClicks } : {}),
    ...(countryClicks && size(countryClicks) ? { countryClicks } : {}),
    ...(deviceClicks && size(deviceClicks) ? { deviceClicks } : {}),
  };
  const clickAll = { ...(store.clickDays || {}), ...(p.clickDays || {}) };
  const clickKeep = Object.keys(clickAll).sort().slice(-AI_MAX_DAYS);
  const snapshots = hasSplit
    ? [...store.snapshots.filter((s) => s !== old), snap]
        .sort((a, b) => a.to.localeCompare(b.to) || b.from.localeCompare(a.from))
        .slice(-AI_MAX_SNAPSHOTS)
    : store.snapshots;
  const entry: AiImport = {
    file: p.file, at, ...(by ? { by } : {}), from: p.from, to: p.to,
    days: size(p.days), pages: size(p.pages),
  };
  return {
    days: Object.fromEntries(keep.map((d) => [d, days[d]])),
    snapshots,
    imports: [...store.imports, entry].slice(-100),
    ...(clickKeep.length ? { clickDays: Object.fromEntries(clickKeep.map((d) => [d, clickAll[d]])) } : {}),
  };
}

/** The split to show: the latest end date; when two end together, the one with the fuller page list, then the longer range. */
export function latestAiSnapshot(store: AiStore | null): AiSnapshot | null {
  if (!store?.snapshots.length) return null;
  return store.snapshots.reduce((best, s) => {
    if (s.to !== best.to) return s.to > best.to ? s : best;
    if (size(s.pages) !== size(best.pages)) return size(s.pages) > size(best.pages) ? s : best;
    return s.from < best.from ? s : best;
  });
}

/** AI impressions between two dates (inclusive), and how many of those days have saved data. */
export function aiSum(store: AiStore | null, from: string, to: string) {
  return sumDays(store?.days, from, to);
}

/** AI clicks between two dates (inclusive), and how many of those days have saved clicks. */
export function aiClickSum(store: AiStore | null, from: string, to: string) {
  return sumDays(store?.clickDays, from, to);
}

function sumDays(m: Record<string, number> | undefined, from: string, to: string) {
  let total = 0, covered = 0, expected = 0;
  for (let d = from; d <= to && expected < 1000; d = addDays(d, 1)) {
    expected++;
    const v = m?.[d];
    if (v != null) {
      total += v;
      covered++;
    }
  }
  return { total, covered, expected, complete: expected > 0 && covered === expected };
}
