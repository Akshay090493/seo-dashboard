// app/api/gsc/creator/route.ts
// Search Console numbers for a creator property (an Instagram, YouTube or X profile, lib/creator.ts): totals, days,
// every URL (profile page and posts), every query, the queries per URL, countries, devices, search appearance and the
// split by search type. Read-only Search Analytics calls with the signed-in person's own Google access.
// `lite=1` returns only what the "All social profiles" table needs (totals and the top URL and query).
// Google started collecting data for these properties in late November 2026, so the comparison period is often
// before the first day of data: `previousCoverage` says so, and calls for a period with no data are skipped.
import { NextRequest, NextResponse } from "next/server";
import { getGoogleAccessToken, HttpError } from "@/lib/token";
import {
  assertSiteAccess, gscWindow, searchAnalytics, searchAnalyticsAll, saEndpoint, saRequest, type SABody, type SARow, type SearchType,
} from "@/lib/google";
import { Recorder, gscPerformanceUrl, GSC_EXPLORER, type Sources } from "@/lib/provenance";
import { GSC_TZ, MAX_DAYS, addDays, parseCompare, parseDays, todayIn, type Range } from "@/lib/dates";
import { creatorInfo, handleFromUrls, isCreator } from "@/lib/creator";
import { fail } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TYPE_LABEL: Record<string, string> = { web: "Web", image: "Image", video: "Video", news: "News" };
const TYPES: SearchType[] = ["web", "image", "video", "news"];

export type CTotals = { clicks: number; impressions: number; ctr: number; position: number };
export type CRow = CTotals & { key: string };
export type CPageQuery = { page: string; query: string; clicks: number; impressions: number; position: number };
export type CreatorResponse = {
  sources: Sources;
  site: string;
  network: string;
  /** @handle seen in the URLs (YouTube properties are named by channel id). */
  handle: string | null;
  range: Range;
  previousRange: Range;
  compare: "previous" | "yoy";
  searchType: SearchType;
  dataThrough: string;
  /** First day with any impressions in the last 16 months (web search); null when there's none. */
  dataStart: string | null;
  /** full: the comparison period is after the first day of data; partial: it starts before it; none: it's all before it. */
  previousCoverage: "full" | "partial" | "none";
  lite: boolean;
  totals: { current: CTotals; previous: CTotals };
  trend: (CTotals & { date: string })[];
  pages: { current: CRow[]; previous: CRow[] };
  queries: { current: CRow[]; previous: CRow[] };
  pageQueries: CPageQuery[];
  countries: CRow[];
  devices: CRow[];
  /** null when Google refused the breakdown for this property. */
  appearance: CRow[] | null;
  /** Current period, one entry per search type (null where Google refused it). */
  types: { type: SearchType; totals: CTotals | null }[];
  capped: boolean;
};

const ZERO: CTotals = { clicks: 0, impressions: 0, ctr: 0, position: 0 };
const tot = (rows: SARow[]): CTotals => (rows[0] ? { clicks: rows[0].clicks, impressions: rows[0].impressions, ctr: rows[0].ctr, position: rows[0].position } : { ...ZERO });
const toRow = (r: SARow): CRow => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });

/** First day with data per property, kept for 6 hours (it only changes once). */
const startCache = new Map<string, { at: number; date: string | null }>();

export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const site = p.get("site") || "";
    if (!isCreator(site)) throw new HttpError(400, "This view is for Search Console creator properties (social profiles) only.");
    const token = await getGoogleAccessToken(req);
    await assertSiteAccess(token, site);
    const days = parseDays(p.get("days"));
    const compare = parseCompare(p.get("compare"), days);
    const type = (TYPE_LABEL[p.get("type") || ""] ? p.get("type") : "web") as SearchType;
    const lite = p.get("lite") === "1";
    const info = creatorInfo(site);

    const rec = new Recorder();
    const system = `Google Search Console API (Search Analytics, creator property, ${TYPE_LABEL[type]})`;
    const explorer = { explorerUrl: GSC_EXPLORER, explorerLabel: "Rerun this request in Google's API Explorer" };
    const how = (r: Range, tab = "") =>
      `Search Console → choose ${site} → Performance → Search results. Set Search type to ${TYPE_LABEL[type]} and the dates to ${r.startDate} – ${r.endDate}.${tab ? ` Open the ${tab} tab.` : ""}`;
    const one = (id: string, label: string, body: SABody, breakdown?: "query" | "page" | "date", tab = "") =>
      rec.call(
        {
          id, label, system, endpoint: saEndpoint(site), request: saRequest(body), range: { startDate: body.startDate, endDate: body.endDate },
          verifyUrl: gscPerformanceUrl(site, body, breakdown), verifyLabel: "Open the same report in Search Console", verifyHow: how(body, tab), ...explorer,
        },
        () => searchAnalytics(token, site, body),
        (rows) => rows
      );
    const all = (id: string, label: string, body: SABody, breakdown: "query" | "page", tab: string) =>
      rec.call(
        {
          id, label, system, endpoint: saEndpoint(site),
          request: { ...saRequest({ ...body, rowLimit: 25000, startRow: 0 }), _note: "Repeated with startRow 25000 until fewer rows come back." },
          range: { startDate: body.startDate, endDate: body.endDate },
          verifyUrl: gscPerformanceUrl(site, body, breakdown), verifyLabel: "Open the same report in Search Console", verifyHow: how(body, tab), ...explorer,
        },
        () => searchAnalyticsAll(token, site, body),
        (rows) => rows
      );
    /** A breakdown Google may refuse for creator properties: null instead of failing the whole view. */
    const maybe = <T,>(run: Promise<T>) => run.catch(() => null);

    // 1. Dates: latest final day, and the first day Google has any data for this profile.
    const [{ current, previous, dataThrough }, dataStart] = await Promise.all([
      gscWindow(token, site, days, compare, type),
      (async () => {
        const hit = startCache.get(site);
        if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.date;
        const end = todayIn(GSC_TZ);
        const rows = await searchAnalytics(token, site, {
          startDate: addDays(end, -(MAX_DAYS - 1)), endDate: end, dimensions: ["date"], type: "web", dataState: "all", rowLimit: 1000,
        });
        const date = rows.filter((r) => r.impressions > 0).map((r) => r.keys[0]).sort()[0] || null;
        if (startCache.size > 200) startCache.clear();
        startCache.set(site, { at: Date.now(), date });
        return date;
      })(),
    ]);
    const previousCoverage: CreatorResponse["previousCoverage"] =
      !dataStart || previous.endDate < dataStart ? "none" : previous.startDate < dataStart ? "partial" : "full";
    const hasPrev = previousCoverage !== "none";
    const cur = { ...current, type };
    const prev = { ...previous, type };
    const none = Promise.resolve([] as SARow[]);

    if (lite) {
      const [tc, tp, pg, qu] = await Promise.all([
        one("creator.totals.current", "Totals (this period)", cur),
        hasPrev ? one("creator.totals.previous", "Totals (comparison period)", prev) : none,
        one("creator.pages.top", "Top URLs", { ...cur, dimensions: ["page"], rowLimit: 50 }, "page", "Posts / Videos"),
        one("creator.queries.top", "Top queries", { ...cur, dimensions: ["query"], rowLimit: 50 }, "query", "Queries"),
      ]);
      const pages = pg.map(toRow);
      const body: CreatorResponse = {
        sources: rec.sources, site, network: info.network, handle: handleFromUrls(site, pages.map((r) => r.key)),
        range: current, previousRange: previous, compare, searchType: type, dataThrough, dataStart, previousCoverage, lite: true,
        totals: { current: tot(tc), previous: tot(tp) }, trend: [], pages: { current: pages, previous: [] },
        queries: { current: qu.map(toRow), previous: [] }, pageQueries: [], countries: [], devices: [], appearance: null, types: [], capped: false,
      };
      return NextResponse.json(body);
    }

    // 2. Everything for the period (and the comparison period where Google has data for it).
    const [tc, tp, trend, pc, pp, qc, qp, pq, co, de, ap, ...byType] = await Promise.all([
      one("creator.totals.current", "Totals (this period)", cur),
      hasPrev ? one("creator.totals.previous", "Totals (comparison period)", prev) : none,
      one("creator.trend", "Clicks and impressions per day", { ...cur, dimensions: ["date"], rowLimit: 1000 }, "date", "Days"),
      all("creator.pages.current", "Every URL (this period)", { ...cur, dimensions: ["page"] }, "page", "Posts / Videos"),
      hasPrev ? all("creator.pages.previous", "Every URL (comparison period)", { ...prev, dimensions: ["page"] }, "page", "Posts / Videos") : none,
      all("creator.queries.current", "Every query (this period)", { ...cur, dimensions: ["query"] }, "query", "Queries"),
      hasPrev ? all("creator.queries.previous", "Every query (comparison period)", { ...prev, dimensions: ["query"] }, "query", "Queries") : none,
      all("creator.pageQueries", "Queries per URL (this period)", { ...cur, dimensions: ["page", "query"] }, "page", "Posts / Videos, then click a URL"),
      one("creator.countries", "Countries (this period)", { ...cur, dimensions: ["country"], rowLimit: 300 }, undefined, "Countries"),
      one("creator.devices", "Devices (this period)", { ...cur, dimensions: ["device"], rowLimit: 10 }, undefined, "Devices"),
      maybe(one("creator.appearance", "Search appearance (this period)", { ...cur, dimensions: ["searchAppearance"], rowLimit: 100 }, undefined, "Search appearance")),
      ...TYPES.map((t) =>
        maybe(
          rec.call(
            {
              id: `creator.type.${t}`, label: `${TYPE_LABEL[t]} search totals (this period)`, system: `Google Search Console API (Search Analytics, creator property, ${TYPE_LABEL[t]})`,
              endpoint: saEndpoint(site), request: saRequest({ ...current, type: t }), range: current,
              verifyUrl: gscPerformanceUrl(site, current), verifyLabel: "Open the same report in Search Console",
              verifyHow: `Search Console → Performance → Search results. Set Search type to ${TYPE_LABEL[t]} and the dates to ${current.startDate} – ${current.endDate}.`,
              ...explorer,
            },
            () => searchAnalytics(token, site, { ...current, type: t }),
            (rows) => rows
          )
        )
      ),
    ]);

    rec.computed("creator.kinds", "Brand, topic and look-alike queries", "Each query is sorted by its words: Brand = it contains the brand name (spaces and up to 1–2 typing mistakes allowed); Look-alike name = its first word starts with the same 6+ letters as the brand but is a different name; Topic = everything else. The brand name comes from the profile's handle and the website's GA4 property, plus any brand words added in the Queries tab.", ["creator.queries.current"]);
    rec.computed("creator.formats", "Content types", "Each URL is sorted by its address: Instagram /reel/ = Reel, /p/ = Post; YouTube /watch = Video, /shorts/ = Short, /@handle = Channel page; X /status/ = Post; the profile's own address = Profile page.", ["creator.pages.current"]);

    const pages = pc.map(toRow);
    const body: CreatorResponse = {
      sources: rec.sources,
      site,
      network: info.network,
      handle: handleFromUrls(site, pages.map((r) => r.key)),
      range: current,
      previousRange: previous,
      compare,
      searchType: type,
      dataThrough,
      dataStart,
      previousCoverage,
      lite: false,
      totals: { current: tot(tc), previous: tot(tp) },
      trend: trend.map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })).sort((a, b) => a.date.localeCompare(b.date)),
      pages: { current: pages, previous: pp.map(toRow) },
      queries: { current: qc.map(toRow), previous: qp.map(toRow) },
      pageQueries: pq.map((r) => ({ page: r.keys[0], query: r.keys[1], clicks: r.clicks, impressions: r.impressions, position: r.position })),
      countries: co.map(toRow),
      devices: de.map(toRow),
      appearance: ap ? ap.map(toRow) : null,
      types: TYPES.map((t, i) => ({ type: t, totals: byType[i] ? tot(byType[i] as SARow[]) : null })),
      capped: [pc, qc, pq].some((x) => x.length >= 50_000),
    };
    return NextResponse.json(body);
  } catch (e) {
    return fail(e);
  }
}
