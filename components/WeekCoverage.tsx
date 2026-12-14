"use client";
// components/WeekCoverage.tsx
// "This week isn't complete yet": compares what the weekly report found saved for each property (Crawl stats days,
// the Page indexing capture date) with what Search Console should already show for the week. When the capture
// extension is installed in this browser it fetches what's missing through it (by itself once per week per browser
// session, or with the button), then reloads the report.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { weekGaps, type CaptureKind, type SavedCoverage, type WeekGap } from "@/lib/weekCoverage";
import { PanelTitle } from "./ui";

type KindStatus = { ok?: boolean; okAt?: number; latestDay?: string; message?: string } | null;
type ExtSites = Record<string, Record<string, KindStatus>>;
type ExtStatus = { running: boolean; now: string; waiting: number; error: string; sites?: ExtSites };
type Row = WeekGap & { site: string; failed?: string };
type Job = { site: string; kinds: CaptureKind[] };
type RunState = { running: boolean; now: string; waiting: number; error: string };

/** Sends a message to the extension's bridge.js and waits for the answer (null when there's no extension). */
function ask<T>(msg: Record<string, unknown>, ms = 2500): Promise<T | null> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const finish = (v: T | null) => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(v);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source === window && e.data?.kind === "kr-capture-reply" && e.data.id === id) finish(e.data as T);
    };
    const timer = setTimeout(() => finish(null), ms);
    window.addEventListener("message", onMessage);
    window.postMessage({ kind: "kr-capture", id, ...msg }, window.location.origin);
  });
}

function toJobs(rows: Row[]): Job[] {
  const bySite = new Map<string, Set<CaptureKind>>();
  for (const r of rows) {
    if (!r.fixableNow) continue;
    const kinds = bySite.get(r.site) ?? new Set<CaptureKind>();
    kinds.add(r.kind);
    bySite.set(r.site, kinds);
  }
  return Array.from(bySite, ([site, kinds]) => ({ site, kinds: Array.from(kinds) }));
}

const shortSite = (s: string) => s.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const red = { color: "#c5221f" };

export default function WeekCoverage({
  weekStart,
  weekEnd,
  saved,
  onCaptured,
}: {
  weekStart: string; // "2026-11-30"
  weekEnd: string; // "2026-12-06"
  saved: SavedCoverage | null; // what the report found saved, per Search Console property; null while it loads
  onCaptured: () => void; // reload the report (what the Refresh button does)
}) {
  const [ext, setExt] = useState<"checking" | "missing" | "old" | "ready">("checking");
  const [extSites, setExtSites] = useState<ExtSites>({});
  const [run, setRun] = useState<RunState | null>(null);
  const startedAt = useRef(0);
  const sitesKey = saved ? Object.keys(saved).sort().join("|") : "";

  const rows = useMemo<Row[]>(() => {
    if (!saved) return [];
    const out: Row[] = [];
    for (const [site, sv] of Object.entries(saved)) {
      for (const g of weekGaps({ weekStart, weekEnd, crawlDays: sv.crawlDays, indexingLatest: sv.indexingLatest })) {
        const k = extSites[site]?.[g.kind];
        out.push({ ...g, site, failed: k?.ok === false ? k.message || "The last capture failed." : undefined });
      }
    }
    return out;
  }, [saved, weekStart, weekEnd, extSites]);
  const jobs = useMemo(() => toJobs(rows), [rows]);

  /** Asks the extension how it's doing, and sets everything in one go so the auto-start below sees a consistent state. */
  const probe = useCallback(async (): Promise<ExtStatus | null> => {
    const sites = sitesKey ? sitesKey.split("|") : [];
    let s: ExtStatus | null = null;
    for (let i = 0; i < 3 && !s; i++) s = await ask<ExtStatus>({ type: "status", sites });
    if (!s) {
      setExt("missing");
      return null;
    }
    if (!s.sites) {
      setExt("old");
      return null;
    }
    if (s.running || s.waiting) setRun({ running: true, now: s.now, waiting: s.waiting, error: "" });
    setExtSites(s.sites);
    setExt("ready");
    return s;
  }, [sitesKey]);

  useEffect(() => {
    if (sitesKey) probe();
  }, [probe, sitesKey]);

  const start = useCallback(
    async (list: Job[]) => {
      if (!list.length) return;
      try {
        sessionStorage.setItem(`weekCapture:${weekStart}`, "1");
      } catch {
        /* private mode */
      }
      startedAt.current = Date.now();
      setRun({ running: true, now: "Starting…", waiting: 0, error: "" });
      const r = await ask<{ ok: boolean; error?: string }>({ type: "run", jobs: list }, 8000);
      if (!r?.ok) setRun({ running: false, now: "", waiting: 0, error: r?.error || "The extension didn't answer." });
    },
    [weekStart]
  );

  // Start by itself once per week per browser session, when Search Console should already show something missing.
  useEffect(() => {
    if (ext !== "ready" || run?.running || !jobs.length) return;
    let seen = false;
    try {
      seen = !!sessionStorage.getItem(`weekCapture:${weekStart}`);
    } catch {
      /* ignore */
    }
    if (!seen) start(jobs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ext, jobs, weekStart]);

  // While the extension works: follow its progress, then reload the report.
  useEffect(() => {
    if (!run?.running) return;
    const timer = setInterval(async () => {
      const s = await ask<ExtStatus>({ type: "status", sites: sitesKey ? sitesKey.split("|") : [] });
      if (!s) return;
      if (s.running || s.waiting || Date.now() - startedAt.current < 8000) {
        setRun((cur) => (cur?.running ? { running: true, now: s.now || cur.now, waiting: s.waiting, error: "" } : cur));
        return;
      }
      clearInterval(timer);
      setRun({ running: false, now: "", waiting: 0, error: s.error });
      if (s.sites) setExtSites(s.sites);
      onCaptured();
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.running, sitesKey]);

  if (!saved || (!rows.length && !run?.running && !run?.error)) return null;
  const later = rows
    .map((r) => r.readyOn)
    .filter((x): x is string => !!x)
    .sort()
    .pop();

  return (
    <div className="panel" style={{ marginBottom: 16, borderLeft: "4px solid #f9ab00" }}>
      <PanelTitle>{rows.length ? "This week isn't complete yet" : "Capture finished"}</PanelTitle>
      {rows.length > 0 && (
        <ul style={{ margin: "0 0 8px", paddingLeft: 18, lineHeight: 1.6 }}>
          {rows.map((r) => (
            <li key={`${r.site}:${r.kind}`}>
              <b>{shortSite(r.site)}</b> · {r.area}: {r.note}
              {r.failed && <div style={{ ...red, fontSize: 12 }}>Last capture failed: {r.failed}</div>}
            </li>
          ))}
        </ul>
      )}
      {ext === "checking" && (
        <p className="muted" style={{ margin: 0 }}>
          Checking for the capture extension…
        </p>
      )}
      {ext === "missing" && (
        <p className="muted" style={{ margin: 0 }}>
          Install the capture extension in this browser (download it from the dashboard) to fill these in from Search Console.
        </p>
      )}
      {ext === "old" && (
        <p style={{ margin: 0 }}>
          The capture extension in this browser is out of date. Download it again from the dashboard, reload it in chrome://extensions, then refresh this
          page.
        </p>
      )}
      {ext === "ready" &&
        (run?.running ? (
          <p style={{ margin: 0 }}>
            Capturing through the extension: {run.now || "…"}
            {run.waiting ? ` · ${run.waiting} more waiting` : ""}. The report reloads when it&apos;s done.
          </p>
        ) : jobs.length ? (
          <button className="btn primary" onClick={() => start(jobs)}>
            Capture missing data now
          </button>
        ) : rows.length ? (
          <p className="muted" style={{ margin: 0 }}>
            Search Console hasn&apos;t published the rest yet{later ? `; try again from ${later}` : ""}.
          </p>
        ) : null)}
      {run?.error && <p style={{ ...red, margin: "8px 0 0" }}>{run.error}</p>}
    </div>
  );
}
