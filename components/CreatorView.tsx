// components/CreatorView.tsx
"use client";
// The dashboard for Search Console creator properties (a brand's Instagram, YouTube or X profile, lib/creator.ts).
// Websites keep the usual tabs. A profile has no indexing, sitemaps, URL Inspection, crawl stats or GA4 of its own
// (website visits from the profile are left out of this view for now), so it gets its own tabs instead, built around
// what matters for a social profile in Google Search:
//   Profile summary: totals, what's going well, what needs attention and next steps (rules only, no AI)
//   Posts & videos: every URL Google showed (profile page, reels, posts, videos, shorts…) and the searches behind each
//   Searches: who found the profile: people naming the brand, people searching a subject, or people looking for a
//             different name that starts the same way
//   AI visibility: Google's AI Overviews and AI Mode linking to the profile (Generative AI report, copied weekly by the
//             team's Chrome extension; components/CreatorAi.tsx)
//   All social profiles: every creator property side by side
// Numbers come from /api/gsc/creator (Search Console) with Source buttons, like the rest of the dashboard.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Compare } from "@/lib/dates";
import type { CreatorResponse, CRow, CTotals } from "@/app/api/gsc/creator/route";
import {
  KIND_LABEL, PROFILE_TYPES, QUESTION, brandRoot, contentType, countryName, creatorInfo, creatorLabel, queryKind, squash, type QueryKind,
} from "@/lib/creator";
import { FRESH, cachedFetch } from "@/lib/clientCache";
import { downloadJson, fileSafe } from "@/lib/evidence";
import { SearchTrend } from "./Charts";
import CreatorAi from "./CreatorAi";
import { useGoogleUpdates } from "./googleUpdates";
import {
  Bars, DataTable, Delta, Kpis, PanelTitle, Section, SourcesProvider, SubTabs, downloadCsv, num, pct, pos, shortUrl, useSources,
  type Col, type KpiItem,
} from "./ui";

export type CreatorTab = "summary" | "posts" | "queries" | "ai" | "all";
export const CREATOR_TABS: { id: CreatorTab; label: string }[] = [
  { id: "summary", label: "Profile summary" },
  { id: "posts", label: "Posts & videos" },
  { id: "queries", label: "Searches" },
  { id: "ai", label: "AI visibility" },
  { id: "all", label: "All social profiles" },
];

/* ---------------- Saved in this browser ---------------- */

/** Handles seen in the data, so the property list can say "YouTube · @datademand" instead of a channel id. */
const NAMES_KEY = "dash:creatorNames";
/** Extra brand words per profile, typed in the Searches tab. */
const BRAND_KEY = "dash:creatorBrand";

function readObj(key: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
export const readCreatorNames = () => readObj(NAMES_KEY);
function rememberName(site: string, handle: string | null) {
  if (!handle) return;
  const all = readObj(NAMES_KEY);
  if (all[site] === handle) return;
  localStorage.setItem(NAMES_KEY, JSON.stringify({ ...all, [site]: handle }));
  window.dispatchEvent(new Event("creator:names"));
}

/* ---------------- Small helpers ---------------- */

const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const span = (r: { startDate: string; endDate: string }) => `${fmtShort(r.startDate)}–${fmtShort(r.endDate)}`;
const share = (a: number, b: number) => (b ? a / b : 0);
const title = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const quote = (list: string[]) => list.map((q) => `“${q}”`).join(", ").replace(/, ([^,]*)$/, " and $1");
/** "1 search", "140 searches". */
const n = (count: number, one: string, many = `${one}s`) => `${num(count)} ${count === 1 ? one : many}`;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const PRESETS = [7, 15, 30, 90, 180, 365, 480];

type PostRow = CTotals & {
  url: string; type: string; prevPosition: number | null; prevClicks: number; prevImpressions: number;
  topQuery: string; queries: number; status: "new" | "same";
};
type QueryRow = CTotals & { query: string; kind: QueryKind; kindLabel: string; prevPosition: number | null; prevImpressions: number; posts: number; status: "new" | "same" };
type Pointer = { id: string; text: ReactNode };
type Move = Pointer & { tab?: CreatorTab; csv?: { name: string; rows: Record<string, unknown>[] } };

function Change({ cur, prev }: { cur: number; prev: number | null }) {
  if (prev == null) return <span className="muted">new</span>;
  const v = +(cur - prev).toFixed(1);
  const cls = v > 0.05 ? "bad" : v < -0.05 ? "good" : "flat";
  return <span className={`delta ${cls}`}>{v > 0 ? `▼ ${v.toFixed(1)}` : v < 0 ? `▲ ${Math.abs(v).toFixed(1)}` : "0.0"}</span>;
}

/* ---------------- The view ---------------- */

export default function CreatorView({
  site, tab, onTab, days, compare, searchType, creatorSites, onOpenSite, onPickDays, reloadKey, canCapture = false,
}: {
  site: string;
  tab: CreatorTab;
  onTab: (t: CreatorTab) => void;
  days: number;
  compare: Compare;
  searchType: string;
  /** Every creator property this account can open. */
  creatorSites: string[];
  onOpenSite: (site: string) => void;
  onPickDays: (days: number) => void;
  /** Goes up when the top bar's Refresh is clicked. */
  reloadKey: number;
  /** Runs the weekly Search Console captures (can add profiles and capture their AI report from the AI tab). */
  canCapture?: boolean;
}) {
  const outer = useSources();
  const info = creatorInfo(site);
  const net = info.network;
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [loading, setLoading] = useState(false);
  const [extraBrand, setExtraBrand] = useState("");
  const lastReload = useRef(reloadKey);

  // Search Console numbers for this profile. A saved copy shows at once; Refresh always asks the server.
  useEffect(() => {
    let live = true;
    const force = reloadKey !== lastReload.current;
    lastReload.current = reloadKey;
    if (!force) setData(null);
    setError(null);
    setLoading(true);
    const q = new URLSearchParams({ site, days: String(days), compare, type: searchType });
    let shown = false;
    cachedFetch<CreatorResponse>(`/api/gsc/creator?${q}`, force ? 0 : FRESH.search, (d, info) => {
      if (!live) return;
      shown = true;
      setData(d);
      setUpdated(new Date(info.at));
      rememberName(site, d.handle);
    })
      .catch((e) => {
        if (live && !shown) setError(e instanceof Error ? e.message : "Couldn't load Search Console data for this profile");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [site, days, compare, searchType, reloadKey]);

  useEffect(() => {
    setExtraBrand(readObj(BRAND_KEY)[site] || "");
  }, [site]);
  const saveBrand = (v: string) => {
    setExtraBrand(v);
    localStorage.setItem(BRAND_KEY, JSON.stringify({ ...readObj(BRAND_KEY), [site]: v }));
  };

  /** The brand name(s) people would search: from the handle and typed words. */
  const autoRoots = useMemo(() => {
    const list = [info.handle, data?.handle]
      .filter(Boolean)
      .map((x) => brandRoot(String(x)));
    return Array.from(new Set(list)).filter((r) => r.length >= 4);
  }, [info.handle, data?.handle]);
  const typedRoots = useMemo(() => extraBrand.split(",").map(squash).filter((r) => r.length >= 3), [extraBrand]);
  const roots = useMemo(() => Array.from(new Set([...autoRoots, ...typedRoots])), [autoRoots, typedRoots]);

  const sources = useMemo(() => ({ ...outer, ...(data?.sources || {}) }), [outer, data]);
  const coverage = data?.previousCoverage || "none";
  const comparable = coverage === "full";

  /* ---------- Rows ---------- */

  const { posts, queries } = useMemo(() => {
    if (!data) return { posts: [] as PostRow[], queries: [] as QueryRow[] };
    const prevP = new Map(data.pages.previous.map((r) => [r.key, r]));
    const prevQ = new Map(data.queries.previous.map((r) => [r.key, r]));
    const byPage = new Map<string, { top: string; topImp: number; n: number }>();
    const postsPerQuery = new Map<string, number>();
    for (const r of data.pageQueries) {
      const g = byPage.get(r.page) || { top: "", topImp: -1, n: 0 };
      g.n++;
      if (r.impressions > g.topImp) {
        g.top = r.query;
        g.topImp = r.impressions;
      }
      byPage.set(r.page, g);
      postsPerQuery.set(r.query, (postsPerQuery.get(r.query) || 0) + 1);
    }
    const posts: PostRow[] = data.pages.current.map((r) => {
      const p = prevP.get(r.key);
      const g = byPage.get(r.key);
      return {
        url: r.key, type: contentType(net, r.key), clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position,
        prevPosition: p ? p.position : null, prevClicks: p?.clicks || 0, prevImpressions: p?.impressions || 0,
        topQuery: g?.top || "", queries: g?.n || 0, status: p ? "same" : "new",
      };
    });
    const queries: QueryRow[] = data.queries.current.map((r) => {
      const p = prevQ.get(r.key);
      const kind = queryKind(r.key, roots);
      return {
        query: r.key, kind, kindLabel: KIND_LABEL[kind], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position,
        prevPosition: p ? p.position : null, prevImpressions: p?.impressions || 0, posts: postsPerQuery.get(r.key) || 0, status: p ? "same" : "new",
      };
    });
    return { posts, queries };
  }, [data, net, roots]);

  const formats = useMemo(() => group(posts, (r) => r.type), [posts]);
  const kinds = useMemo(() => group(queries, (r) => r.kind), [queries]);

  const summary = useMemo(
    () => (data ? buildCreatorSummary({ data, posts, queries, formats, kinds, net, label: creatorLabel(site, data.handle), comparable }) : null),
    [data, posts, queries, formats, kinds, net, site, comparable]
  );

  const updates = useGoogleUpdates();
  const label = creatorLabel(site, data?.handle);
  const profileWord = net === "YouTube" ? "channel" : "profile";
  const maxCompare = data?.dataStart ? Math.floor((dayDiff(data.dataStart, data.dataThrough) + 1) / 2) : 0;
  const bestPreset = PRESETS.filter((d) => d <= maxCompare).pop() || 0;

  const evidence = () =>
    data &&
    downloadJson(`evidence-${fileSafe(site)}-${new Date().toISOString().slice(0, 10)}.json`, {
      about: "Every figure in the social profile view with the Google API request that produced it. Rerun any request in Google's API Explorer to reproduce the numbers.",
      exportedAt: new Date().toISOString(),
      searchConsoleProperty: site,
      periodDays: days,
      searchType,
      brandWords: roots,
      sources,
      data: { searchConsole: { ...data, sources: undefined } },
    });

  /* ---------- Shared header ---------- */

  const header = (
    <>
      {updated && data && (
        <p className="status-line" title="Every figure has a Source button showing the Google API call behind it.">
          {label} · Updated {updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · Search {span(data.range)} vs {span(data.previousRange)} · complete to{" "}
          {fmtShort(data.dataThrough)}
          {data.dataStart && ` · data since ${fmtShort(data.dataStart)}`}
          {loading && " · checking for newer numbers…"}
          {" · "}
          <button type="button" className="linkbtn" onClick={evidence}>Download evidence</button>
        </p>
      )}
      {error && <div className="notice error">{error}</div>}
      {!data && !error && tab !== "all" && <div className="notice">Loading Search Console data for {label}…</div>}
      {data && (tab === "summary" || tab === "posts" || tab === "queries") && !comparable && (
        <div className="notice" style={{ marginTop: 8 }}>
          {data.dataStart ? (
            <>
              Google started collecting Search Console data for this {profileWord} on <b>{fmt(data.dataStart)}</b>, so the comparison period (
              {span(data.previousRange)}) is {coverage === "partial" ? "only partly covered" : "empty"} and changes aren't shown.{" "}
              {bestPreset && bestPreset < days ? (
                <>
                  The longest period that can be compared now is the last {maxCompare} days.{" "}
                  <button type="button" className="linkbtn" onClick={() => onPickDays(bestPreset)}>
                    Switch to last {bestPreset} days
                  </button>
                </>
              ) : (
                "Comparisons appear once there's data for both periods."
              )}
            </>
          ) : (
            <>Search Console has no data for this {profileWord} yet, so there's nothing to compare.</>
          )}
        </div>
      )}
    </>
  );

  return (
    <SourcesProvider value={sources}>
      {header}

      {data && summary && tab === "summary" && (
        <SummaryTab
          data={data} summary={summary} posts={posts} formats={formats} kinds={kinds} comparable={comparable} updates={updates}
          profileWord={profileWord} onTab={onTab}
        />
      )}
      {data && tab === "posts" && <PostsTab data={data} posts={posts} comparable={comparable} net={net} />}
      {data && tab === "queries" && (
        <QueriesTab data={data} queries={queries} kinds={kinds} comparable={comparable} autoRoots={autoRoots} extraBrand={extraBrand} onBrand={saveBrand} />
      )}
      {tab === "ai" && (
        <CreatorAi
          site={site} net={net} label={label} profileWord={profileWord} data={data} canCapture={canCapture} creatorSites={creatorSites}
          names={readCreatorNames()}
        />
      )}
      {tab === "all" && (
        <AllProfiles sites={creatorSites} current={site} days={days} compare={compare} searchType={searchType} reloadKey={reloadKey} onOpen={onOpenSite} />
      )}
    </SourcesProvider>
  );
}

/* ---------------- Grouping ---------------- */

type Group = { key: string; clicks: number; impressions: number; count: number };
function group<T extends { clicks: number; impressions: number }>(rows: T[], keyOf: (r: T) => string): Group[] {
  const m = new Map<string, Group>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = m.get(k) || { key: k, clicks: 0, impressions: 0, count: 0 };
    g.clicks += r.clicks;
    g.impressions += r.impressions;
    g.count++;
    m.set(k, g);
  }
  return Array.from(m.values()).sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);
}

/* ---------------- Summary rules (no AI) ---------------- */

type SummaryIn = {
  data: CreatorResponse; posts: PostRow[]; queries: QueryRow[]; formats: Group[]; kinds: Group[]; net: string; label: string;
  comparable: boolean;
};
type CreatorSummary = { good: Pointer[]; bad: Pointer[]; moves: Move[] };

function buildCreatorSummary(x: SummaryIn): CreatorSummary {
  const { data, posts, queries, formats, kinds, net, comparable } = x;
  const good: Pointer[] = [];
  const bad: Pointer[] = [];
  const moves: Move[] = [];
  const c = data.totals.current;
  const p = data.totals.previous;
  const profileWord = net === "YouTube" ? "channel page" : "profile page";
  const pageImpr = posts.reduce((s, r) => s + r.impressions, 0);
  const profImpr = posts.filter((r) => PROFILE_TYPES.has(r.type)).reduce((s, r) => s + r.impressions, 0);
  const content = posts.filter((r) => !PROFILE_TYPES.has(r.type));
  const qImpr = queries.reduce((s, r) => s + r.impressions, 0);
  const kindOf = (k: QueryKind) => kinds.find((g) => g.key === k) || { key: k, clicks: 0, impressions: 0, count: 0 };
  const topic = kindOf("topic");
  const brand = kindOf("brand");
  const look = kindOf("lookalike");
  const minImpr = Math.max(5, Math.round(c.impressions * 0.01));
  const postCsv = (rows: PostRow[]) => rows.map((r) => ({ url: r.url, type: r.type, clicks: r.clicks, impressions: r.impressions, ctr: +(r.ctr * 100).toFixed(2), position: +r.position.toFixed(1), top_search: r.topQuery }));
  const queryCsv = (rows: QueryRow[]) => rows.map((r) => ({ search: r.query, kind: r.kindLabel, clicks: r.clicks, impressions: r.impressions, ctr: +(r.ctr * 100).toFixed(2), position: +r.position.toFixed(1) }));

  // Nothing shown at all
  if (!c.impressions) {
    bad.push({ id: "none", text: `Google didn't show anything from ${x.label} between ${fmt(data.range.startDate)} and ${fmt(data.range.endDate)}.` });
    moves.push({
      id: "none-move",
      text: `Link this ${net === "YouTube" ? "channel" : "profile"} from the website (header or footer, and the Organization schema's sameAs list) and from the brand's other profiles, and use the brand's full name in the profile name and bio, so Google can tie it to the brand and show it for brand searches.`,
    });
    return { good, bad, moves };
  }

  // Compared with the earlier period (only when Google has data for it)
  if (comparable) {
    const ch = (a: number, b: number) => (b ? (a - b) / b : a ? 1 : 0);
    const ci = ch(c.impressions, p.impressions);
    const cc = ch(c.clicks, p.clicks);
    if (ci >= 0.2) good.push({ id: "impr-up", text: `Impressions rose ${pct(ci, 0)} to ${num(c.impressions)} compared with ${span(data.previousRange)}.` });
    if (ci <= -0.2) bad.push({ id: "impr-down", text: `Impressions fell ${pct(-ci, 0)} to ${num(c.impressions)} compared with ${span(data.previousRange)}.` });
    if (cc >= 0.2 && c.clicks >= 5) good.push({ id: "clicks-up", text: `Clicks rose ${pct(cc, 0)} to ${num(c.clicks)}.` });
    if (cc <= -0.2 && p.clicks >= 5) bad.push({ id: "clicks-down", text: `Clicks fell ${pct(-cc, 0)} to ${num(c.clicks)}.` });
    const fresh = content.filter((r) => r.status === "new" && r.impressions >= minImpr);
    if (fresh.length) good.push({ id: "new-posts", text: `${n(fresh.length, "post or video", "posts or videos")} started showing in Google this period, led by ${shortUrl(fresh.sort((a, b) => b.impressions - a.impressions)[0].url)}.` });
  }

  // Where the impressions go: the profile page or the content
  const profShare = share(profImpr, pageImpr);
  if (pageImpr >= 20 && profShare >= 0.6) {
    bad.push({ id: "profile-heavy", text: `${pct(profShare, 0)} of impressions went to the ${profileWord} itself; posts and videos got ${pct(1 - profShare, 0)}.` });
    moves.push({
      id: "profile-heavy-move",
      text: `Google mostly shows the ${profileWord} rather than single posts or videos. To get those found as well, give each one a title and first caption line that use the words people search for (see the Topic searches in the Searches tab).`,
      tab: "queries",
    });
  } else if (content.length && share(pageImpr - profImpr, pageImpr) >= 0.6) {
    const topFormat = formats.find((f) => !PROFILE_TYPES.has(f.key));
    const topShare = topFormat ? share(topFormat.impressions, pageImpr - profImpr) : 0;
    const mix = !topFormat ? "" : topShare >= 0.995 ? `; all of them ${topFormat.key.toLowerCase()}s` : `; ${topFormat.key.toLowerCase()}s got ${pct(topShare, 0)} of their impressions`;
    good.push({ id: "content-shows", text: `${n(content.length, "post or video", "posts or videos")} showed in Google, not just the ${profileWord}${mix}.` });
  }

  // Top 3 positions
  const top3 = content.filter((r) => r.position <= 3 && r.impressions >= minImpr);
  if (top3.length) good.push({ id: "top3", text: `${n(top3.length, "post or video", "posts or videos")} rank in the top 3 for their searches, such as ${shortUrl(top3.sort((a, b) => b.impressions - a.impressions)[0].url)}.` });

  // Found through a subject vs the name
  const topicRows = queries.filter((q) => q.kind === "topic").sort((a, b) => b.impressions - a.impressions);
  if (topicRows.length && qImpr >= 50 && share(topic.impressions, qImpr) >= 0.3) {
    good.push({
      id: "topic-share",
      text: `${pct(share(topic.impressions, qImpr), 0)} of the impressions from listed searches came from people searching a subject rather than the brand name.`,
    });
  }
  if (topicRows.length) {
    moves.push({
      id: "topics",
      text: `People found ${x.label} through ${n(topicRows.length, "subject search", "subject searches")}, such as ${quote(topicRows.slice(0, 3).map((q) => q.query))}. Post more on these subjects, and link each post to the matching page on the website.`,
      tab: "queries",
      csv: { name: `topic-searches-${fileSafe(data.site)}.csv`, rows: queryCsv(topicRows) },
    });
  } else if (brand.impressions) {
    bad.push({ id: "brand-only", text: "Every search that showed this profile used the brand name: nobody found it through a subject yet." });
    moves.push({
      id: "brand-only-move",
      text: "Use subject words (what the post is about, the market or the problem) in titles, captions and descriptions, so the content can show for searches beyond the brand name.",
      tab: "queries",
    });
  }

  // Look-alike names
  const lookRows = queries.filter((q) => q.kind === "lookalike").sort((a, b) => b.impressions - a.impressions);
  if (lookRows.length && share(look.impressions, qImpr) >= 0.1) {
    bad.push({
      id: "lookalike",
      text: `${pct(share(look.impressions, qImpr), 0)} of search impressions came from searches for other names that start like the brand's, such as ${quote(lookRows.slice(0, 2).map((q) => q.query))}. Those people were looking for someone else.`,
    });
    moves.push({
      id: "lookalike-move",
      text: "Don't count look-alike searches as interest in the brand. Using the brand's full name in the profile name and bio helps Google tell it apart from similar names.",
      tab: "queries",
      csv: { name: `lookalike-searches-${fileSafe(data.site)}.csv`, rows: queryCsv(lookRows) },
    });
  }

  // On page one but not clicked
  const noClick = posts.filter((r) => r.position <= 10 && r.clicks === 0 && r.impressions >= minImpr).sort((a, b) => b.impressions - a.impressions);
  if (noClick.length) {
    const t = noClick[0];
    bad.push({ id: "no-click", text: `${n(noClick.length, "URL")} ${noClick.length === 1 ? "was" : "were"} on Google's first page (average position 10 or better) but got no clicks, e.g. ${shortUrl(t.url)}: ${num(t.impressions)} impressions at position ${pos(t.position)}.` });
    moves.push({
      id: "no-click-move",
      text: "For posts that show on page one without clicks, make the cover image or thumbnail and the first line of the caption or title say plainly what the post is about. Google shows those in the result.",
      tab: "posts",
      csv: { name: `page-one-no-clicks-${fileSafe(data.site)}.csv`, rows: postCsv(noClick) },
    });
  }

  // Just off page one
  const page2 = posts.filter((r) => r.position > 10 && r.position <= 20 && r.impressions >= minImpr).sort((a, b) => b.impressions - a.impressions);
  if (page2.length) {
    moves.push({
      id: "page2",
      text: `${n(page2.length, "URL")} ${page2.length === 1 ? "sits" : "sit"} just off page one (positions 11–20), led by ${shortUrl(page2[0].url)}. These are the closest to page one: make their titles and descriptions match the search, and link to them from the website's matching page.`,
      tab: "posts",
      csv: { name: `positions-11-20-${fileSafe(data.site)}.csv`, rows: postCsv(page2) },
    });
  }

  return { good, bad, moves };
}

/* ---------------- Tabs ---------------- */

function SummaryTab({
  data, summary, posts, formats, kinds, comparable, updates, profileWord, onTab,
}: {
  data: CreatorResponse; summary: CreatorSummary; posts: PostRow[]; formats: Group[]; kinds: Group[]; comparable: boolean;
  updates: ReturnType<typeof useGoogleUpdates>; profileWord: string; onTab: (t: CreatorTab) => void;
}) {
  const c = data.totals.current, p = data.totals.previous;
  const noPrev = data.dataStart ? `no data before ${fmtShort(data.dataStart)}` : "no data";
  const d = (node: ReactNode) => (comparable ? node : undefined);
  const s = (txt?: string) => (comparable ? txt : txt ? `${txt} · ${noPrev}` : noPrev);
  const content = posts.filter((r) => !PROFILE_TYPES.has(r.type));
  const qImpr = kinds.reduce((t, g) => t + g.impressions, 0);
  const topicImpr = kinds.find((g) => g.key === "topic")?.impressions || 0;
  const items: KpiItem[] = [
    { label: "Clicks", source: ["creator.totals.current", "creator.totals.previous"], value: num(c.clicks), delta: d(<Delta cur={c.clicks} prev={p.clicks} />), sub: s() },
    { label: "Impressions", source: ["creator.totals.current", "creator.totals.previous"], value: num(c.impressions), delta: d(<Delta cur={c.impressions} prev={p.impressions} />), sub: s() },
    { label: "CTR", source: ["creator.totals.current"], value: pct(c.ctr, 2), delta: d(<Delta cur={c.ctr * 100} prev={p.ctr * 100} asPoints />) },
    { label: "Avg. position", source: ["creator.totals.current"], value: pos(c.position), delta: d(<Delta cur={c.position} prev={p.position} invert asPoints />) },
    { label: "Posts & videos seen", source: ["creator.pages.current", "creator.formats"], value: num(content.length), sub: `plus ${posts.length - content.length ? `the ${profileWord}` : `no ${profileWord}`}` },
    { label: "Found by subject", source: ["creator.queries.current", "creator.kinds"], value: pct(share(topicImpr, qImpr), 0), sub: "of search impressions (not the brand name)" },
  ];
  const typeRows = data.types.filter((t) => t.totals && t.totals.impressions > 0);
  const total = (rows: CRow[]) => rows.reduce((t, r) => t + r.impressions, 0);
  /** Bars show impressions; clicks go in the label so the numbers stay on one line. */
  const bar = (name: string, g: { impressions: number; clicks: number }) => ({ label: g.clicks ? `${name} · ${n(g.clicks, "click")}` : name, value: g.impressions });
  const byImpr = (rows: CRow[]) => [...rows].sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);

  const list = (rows: Pointer[], cls: string, empty: string) =>
    rows.length ? (
      <ul className={`sum-list ${cls}`}>
        {rows.map((r) => (
          <li key={r.id}>{r.text}</li>
        ))}
      </ul>
    ) : (
      <p className="sum-empty">{empty}</p>
    );

  return (
    <>
      <section className="section">
        <div className="sum-head">
          <h2>Summary</h2>
        </div>
        <p className="status-line">
          {span(data.range)}
          {comparable ? ` vs ${span(data.previousRange)}` : ""} · rules only, from the numbers below
        </p>
        <div className="sum-grid">
          <div className="panel">
            <h3>Going well</h3>
            {list(summary.good, "sum-good", "Nothing stands out yet.")}
          </div>
          <div className="panel">
            <h3>Needs attention</h3>
            {list(summary.bad, "sum-bad", "Nothing needs attention this period.")}
          </div>
        </div>
        {summary.moves.length > 0 && (
          <div className="panel" style={{ marginTop: 12 }}>
            <h3>Next steps</h3>
            <ul className="sum-list sum-moves">
              {summary.moves.map((m) => (
                <li key={m.id}>
                  {m.text}
                  {(m.tab || m.csv) && (
                    <div className="sum-study">
                      {m.csv && m.csv.rows.length > 0 && (
                        <button type="button" className="linkbtn" onClick={() => m.csv && downloadCsv(m.csv.name, m.csv.rows)}>
                          Download CSV ({m.csv.rows.length.toLocaleString()})
                        </button>
                      )}
                      {m.tab && (
                        <button type="button" className="linkbtn" onClick={() => m.tab && onTab(m.tab)}>
                          Open {CREATOR_TABS.find((t) => t.id === m.tab)?.label}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <Section
        title="Search performance"
        lede={`How the ${profileWord} and its content showed in Google Search, ${data.range.startDate} to ${data.range.endDate}. Search type: ${title(data.searchType)}.`}
      >
        <Kpis items={items} />
        <div className="panel" style={{ marginTop: 12 }}>
          <PanelTitle source={["creator.trend"]}>Clicks and impressions</PanelTitle>
          {data.trend.length ? <SearchTrend data={data.trend} events={updates} /> : <p className="muted">No days with data in this period.</p>}
        </div>
      </Section>

      <Section
        title="What Google shows and who searched"
        lede="Impressions by the content Google showed (from each URL's address), and by whether people searched the brand name, a subject, or a different name that starts the same way. One search can show several posts, so URL impressions add up to more than the totals; Google hides rare searches, so search impressions add up to less."
      >
        <div className="grid-2">
          <div className="panel">
            <PanelTitle source={["creator.pages.current", "creator.formats"]}>Content type</PanelTitle>
            {formats.length ? <Bars items={formats.map((f) => bar(`${f.key} (${f.count})`, f))} /> : <p className="muted">No URLs.</p>}
            <button type="button" className="linkbtn" style={{ marginTop: 8 }} onClick={() => onTab("posts")}>See every post and video</button>
          </div>
          <div className="panel">
            <PanelTitle source={["creator.queries.current", "creator.kinds"]}>Who searched</PanelTitle>
            {kinds.length ? (
              <Bars items={kinds.map((k) => bar(`${KIND_LABEL[k.key as QueryKind]} (${k.count})`, k))} />
            ) : (
              <p className="muted">Google listed no searches. It hides rare searches for privacy.</p>
            )}
            <button type="button" className="linkbtn" style={{ marginTop: 8 }} onClick={() => onTab("queries")}>See every search</button>
          </div>
        </div>
      </Section>

      <Section title="Where and how" lede="Impressions by search type, by how the results appeared, and by the countries and devices of the people who saw them.">
        <div className="grid-2">
          <div className="panel">
            <PanelTitle source={data.types.map((t) => `creator.type.${t.type}`)}>Search type</PanelTitle>
            {typeRows.length ? (
              <Bars items={typeRows.map((t) => bar(`${title(t.type)} search`, t.totals!))} />
            ) : (
              <p className="muted">No impressions in any search type.</p>
            )}
          </div>
          <div className="panel">
            <PanelTitle source={["creator.appearance"]}>Search appearance</PanelTitle>
            {data.appearance == null ? (
              <p className="muted">Google didn't return this breakdown for this profile.</p>
            ) : data.appearance.length ? (
              <Bars items={byImpr(data.appearance).map((r) => bar(title(r.key), r))} />
            ) : (
              <p className="muted">No special result types (only standard results).</p>
            )}
          </div>
          <div className="panel">
            <PanelTitle source={["creator.countries"]}>Countries</PanelTitle>
            {data.countries.length ? (
              <>
                <Bars items={byImpr(data.countries).slice(0, 10).map((r) => bar(countryName(r.key), r))} />
                {data.countries.length > 10 && <p className="muted" style={{ marginTop: 6 }}>Top 10 of {data.countries.length} countries ({num(total(data.countries))} impressions).</p>}
              </>
            ) : (
              <p className="muted">No countries listed.</p>
            )}
          </div>
          <div className="panel">
            <PanelTitle source={["creator.devices"]}>Devices</PanelTitle>
            {data.devices.length ? <Bars items={byImpr(data.devices).map((r) => bar(title(r.key), r))} /> : <p className="muted">No devices listed.</p>}
          </div>
        </div>
      </Section>
    </>
  );
}

type PostView = "all" | "content" | "noclick" | "page2" | "new";

function PostsTab({ data, posts, comparable, net }: { data: CreatorResponse; posts: PostRow[]; comparable: boolean; net: string }) {
  const [view, setView] = useState<PostView>("all");
  const [open, setOpen] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [open]);
  const minImpr = Math.max(5, Math.round(data.totals.current.impressions * 0.01));
  const rows = useMemo(() => {
    switch (view) {
      case "content":
        return posts.filter((r) => !PROFILE_TYPES.has(r.type));
      case "noclick":
        return posts.filter((r) => r.position <= 10 && r.clicks === 0 && r.impressions >= minImpr);
      case "page2":
        return posts.filter((r) => r.position > 10 && r.position <= 20);
      case "new":
        return posts.filter((r) => r.status === "new");
      default:
        return posts;
    }
  }, [posts, view, minImpr]);
  const openRows = useMemo(
    () => (open ? data.pageQueries.filter((r) => r.page === open).map((r) => ({ ...r, ctr: share(r.clicks, r.impressions) })) : []),
    [data, open]
  );

  const cols: Col<PostRow>[] = [
    { key: "type", label: "Type" },
    {
      key: "url",
      label: "URL",
      render: (r) => (
        <a href={r.url} target="_blank" rel="noreferrer" title="Open on the network">
          {shortUrl(r.url)}
        </a>
      ),
    },
    { key: "clicks", label: "Clicks", num: true, render: (r) => num(r.clicks) },
    { key: "impressions", label: "Impressions", num: true, render: (r) => num(r.impressions) },
    { key: "ctr", label: "CTR", num: true, render: (r) => pct(r.ctr, 2) },
    { key: "position", label: "Position", num: true, render: (r) => pos(r.position) },
    ...(comparable
      ? ([
          { key: "prevPosition", label: "Previous", num: true, render: (r) => pos(r.prevPosition) },
          { key: "status", label: "Change", num: true, render: (r) => <Change cur={r.position} prev={r.prevPosition} /> },
        ] as Col<PostRow>[])
      : []),
    { key: "topQuery", label: "Top search" },
    {
      key: "queries",
      label: "Searches",
      num: true,
      render: (r) =>
        r.queries ? (
          <button type="button" className="linkbtn" onClick={() => setOpen(r.url)} title="List the searches this URL showed for">
            {num(r.queries)}
          </button>
        ) : (
          "0"
        ),
    },
  ];
  const qCols: Col<(typeof openRows)[number]>[] = [
    { key: "query", label: "Search" },
    { key: "clicks", label: "Clicks", num: true, render: (r) => num(r.clicks) },
    { key: "impressions", label: "Impressions", num: true, render: (r) => num(r.impressions) },
    { key: "ctr", label: "CTR", num: true, render: (r) => pct(r.ctr, 2) },
    { key: "position", label: "Position", num: true, render: (r) => pos(r.position) },
  ];
  const options: { id: PostView; label: string }[] = [
    { id: "all", label: `Everything (${posts.length})` },
    { id: "content", label: `Posts & videos only (${posts.filter((r) => !PROFILE_TYPES.has(r.type)).length})` },
    { id: "noclick", label: "Page one, no clicks" },
    { id: "page2", label: "Positions 11–20" },
    ...(comparable ? [{ id: "new" as PostView, label: "New this period" }] : []),
  ];

  return (
    <Section
      title="Posts & videos in Google"
      source={["creator.pages.current"]}
      lede={`Every ${net} URL Google showed in ${span(data.range)}: the ${net === "YouTube" ? "channel page" : "profile page"}, and each ${net === "YouTube" ? "video and short" : net === "Instagram" ? "reel and post" : "post"}. Click the number of searches to see what people searched. Google hides rare searches, so a URL's searches can add up to less than its total.`}
    >
      <SubTabs value={view} onChange={setView} options={options} />
      {view === "noclick" && <p className="muted" style={{ marginTop: 0 }}>Average position 10 or better, at least {minImpr} impressions, no clicks: the result was seen but not chosen.</p>}
      <DataTable rows={rows} cols={cols} initialSort="impressions" csvName={`posts-${fileSafe(data.site)}.csv`} source={["creator.pages.current"]} empty="No URLs in this list." />
      {open && (
        <div className="panel" style={{ marginTop: 12, scrollMarginTop: 120 }} ref={panel}>
          <PanelTitle source={["creator.pageQueries"]}>{`Searches for ${shortUrl(open)}`}</PanelTitle>
          <button type="button" className="linkbtn" onClick={() => setOpen(null)} style={{ marginBottom: 8 }}>Close</button>
          <DataTable rows={openRows} cols={qCols} initialSort="impressions" pageSize={15} csvName={`searches-${fileSafe(shortUrl(open))}.csv`} empty="Google listed no searches for this URL." />
        </div>
      )}
      {data.capped && <div className="notice" style={{ marginTop: 8 }}>The lists hit the API's 50,000-row limit, so the least-seen rows are left out.</div>}
    </Section>
  );
}

type QueryView = "all" | QueryKind | "questions" | "new";

function QueriesTab({
  data, queries, kinds, comparable, autoRoots, extraBrand, onBrand,
}: {
  data: CreatorResponse; queries: QueryRow[]; kinds: Group[]; comparable: boolean; autoRoots: string[]; extraBrand: string; onBrand: (v: string) => void;
}) {
  const [view, setView] = useState<QueryView>("all");
  const [draft, setDraft] = useState(extraBrand);
  useEffect(() => setDraft(extraBrand), [extraBrand]);
  const rows = useMemo(() => {
    if (view === "all") return queries;
    if (view === "questions") return queries.filter((q) => QUESTION.test(q.query));
    if (view === "new") return queries.filter((q) => q.status === "new");
    return queries.filter((q) => q.kind === view);
  }, [queries, view]);
  const k = (key: QueryKind) => kinds.find((g) => g.key === key) || { key, clicks: 0, impressions: 0, count: 0 };
  const qImpr = kinds.reduce((t, g) => t + g.impressions, 0);
  const kpi = (key: QueryKind, sub: string): KpiItem => ({
    label: `${KIND_LABEL[key]} searches`,
    source: ["creator.queries.current", "creator.kinds"],
    value: num(k(key).count),
    sub: `${n(k(key).impressions, "impression")} (${pct(share(k(key).impressions, qImpr), 0)}) · ${n(k(key).clicks, "click")} · ${sub}`,
  });
  const cols: Col<QueryRow>[] = [
    { key: "query", label: "Search" },
    { key: "kindLabel", label: "Kind" },
    { key: "clicks", label: "Clicks", num: true, render: (r) => num(r.clicks) },
    { key: "impressions", label: "Impressions", num: true, render: (r) => num(r.impressions) },
    { key: "ctr", label: "CTR", num: true, render: (r) => pct(r.ctr, 2) },
    { key: "position", label: "Position", num: true, render: (r) => pos(r.position) },
    ...(comparable
      ? ([
          { key: "prevPosition", label: "Previous", num: true, render: (r) => pos(r.prevPosition) },
          { key: "status", label: "Change", num: true, render: (r) => <Change cur={r.position} prev={r.prevPosition} /> },
        ] as Col<QueryRow>[])
      : []),
    { key: "posts", label: "URLs", num: true, render: (r) => num(r.posts) },
  ];
  const options: { id: QueryView; label: string }[] = [
    { id: "all", label: `All (${queries.length})` },
    { id: "topic", label: `Topic (${k("topic").count})` },
    { id: "brand", label: `Brand (${k("brand").count})` },
    { id: "lookalike", label: `Look-alike names (${k("lookalike").count})` },
    { id: "questions", label: "Questions" },
    ...(comparable ? [{ id: "new" as QueryView, label: "New this period" }] : []),
  ];

  return (
    <>
      <Section
        title="Who searched"
        lede="Brand: the search names the brand (spaces and small typing mistakes allowed). Topic: people found the profile through a subject; these show what content Google connects it with. Look-alike name: a different name that starts like the brand's, so people looking for someone else."
      >
        <Kpis items={[kpi("topic", "found by subject"), kpi("brand", "searched the name"), kpi("lookalike", "looking for someone else")]} />
        <div className="panel" style={{ marginTop: 12 }}>
          <h3 style={{ marginBottom: 6 }}>Brand name used to sort searches</h3>
          <p className="muted" style={{ margin: "0 0 8px" }}>
            From the handle{autoRoots.length ? "" : " (none found)"}: <b>{autoRoots.join(", ") || "–"}</b>. Add other names or
            spellings people use for the brand, separated by commas. Saved in this browser for this profile.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onBrand(draft);
            }}
            style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. kings research, kings market" aria-label="More brand words" style={{ flex: "1 1 280px", minWidth: 0 }} />
            <button className="btn" type="submit" disabled={draft === extraBrand}>Save</button>
          </form>
        </div>
      </Section>
      <Section title="Every search" source={["creator.queries.current"]} lede={`${span(data.range)}. Google hides rare searches for privacy, so these add up to less than the profile's totals.`}>
        <SubTabs value={view} onChange={setView} options={options} />
        <DataTable rows={rows} cols={cols} initialSort="impressions" csvName={`searches-${fileSafe(data.site)}.csv`} source={["creator.queries.current", "creator.kinds"]} empty="No searches in this list." />
      </Section>
    </>
  );
}

type ProfileRow = {
  site: string; label: string; network: string; clicks: number; impressions: number; ctr: number; position: number;
  topUrl: string; topQuery: string; dataStart: string; status: string;
};

function AllProfiles({
  sites, current, days, compare, searchType, reloadKey, onOpen,
}: { sites: string[]; current: string; days: number; compare: Compare; searchType: string; reloadKey: number; onOpen: (s: string) => void }) {
  const [res, setRes] = useState<Record<string, CreatorResponse | string>>({});
  const lastReload = useRef(reloadKey);
  useEffect(() => {
    let live = true;
    const force = reloadKey !== lastReload.current;
    lastReload.current = reloadKey;
    if (!force) setRes({});
    for (const s of sites) {
      const q = new URLSearchParams({ site: s, days: String(days), compare, type: searchType, lite: "1" });
      let shown = false;
      cachedFetch<CreatorResponse>(`/api/gsc/creator?${q}`, force ? 0 : FRESH.search, (d) => {
        if (!live) return;
        shown = true;
        setRes((r) => ({ ...r, [s]: d }));
        rememberName(s, d.handle);
      }).catch((e) => {
        if (live && !shown) setRes((r) => ({ ...r, [s]: e instanceof Error ? e.message : "failed" }));
      });
    }
    return () => {
      live = false;
    };
  }, [sites, days, compare, searchType, reloadKey]);

  const rows: ProfileRow[] = sites.map((s) => {
    const d = res[s];
    const ok = d && typeof d !== "string" ? d : null;
    const t = ok?.totals.current;
    return {
      site: s, label: creatorLabel(s, ok?.handle), network: creatorInfo(s).short, clicks: t?.clicks ?? 0, impressions: t?.impressions ?? 0,
      ctr: t?.ctr ?? 0, position: t?.position ?? 0, topUrl: ok?.pages.current[0]?.key || "", topQuery: ok?.queries.current[0]?.key || "",
      dataStart: ok?.dataStart || "", status: !d ? "loading…" : typeof d === "string" ? d : "",
    };
  });
  const loaded = rows.filter((r) => !r.status);
  const sum = loaded.reduce((t, r) => ({ clicks: t.clicks + r.clicks, impressions: t.impressions + r.impressions }), { clicks: 0, impressions: 0 });
  const best = [...loaded].sort((a, b) => b.impressions - a.impressions)[0];
  const range = Object.values(res).find((d): d is CreatorResponse => typeof d !== "string")?.range;
  const cols: Col<ProfileRow>[] = [
    {
      key: "label",
      label: "Profile",
      render: (r) =>
        r.site === current ? (
          <b>{r.label} (open)</b>
        ) : (
          <button type="button" className="linkbtn" style={{ fontSize: 14 }} onClick={() => onOpen(r.site)}>
            {r.label}
          </button>
        ),
    },
    { key: "clicks", label: "Clicks", num: true, render: (r) => (r.status ? r.status : num(r.clicks)) },
    { key: "impressions", label: "Impressions", num: true, render: (r) => (r.status ? "" : num(r.impressions)) },
    { key: "ctr", label: "CTR", num: true, render: (r) => (r.status || !r.impressions ? "–" : pct(r.ctr, 2)) },
    { key: "position", label: "Avg. position", num: true, render: (r) => (r.status || !r.impressions ? "–" : pos(r.position)) },
    { key: "topUrl", label: "Top URL", render: (r) => (r.topUrl ? <a href={r.topUrl} target="_blank" rel="noreferrer">{shortUrl(r.topUrl)}</a> : "–") },
    { key: "topQuery", label: "Top search" },
    { key: "dataStart", label: "Data since", render: (r) => (r.dataStart ? fmtShort(r.dataStart) : r.status ? "" : "no data") },
  ];
  return (
    <Section
      title="All social profiles"
      lede={`Every Search Console creator property this account can open${range ? `, ${span(range)}` : ""}. Click a profile to open it. Top URL and top search are by clicks, then impressions, as Google lists them.`}
    >
      <Kpis
        items={[
          { label: "Profiles", value: num(sites.length), sub: `${loaded.length} loaded` },
          { label: "Clicks, all profiles", value: num(sum.clicks) },
          { label: "Impressions, all profiles", value: num(sum.impressions) },
          { label: "Most seen", value: best && best.impressions ? best.label : "–", sub: best && best.impressions ? `${num(best.impressions)} impressions` : undefined },
        ]}
      />
      <div style={{ marginTop: 12 }}>
        <DataTable rows={rows} cols={cols} initialSort="impressions" csvName="social-profiles.csv" pageSize={50} />
      </div>
    </Section>
  );
}
