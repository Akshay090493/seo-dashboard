// lib/capture/parseAi.ts
// Reads what the "Copy AI impressions" bookmark or the Chrome extension copied from the Generative AI report: the daily
// impressions that add up to the report's Total impressions, and the page, country and device lists.
// Since December 2026 the report also shows clicks. Captures from extension 1.2 (v3) carry the Total clicks tile and
// table rows as [name, impressions, clicks]; the daily clicks are kept only when they add up to Total clicks, and the
// impressions are read and checked exactly as before, so a capture is never refused because of its clicks.
// No "use client": it runs in the browser (bookmark) and on the server (extension).
import type { AiParsed } from "../aiStore";
import { AI_MAX_PAGES } from "../aiStore";
import { normalizeUrl, urlInProperty } from "../url";

type Shown = { value: number; tol: number };
type Rows = { path: string; rows: (string | number)[][] };
type Capture = {
  v: number;
  src: string;
  site: string;
  url?: string;
  capturedAt: string;
  tiles?: { impressions?: string; clicks?: string; ctr?: string };
  series?: Rows[];
  pages?: Rows[];
  /** [url, impressions] or, from v3, [url, impressions, clicks]. Same for countries and devices. */
  table?: (string | number)[][];
  tableComplete?: boolean;
  countries?: (string | number)[][];
  devices?: (string | number)[][];
  debug?: { countriesTab?: string; devicesTab?: string; devicesSeen?: string[]; pagedRows?: number };
};

export type AiCaptureResult = { item: AiParsed; verified: boolean; summary: string; notes: string[]; problem?: string };

function shown(s?: string): Shown | null {
  if (!s) return null;
  const m = s.replace(/,/g, "").trim().match(/^(\d+(?:\.(\d+))?)\s*(bn|b|m|k)?$/i);
  if (!m) return null;
  const unit = (m[3] || "").toLowerCase();
  const mult = unit === "k" ? 1e3 : unit === "m" ? 1e6 : unit === "b" || unit === "bn" ? 1e9 : 1;
  return { value: Number(m[1]) * mult, tol: (0.5 * mult) / 10 ** (m[2]?.length ?? 0) };
}
const near = (x: number, t: Shown, slack: number) => Math.abs(x - t.value) <= t.tol + t.value * slack;

/** "smartphone Mobile" → "Mobile". */
function deviceOf(label: string): string | null {
  const m = label.match(/\b(desktop|mobile|tablet)\b/i);
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : null;
}

const BAD = "That doesn't look like data from the “Copy AI impressions” bookmark. Click the bookmark on the Generative AI features report in Search Console.";

export function parseAiCapture(text: string, site: string): AiCaptureResult {
  let cap: Capture;
  try {
    cap = JSON.parse(text.trim());
  } catch {
    throw new Error(BAD);
  }
  if (!cap || cap.src !== "gsc-ai-impressions" || !Array.isArray(cap.series)) throw new Error(BAD);
  if (cap.v !== 1 && cap.v !== 2 && cap.v !== 3) {
    throw new Error("This came from a different version of the “Copy AI impressions” bookmark. Drag the current one from the Overview tab.");
  }
  const norm = (s: string) => s.trim().toLowerCase().replace(/\/+$/, "");
  if (cap.site && site && norm(cap.site) !== norm(site)) {
    throw new Error(`This was copied from ${cap.site}, but the dashboard is showing ${site}, and your account can't open ${cap.site} here.`);
  }

  // Daily columns: whole-number values on at least 80% of the dates.
  type DayCol = { map: Map<string, number>; sum: number };
  const cols: DayCol[] = [];
  for (const s of cap.series || []) {
    const rows = (s.rows || []).filter((r) => Array.isArray(r) && typeof r[0] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r[0] as string));
    if (!rows.length) continue;
    const width = Math.max(...rows.map((r) => r.length));
    for (let j = 1; j < width; j++) {
      const map = new Map<string, number>();
      let sum = 0;
      for (const r of rows) {
        const v = Number(r[j]);
        if (Number.isInteger(v) && v >= 0) {
          map.set(String(r[0]), v);
          sum += v;
        }
      }
      if (map.size >= rows.length * 0.8) cols.push({ map, sum });
    }
  }
  if (!cols.length) {
    throw new Error("No daily AI impressions were found. Reload the report (F5), wait for the chart, and click the bookmark again, or import an export instead.");
  }
  const tile = shown(cap.tiles?.impressions);
  const matching = tile ? cols.filter((c) => near(c.sum, tile, 0.003)) : [];
  const verified = matching.length > 0;
  const pick = (verified ? matching : cols).slice().sort((a, b) => b.map.size - a.map.size || b.sum - a.sum)[0];
  const dates = Array.from(pick.map.keys()).sort();
  const days: Record<string, number> = {};
  for (const d of dates) days[d] = pick.map.get(d)!;
  const total = dates.reduce((n, d) => n + days[d], 0);
  const notes: string[] = [];

  // Daily clicks (v3): another column that adds up to the report's Total clicks. Kept only when it does.
  const clickTile = shown(cap.tiles?.clicks);
  const clickDays: Record<string, number> = {};
  if (clickTile) {
    const c = cols
      .filter((x) => x !== pick && near(x.sum, clickTile, 0.003))
      .sort((a, b) => b.map.size - a.map.size)[0];
    if (c) {
      for (const d of dates) {
        const v = c.map.get(d);
        if (v != null) clickDays[d] = v;
      }
    } else {
      notes.push(`AI clicks weren't saved: the days didn't add up to the report's Total clicks (${cap.tiles?.clicks}).`);
    }
  }
  const clickTotal = Object.values(clickDays).reduce((n, v) => n + v, 0);

  // Pages: the hidden list whose numbers agree with the table; otherwise the table rows that were read.
  const inProp = (u: string) => {
    try {
      return urlInProperty(site, u);
    } catch {
      return false;
    }
  };
  const table = new Map<string, number>();
  const tableClicks = new Map<string, number>();
  for (const r of cap.table || []) {
    if (Array.isArray(r) && typeof r[0] === "string" && inProp(r[0]) && Number.isInteger(Number(r[1]))) {
      table.set(normalizeUrl(r[0]), Number(r[1]));
      if (r.length > 2 && Number.isInteger(Number(r[2])) && Number(r[2]) >= 0) tableClicks.set(normalizeUrl(r[0]), Number(r[2]));
    }
  }
  type Col = { rows: Record<string, number>; agree: number; n: number; id: string };
  let best: Col | null = null;
  // The clicks column of the hidden list: it agrees with the table's clicks, isn't one of the list's constant columns
  // (every row 1, 5, 6 or 7), and doesn't add up to far more than Total clicks. Pages are counted a little differently
  // from the site total (the live report: pages add up to 844 clicks, Total clicks 842), so the cap is loose.
  // On a tie, the column with the most different values wins.
  let bestClicks: (Col & { distinct: number }) | null = null;
  (cap.pages || []).forEach((cand, ci) => {
    const rows = (cand.rows || []).filter((r) => Array.isArray(r) && typeof r[0] === "string" && inProp(r[0] as string));
    if (!rows.length) return;
    const width = Math.max(...rows.map((r) => r.length));
    for (let j = 1; j < width; j++) {
      const out: Record<string, number> = {};
      let agree = 0, agreeClicks = 0, n = 0, sum = 0;
      for (const r of rows) {
        const v = Number(r[j]);
        if (!Number.isInteger(v) || v < 0) continue;
        const u = normalizeUrl(String(r[0]));
        out[u] = v;
        n++;
        sum += v;
        if (table.get(u) === v) agree++;
        if (tableClicks.get(u) === v) agreeClicks++;
      }
      if (n < rows.length * 0.8) continue;
      const id = `${ci}:${j}`;
      if (!best || agree > best.agree || (agree === best.agree && n > best.n)) best = { rows: out, agree, n, id };
      const distinct = new Set(Object.values(out)).size;
      if (tableClicks.size && agreeClicks > 0 && distinct > 1 && (!clickTile || sum <= clickTile.value * 1.25 + 10)) {
        const c = bestClicks as (Col & { distinct: number }) | null;
        if (!c || agreeClicks > c.agree || (agreeClicks === c.agree && (distinct > c.distinct || (distinct === c.distinct && n > c.n)))) {
          bestClicks = { rows: out, agree: agreeClicks, n, id, distinct };
        }
      }
    }
  });
  let pages: Record<string, number> = {};
  let pageClicksAll: Record<string, number> = {};
  const b = best as Col | null;
  const bc = bestClicks as (Col & { distinct: number }) | null;
  if (b && (b.agree > 0 || !table.size) && b.n >= table.size) {
    pages = b.rows;
    if (bc && bc.id !== b.id) pageClicksAll = bc.rows;
  } else if (table.size) {
    pages = Object.fromEntries(table);
    pageClicksAll = Object.fromEntries(tableClicks);
    if (!cap.tableComplete) {
      notes.push(`Only ${table.size} pages could be read from the table; reload the report (F5) and click the bookmark again for the full list.`);
    }
  } else {
    notes.push("No page list was found.");
  }
  pages = Object.fromEntries(Object.entries(pages).sort((a, b2) => b2[1] - a[1]).slice(0, AI_MAX_PAGES));
  // Clicks only for the pages kept above.
  const pageClicks: Record<string, number> = {};
  for (const u of Object.keys(pages)) if (pageClicksAll[u] != null) pageClicks[u] = pageClicksAll[u];
  if (tableClicks.size && Object.keys(pages).length && !Object.keys(pageClicks).length) notes.push("Clicks per page couldn't be matched, so only impressions were saved for pages.");

  // Countries and devices: read from their tabs (rows visible in each table).
  const countries: Record<string, number> = {};
  const countryClicks: Record<string, number> = {};
  const clicksOf = (r: (string | number)[]) => (r.length > 2 && Number.isInteger(Number(r[2])) && Number(r[2]) >= 0 ? Number(r[2]) : null);
  for (const r of cap.countries || []) {
    if (!Array.isArray(r) || typeof r[0] !== "string") continue;
    const k = r[0].trim(), v = Number(r[1]);
    if (k && k.length <= 80 && !/^https?:\/\//i.test(k) && !deviceOf(k) && Number.isInteger(v) && v >= 0) {
      countries[k] = v;
      const c = clicksOf(r);
      if (c != null) countryClicks[k] = c;
    }
  }
  const devices: Record<string, number> = {};
  const deviceClicks: Record<string, number> = {};
  for (const r of cap.devices || []) {
    if (!Array.isArray(r) || typeof r[0] !== "string") continue;
    const k = deviceOf(r[0]), v = Number(r[1]);
    if (k && Number.isInteger(v) && v >= 0) {
      devices[k] = v;
      const c = clicksOf(r);
      if (c != null) deviceClicks[k] = c;
    }
  }
  const nP = Object.keys(pages).length, nC = Object.keys(countries).length, nD = Object.keys(devices).length;
  if (cap.v === 1) notes.push("Countries and devices need the updated bookmark: drag it from this page again.");
  else {
    if (!nC) notes.push(cap.debug?.countriesTab === "not found" ? "The Countries tab wasn't found." : "No countries were read.");
    if (!nD) {
      const seen = cap.debug?.devicesSeen?.filter(Boolean) || [];
      notes.push(
        cap.debug?.devicesTab === "not found"
          ? "The Devices tab wasn't found."
          : `No devices were read${seen.length ? ` (the Devices tab showed: ${seen.join(", ")})` : ""}.`
      );
    }
  }

  const hasClicks = Object.keys(clickDays).length > 0;
  const summary =
    `${total.toLocaleString()} AI impressions${hasClicks ? `, ${clickTotal.toLocaleString()} AI clicks` : ""}, ${dates[0]} to ${dates[dates.length - 1]} · ` +
    `${nP.toLocaleString()} pages · ${nC} countries · ${nD} devices`;
  const problem = verified
    ? undefined
    : tile
      ? `The days add up to ${total.toLocaleString()}, not the report's Total impressions (${cap.tiles?.impressions}), so nothing was saved. Check the date range on the report and click the bookmark again, or save anyway.`
      : "The report's Total impressions couldn't be read, so the numbers couldn't be checked and nothing was saved. Click the bookmark again, or save anyway.";

  return {
    item: {
      file: `Bookmark, ${new Date(cap.capturedAt).toLocaleString()}`,
      from: dates[0],
      to: dates[dates.length - 1],
      days,
      pages,
      countries,
      devices,
      // Clicks only when the daily clicks added up to the report's Total clicks.
      ...(hasClicks
        ? {
            clickDays,
            ...(Object.keys(pageClicks).length ? { pageClicks } : {}),
            ...(Object.keys(countryClicks).length ? { countryClicks } : {}),
            ...(Object.keys(deviceClicks).length ? { deviceClicks } : {}),
          }
        : {}),
    },
    verified,
    summary,
    notes,
    problem,
  };
}
