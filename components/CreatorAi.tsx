// components/CreatorAi.tsx
"use client";
// The "AI visibility" tab of a social profile (sc-creator-profile:…, lib/creator.ts): how often Google's AI Overviews and
// AI Mode linked to the profile's posts and videos, and how often people clicked, from Search Console's Generative AI
// report. Google has no API for that report, so the team's Chrome extension (1.3.0 or later) copies it once a week, as it
// does for websites, and /api/capture saves it in the profile's Google Sheet. This tab only shows what's saved; capture
// accounts can also add profiles to the weekly captures and capture them right away.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { CreatorResponse } from "@/app/api/gsc/creator/route";
import type { Source, Sources } from "@/lib/types";
import { loadAi, useAiStore } from "@/lib/aiImpressions";
import { aiClickSum, aiSum, latestAiSnapshot } from "@/lib/aiStore";
import { addDays } from "@/lib/dates";
import { PROFILE_TYPES, contentType, creatorLabel, type Network } from "@/lib/creator";
import { FRESH, cachedFetch } from "@/lib/clientCache";
import UpdatedBy, { viaOf, type UpdateEntry } from "./UpdatedBy";
import { askExtension } from "./WeeklyCaptures";
import { Bars, DataTable, Delta, Kpis, PanelTitle, Section, SourcesProvider, num, pct, useSources, type Col, type KpiItem } from "./ui";

const axis = { fontSize: 12, fill: "#5b6573" };
const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtRange = (a: string, b: string) => `${fmt(a)} – ${fmt(b)}`;
const plural = (count: number, one: string, many = `${one}s`) => `${num(count)} ${count === 1 ? one : many}`;

type Row = { url: string; type: string; impressions: number; clicks: number | null; share: number };
const COLS: Col<Row>[] = [
  { key: "url", label: "Post, video or page", url: true },
  { key: "type", label: "Type" },
  { key: "impressions", label: "AI impressions", num: true, render: (r) => num(r.impressions) },
  { key: "clicks", label: "AI clicks", num: true, render: (r) => (r.clicks == null ? "–" : num(r.clicks)) },
  { key: "share", label: "Share of listed", num: true, render: (r) => pct(r.share) },
];

/* ---------------- Capturing (capture accounts only) ---------------- */

type Weekly = { configured?: boolean; weekly?: boolean; why?: string };
type ExtAi = { ok?: boolean; okAt?: number; triedAt?: number; message?: string } | null;
type ExtStatus = { running: boolean; now: string; error?: string; waiting?: number; sites?: Record<string, { ai?: ExtAi }> };
type Run = { startedAt: number; sites: string[]; status: ExtStatus | null; done: boolean };
const RUN_LIMIT = 25 * 60e3;

function aiState(site: string, run: Run): { text: string; tone: "good" | "bad" | "flat" } {
  const r = run.status?.sites?.[site]?.ai;
  if (r?.okAt && r.okAt >= run.startedAt) return { text: r.message ? `Saved · ${r.message}` : "Saved", tone: "good" };
  if (r?.triedAt && r.triedAt >= run.startedAt && r.ok === false) return { text: `Failed: ${r.message || "unknown error"}`, tone: "bad" };
  if (run.status?.running && run.status.now.includes(site)) return { text: "Working…", tone: "flat" };
  return { text: run.done ? "Not captured" : "Waiting", tone: "flat" };
}

function CapturePanel({ site, sites, names, onSaved }: { site: string; sites: string[]; names: Record<string, string>; onSaved: () => void }) {
  const [weekly, setWeekly] = useState<Weekly | null>(null);
  const [ext, setExt] = useState<"checking" | "ready" | "old" | "missing">("checking");
  const [version, setVersion] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const label = (s: string) => creatorLabel(s, names[s]);

  useEffect(() => {
    setWeekly(null);
    setRun(null);
    setNote(null);
    setErr(null);
    cachedFetch<Weekly>(`/api/captures?site=${encodeURIComponent(site)}`, FRESH.sheets, (j) => setWeekly(j)).catch(() => setWeekly({}));
  }, [site]);

  // Is the extension here, and new enough for social profiles (1.3.0 answers the ping with profiles: true)?
  useEffect(() => {
    let live = true;
    askExtension("ping").then((r) => {
      if (!live) return;
      setVersion(r?.version || "");
      setExt(!r ? "missing" : r.profiles ? "ready" : "old");
    });
    return () => {
      live = false;
    };
  }, []);

  // Follow a capture started here.
  const following = !!run && !run.done;
  useEffect(() => {
    if (!following || !run) return;
    let live = true;
    const list = run.sites;
    const t = setInterval(async () => {
      const s = (await askExtension("status", { sites: list })) as ExtStatus | null;
      if (!live) return;
      setRun((cur) => {
        if (!cur || cur.done) return cur;
        const status = s || cur.status;
        const elapsed = Date.now() - cur.startedAt;
        const tried = (x: string) => (status?.sites?.[x]?.ai?.triedAt || 0) >= cur.startedAt;
        const idle = !!status && !status.running && !status.waiting;
        const finished = idle && cur.sites.every(tried);
        const stalled = idle && elapsed > 30_000 && !cur.sites.some(tried);
        return { ...cur, status, done: finished || stalled || elapsed > RUN_LIMIT };
      });
    }, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [following, run?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const runDone = !!run?.done;
  useEffect(() => {
    if (runDone) onSaved();
  }, [runDone, onSaved]);

  /** Adds the profiles to the weekly captures (the server checks each one's access), then asks the extension for their AI report. */
  const capture = async (list: string[]) => {
    setBusy(true);
    setNote(null);
    setErr(null);
    try {
      let added = 0;
      for (const s of list) {
        const r = await fetch("/api/captures", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ site: s }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(`${label(s)}: ${j.error || `request failed (${r.status})`}`);
        if (j.added) added++;
        if (s === site) setWeekly((cur) => ({ ...(cur || {}), weekly: j.weekly, why: j.why }));
      }
      if (ext !== "ready") {
        setNote(
          `${added ? `Added ${plural(added, "profile")} to the weekly captures.` : "Already in the weekly captures."} ` +
            "The Chrome extension 1.3.0 or later captures them at its next hourly check."
        );
        return;
      }
      const t0 = Date.now();
      const res = await askExtension("run", { jobs: list.map((s) => ({ site: s, kinds: ["ai"] })) }, 5000);
      if (!res || !res.ok) throw new Error(res?.error || "The Chrome extension didn't answer. Reload this page and try again.");
      setRun({ startedAt: t0, sites: list, status: null, done: false });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't start the capture");
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    setErr(null);
    try {
      const r = await fetch("/api/extension", { cache: "no-store" });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || `Download failed (${r.status})`);
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "kr-search-capture.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't download the extension");
    }
    setDownloading(false);
  };

  if (weekly && weekly.configured === false) return null;
  const others = sites.filter((s) => s !== site);
  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <PanelTitle>Weekly capture</PanelTitle>
      <p style={{ marginTop: 0 }}>
        {!weekly ? (
          <span className="muted">Checking…</span>
        ) : weekly.weekly ? (
          <>
            <span className="delta good">In the weekly captures</span>
            <span className="muted"> · the Chrome extension copies this profile&apos;s Generative AI report every week</span>
          </>
        ) : (
          <span className="muted">Not in the weekly captures yet, so nothing is copied for this profile.</span>
        )}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn primary" onClick={() => capture([site])} disabled={busy || following || ext === "checking"}>
          {busy ? "Starting…" : following ? "Capturing…" : ext === "ready" ? `Capture ${label(site)} now` : "Add to the weekly captures"}
        </button>
        {others.length > 0 && (
          <button className="btn" onClick={() => capture(sites)} disabled={busy || following || ext === "checking"}>
            {ext === "ready" ? `Capture all ${sites.length} social profiles` : `Add all ${sites.length} social profiles`}
          </button>
        )}
      </div>
      {(ext === "old" || ext === "missing") && (
        <p className="muted" style={{ marginBottom: 0 }}>
          {ext === "old"
            ? `The Chrome extension in this browser is version ${version || "1.2 or older"}; social profiles need 1.3.0. `
            : "The Chrome extension wasn't found in this browser. "}
          <button type="button" className="linkbtn" onClick={download} disabled={downloading}>
            {downloading ? "Preparing…" : "Download it again"}
          </button>
          , extract it over the old folder, then click its reload icon (↻) at chrome://extensions and reload this page.
        </p>
      )}
      {run && (
        <ul style={{ margin: "12px 0 0", paddingLeft: 18 }}>
          {run.sites.map((s) => {
            const r = aiState(s, run);
            return (
              <li key={s}>
                {label(s)}: <span className={`delta ${r.tone}`}>{r.text}</span>
              </li>
            );
          })}
        </ul>
      )}
      {run && !run.done && (
        <p className="muted" style={{ marginBottom: 0 }}>
          A small Chrome window opens and closes by itself (about a minute per profile). You can keep working.
        </p>
      )}
      {run?.done && run.status?.error && <div className="notice error" style={{ marginTop: 8 }}>{run.status.error}</div>}
      {note && <p className="muted" style={{ marginBottom: 0 }}>{note}</p>}
      {err && <div className="notice error" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}

/* ---------------- The tab ---------------- */

export default function CreatorAi({
  site, net, label, profileWord, data, canCapture, creatorSites, names,
}: {
  site: string;
  net: Network;
  label: string;
  profileWord: string;
  /** Search Console numbers for the dashboard period (null while loading). */
  data: CreatorResponse | null;
  canCapture: boolean;
  creatorSites: string[];
  /** Handles seen in the data, for YouTube channels (readCreatorNames). */
  names: Record<string, string>;
}) {
  const outer = useSources();
  const state = useAiStore(site);
  const [range, setRange] = useState<"period" | "all">("period");
  const store = state?.store ?? null;
  const snap = latestAiSnapshot(store);
  const saved = useMemo(() => (store ? Object.keys(store.days).sort() : []), [store]);
  const reload = useCallback(() => {
    loadAi(site, true).catch(() => {});
  }, [site]);
  const reportUrl = `https://search.google.com/search-console/performance/search-analytics/ai?resource_id=${encodeURIComponent(site)}`;
  const web = (data?.searchType || "web") === "web";
  /** Google has no data for the profile before its first day (data.dataStart), so the period is counted from then. */
  const fromStart = (d: string) => (data?.dataStart && d < data.dataStart ? data.dataStart : d);

  /** The dates the cards and chart cover, and the same-length window before them for the change. */
  const win = useMemo(() => {
    if (range === "all" && saved.length) return { from: saved[0], to: saved[saved.length - 1], prevFrom: null as string | null, prevTo: null as string | null };
    if (data) {
      // The previous period is compared only when Google has data for all of it (same rule as the other profile tabs).
      const prevOk = data.previousCoverage === "full";
      return { from: fromStart(data.range.startDate), to: data.range.endDate, prevFrom: prevOk ? data.previousRange.startDate : null, prevTo: prevOk ? data.previousRange.endDate : null };
    }
    if (saved.length) return { from: saved[0], to: saved[saved.length - 1], prevFrom: null, prevTo: null };
    return null;
  }, [range, saved, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = win ? aiSum(store, win.from, win.to) : null;
  const prev = win?.prevFrom && win.prevTo ? aiSum(store, win.prevFrom, win.prevTo) : null;
  const curC = win ? aiClickSum(store, win.from, win.to) : null;
  const prevC = win?.prevFrom && win.prevTo ? aiClickSum(store, win.prevFrom, win.prevTo) : null;

  const searchByDay = useMemo(() => new Map((data?.trend || []).map((t) => [t.date, t.impressions])), [data]);
  /** The profile's Search impressions on exactly the same days (0 when not every day is loaded). */
  const searchImpr = useMemo(() => {
    if (!win || !data) return 0;
    if (range === "period") return data.totals.current.impressions;
    let total = 0;
    for (let d = win.from, i = 0; d <= win.to && i < 1100; d = addDays(d, 1), i++) {
      const s = searchByDay.get(d);
      if (s == null) return 0;
      total += s;
    }
    return total;
  }, [win, data, range, searchByDay]);

  const trend = useMemo(() => {
    const out: { date: string; ai: number | null; clicks: number | null }[] = [];
    if (!win) return out;
    for (let d = win.from, i = 0; d <= win.to && i < 1100; d = addDays(d, 1), i++) {
      out.push({ date: d, ai: store?.days[d] ?? null, clicks: store?.clickDays?.[d] ?? null });
    }
    return out;
  }, [win, store]);
  const hasClicks = trend.some((t) => t.clicks != null);

  /** Clicks in the latest capture's dates: when they're all 0, every post had 0 clicks even without a per-post list. */
  const snapClicks = snap ? aiClickSum(store, snap.from, snap.to) : null;
  const rows = useMemo<Row[]>(() => {
    if (!snap) return [];
    const tot = Object.values(snap.pages).reduce((a, b) => a + b, 0) || 1;
    const noClicks = !!snapClicks?.complete && snapClicks.total === 0;
    return Object.entries(snap.pages).map(([url, impressions]) => ({
      url,
      type: contentType(net, url),
      impressions,
      clicks: snap.pageClicks ? snap.pageClicks[url] ?? 0 : noClicks ? 0 : null,
      share: impressions / tot,
    }));
  }, [snap, snapClicks, net]);
  const types = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.type, (m.get(r.type) || 0) + r.impressions);
    return Array.from(m, ([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }, [rows]);

  /** What the numbers say, rules only. */
  const findings = useMemo(() => {
    const out: string[] = [];
    if (!cur || !win || !cur.covered) return out;
    if (cur.total === 0) {
      out.push(`Google's AI answers didn't link to this ${profileWord} between ${fmt(win.from)} and ${fmt(win.to)}.`);
      return out;
    }
    if (web && cur.complete && searchImpr) {
      out.push(`AI Overviews and AI Mode were ${pct(cur.total / searchImpr)} of the ${profileWord}'s Search impressions (${num(cur.total)} of ${num(searchImpr)}).`);
    }
    if (rows.length) {
      const listed = rows.reduce((a, r) => a + r.impressions, 0) || 1;
      const prof = rows.filter((r) => PROFILE_TYPES.has(r.type)).reduce((a, r) => a + r.impressions, 0);
      const content = rows.filter((r) => !PROFILE_TYPES.has(r.type));
      if (prof / listed >= 0.5) {
        out.push(
          `${pct(prof / listed)} of the listed AI impressions linked the ${profileWord} page itself rather than a post or video. ` +
            "AI answers mostly cite the brand, not single pieces of content."
        );
      }
      if (content.length) {
        const best = content.slice().sort((a, b) => b.impressions - a.impressions)[0];
        out.push(`${plural(content.length, "post or video", "posts and videos")} appeared in AI answers; the most often linked was ${best.url} (${plural(best.impressions, "impression")}).`);
      }
    }
    if (curC?.covered && curC.total > 0) out.push(`People clicked these AI links ${plural(curC.total, "time")}.`);
    return out;
  }, [cur, win, web, searchImpr, rows, curC, profileWord]);

  const updates = useMemo<UpdateEntry[]>(
    () =>
      (store?.imports || []).map((i) => ({
        at: i.at, by: i.by, via: viaOf(i.file),
        note: i.from && i.to ? `${i.from} to ${i.to}${i.pages ? ` · ${plural(i.pages, "post or page", "posts and pages")}` : ""}` : "",
      })),
    [store]
  );

  const last = store?.imports.length ? store.imports[store.imports.length - 1] : null;
  const sources = useMemo<Sources>(() => {
    if (!saved.length) return outer;
    const imported = {
      id: "client.aiImport",
      label: "Google AI impressions (Generative AI report)",
      system: "Search Console Generative AI performance report (Beta) of this social profile, copied from the report page by the team's Chrome extension and saved in the profile's Google Sheet",
      range: { startDate: saved[0], endDate: saved[saved.length - 1] },
      fetchedAt: last?.at || new Date().toISOString(),
      rowCount: saved.length,
      formula:
        "Daily impressions and clicks come from the report's chart and are merged by date across updates; a newer update replaces the same dates. " +
        "Each update is saved only when the days add up to the report's Total impressions (and clicks only when they add up to Total clicks). " +
        "Post, video, country and device totals come from the most recent update and cover only its dates.",
      verifyUrl: reportUrl,
      verifyLabel: "Open the Generative AI report in Search Console",
      verifyHow: "Search Console → Performance → Generative AI, same dates as the card; the totals and the daily chart should match.",
    } as Source;
    const share = {
      id: "calc.aiShare",
      label: "AI share of the profile's Search impressions",
      system: "Calculated in the dashboard",
      fetchedAt: new Date().toISOString(),
      formula:
        "AI impressions ÷ the profile's Search Console impressions (Web search type) for exactly the same days. Google counts AI Overview and AI Mode impressions inside the normal Search totals too.",
      derivedFrom: ["client.aiImport", "creator.totals.current", "creator.trend"],
    } as Source;
    return { ...outer, [imported.id]: imported, [share.id]: share };
  }, [outer, saved, last, reportUrl]);

  const winText = win ? fmtRange(win.from, win.to) : "";
  const kpis: KpiItem[] =
    saved.length && cur && curC && win
      ? [
          {
            label: "AI impressions",
            source: ["client.aiImport"],
            value: cur.covered ? num(cur.total) : "–",
            delta: prev && cur.complete && prev.complete ? <Delta cur={cur.total} prev={prev.total} /> : undefined,
            sub: cur.complete ? winText : `${winText} · only ${cur.covered} of ${cur.expected} days saved`,
          },
          {
            label: "AI clicks",
            source: ["client.aiImport"],
            value: curC.covered ? num(curC.total) : "–",
            delta: prevC && curC.complete && prevC.complete ? <Delta cur={curC.total} prev={prevC.total} /> : undefined,
            sub: curC.complete ? winText : `${curC.covered} of ${curC.expected} days have clicks saved`,
          },
          {
            label: "Share of Search impressions",
            source: ["calc.aiShare"],
            value: web && cur.complete && searchImpr ? pct(cur.total / searchImpr) : "–",
            sub: !web ? "only for the Web search type" : searchImpr ? `AI ÷ all of the ${profileWord}'s Search impressions` : "Search totals aren't loaded for these dates",
          },
          {
            label: "Posts & videos linked",
            source: ["client.aiImport"],
            value: snap ? num(rows.filter((r) => !PROFILE_TYPES.has(r.type)).length) : "–",
            sub: snap ? `${fmtRange(snap.from, snap.to)} · latest capture` : "no list saved yet",
          },
          {
            label: "Days saved",
            source: ["client.aiImport"],
            value: num(saved.length),
            sub: fmtRange(saved[0], saved[saved.length - 1]),
          },
        ]
      : [];

  return (
    <SourcesProvider value={sources}>
      <Section
        title="AI visibility in Google Search"
        source={saved.length ? ["client.aiImport"] : undefined}
        lede={`How often Google's AI Overviews and AI Mode linked to ${label}'s posts, videos and ${profileWord} page, and how often people clicked those links, from Search Console's Generative AI report (Beta). Google offers this report only in Search Console, not through its API, so the team's Chrome extension copies it once a week. Google doesn't share the questions asked.`}
      >
        {canCapture && <CapturePanel site={site} sites={creatorSites} names={names} onSaved={reload} />}
        {state?.note && <div className="notice error">{state.note}</div>}
        {!state && <p className="muted">Loading saved AI impressions…</p>}
        {state && !saved.length && (
          <div className="notice">
            No AI impressions saved for this {profileWord} yet.{" "}
            {canCapture
              ? "Use the capture button above; after that the Chrome extension updates it every week."
              : "The team members who run the weekly captures can add it (this tab, with the Chrome extension 1.3.0 or later)."}
          </div>
        )}

        {saved.length > 0 && win && (
          <>
            <div className="row" role="group" aria-label="Dates for AI impressions" style={{ gap: 6, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
              <span className="muted">Showing:</span>
              {(
                [
                  ["period", data ? `Dashboard period (${Math.round((Date.parse(data.range.endDate) - Date.parse(data.range.startDate)) / 864e5) + 1} days)` : "Dashboard period"],
                  ["all", "All saved days"],
                ] as const
              ).map(([id, text]) => (
                <button
                  key={id}
                  type="button"
                  className="btn small"
                  aria-pressed={range === id}
                  style={range === id ? { fontWeight: 600, borderColor: "#5e35b1", color: "#5e35b1" } : undefined}
                  onClick={() => setRange(id)}
                >
                  {text}
                </button>
              ))}
              <span className="muted">{winText}</span>
            </div>

            <Kpis items={kpis} />

            {findings.length > 0 && (
              <div className="panel" style={{ marginTop: 16 }}>
                <PanelTitle>What this shows</PanelTitle>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {findings.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="panel" style={{ marginTop: 16 }}>
              <PanelTitle source={["client.aiImport"]}>{`AI impressions${hasClicks ? " and clicks" : ""} by day · ${winText}`}</PanelTitle>
              <ResponsiveContainer width="100%" height={220}>
                <ComposedChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="#e7ebef" vertical={false} />
                  <XAxis dataKey="date" tick={axis} tickFormatter={(d: string) => d.slice(5)} minTickGap={24} />
                  <YAxis tick={axis} width={40} allowDecimals={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 13 }} />
                  <Line type="monotone" dataKey="ai" name="AI impressions" stroke="#5e35b1" strokeWidth={2} dot={false} />
                  {hasClicks && <Line type="monotone" dataKey="clicks" name="AI clicks" stroke="#1a73e8" dot={false} />}
                </ComposedChart>
              </ResponsiveContainer>
              {cur && !cur.complete && (
                <p className="muted" style={{ marginBottom: 0 }}>
                  {plural(cur.expected - cur.covered, "day")} in this range {cur.expected - cur.covered === 1 ? "has" : "have"} no saved data yet. Each weekly capture adds the latest days.
                </p>
              )}
            </div>

            {snap && (
              <>
                <div className="panel" style={{ marginTop: 16 }}>
                  <PanelTitle source={["client.aiImport"]}>{`Posts, videos and pages linked by AI · ${fmtRange(snap.from, snap.to)} (latest capture)`}</PanelTitle>
                  {rows.length ? (
                    <DataTable rows={rows} cols={COLS} initialSort="impressions" pageSize={50} csvName="ai-impressions-posts.csv" source={["client.aiImport"]} />
                  ) : (
                    <p className="muted">Not in the latest capture.</p>
                  )}
                </div>
                <div className="grid-2" style={{ marginTop: 16 }}>
                  <div className="panel">
                    <PanelTitle source={["client.aiImport"]}>{`By type · ${fmtRange(snap.from, snap.to)}`}</PanelTitle>
                    {types.length ? <Bars items={types} color="#5e35b1" /> : <p className="muted">Not in the latest capture.</p>}
                    <div style={{ marginTop: 16 }}>
                      <PanelTitle source={["client.aiImport"]}>{`Devices · ${fmtRange(snap.from, snap.to)}`}</PanelTitle>
                      {Object.keys(snap.devices).length ? (
                        <Bars items={Object.entries(snap.devices).sort((a, b) => b[1] - a[1]).map(([l, v]) => ({ label: l, value: v }))} color="#9bb0d9" />
                      ) : (
                        <p className="muted">Not in the latest capture.</p>
                      )}
                    </div>
                  </div>
                  <div className="panel">
                    <PanelTitle source={["client.aiImport"]}>{`Countries · ${fmtRange(snap.from, snap.to)}`}</PanelTitle>
                    {Object.keys(snap.countries).length ? (
                      <Bars
                        items={Object.entries(snap.countries)
                          .sort((a, b) => b[1] - a[1])
                          .slice(0, 10)
                          .map(([l, v]) => ({ label: l, value: v }))}
                        color="#5e35b1"
                      />
                    ) : (
                      <p className="muted">Not in the latest capture.</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {/* Only once there are updates: its empty text points to website tabs that profiles don't have. */}
        {updates.length > 0 && (
          <UpdatedBy
            title="AI impressions updates" updates={updates} shared={!!state?.shared}
            where="this tab's Weekly capture box (shown to the people who run the captures)"
          />
        )}
      </Section>
    </SourcesProvider>
  );
}
