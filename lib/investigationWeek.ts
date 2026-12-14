// lib/investigationWeek.ts
// Site investigation, once a week per property, kept in Google Sheets. The week runs from Monday 00:00 to Sunday 23:59
// India time.
// Where: the control Sheet (INDEX_SHEET_ID), or the Sheet in INVESTIGATIONS_SHEET_ID if it's set (it must be in the same
// shared drive, so the service account can edit it).
//  - "Investigations" tab: one row per run (property, week, status, who, when, mode). Anyone who can open the Sheet sees
//    who used each week. To allow a second run in the same week, change that row's Status from "saved" to "cleared"
//    (safer than deleting the row while someone may be running an investigation).
//  - "_InvestigationParts" tab (hidden): the saved reports, split into pieces of up to 45,000 characters (Google allows
//    50,000 per cell) and found by the run's ID. Reports older than KEEP_WEEKS weeks are cleared automatically.
// Only one run per property and week can start: starting adds a "running" row, then reads the tab back. Google adds rows
// one after another, so the earliest live row for that property and week wins; a later one is marked "lost" and told who
// is running it. A "running" row older than RUN_HOURS no longer counts, so a closed tab doesn't block the week. A run
// that's stopped or fails is marked "released", so the week stays available.
// Server-only.
import { HttpError } from "./token";
import { appendRows, clearRange, controlBook, ensureTab, readRange, writeRange, type Book, type Row } from "./sheets";
import { fitForStorage } from "./investigationFit";

const IST_MINUTES = 330;
const DAY = 864e5;
/** How long a started run keeps the week (a Full run with a large deep crawl can take a while). */
export const RUN_HOURS = 6;
const KEEP_WEEKS = 12;
/** Characters per piece of a saved report (Google allows 50,000 per cell). */
const PIECE = 45_000;
const LOG = "Investigations";
const PARTS = "_InvestigationParts";
const LOG_HEADERS = ["Property", "Week (Monday)", "Status", "Run by", "Started", "Finished", "Mode", "Days", "Shortened", "Pieces", "Run ID"];
const PARTS_HEADERS = ["Run ID", "Piece", "Data"];

type LogRow = {
  row: number;
  site: string;
  week: string;
  status: string;
  by: string;
  started: string;
  finished: string;
  mode: string;
  days: number;
  trimmed: boolean;
  pieces: number;
  id: string;
};
export type SavedRun = { site: string; week: string; ranBy: string; ranAt: string; mode: string; days: number; trimmed: boolean; result: unknown };

const book = (): Book => process.env.INVESTIGATIONS_SHEET_ID || controlBook();

/** This week's Monday (India time), next Monday, and the moment the next week starts. */
export function investigationWeek(now = new Date()) {
  const ist = new Date(now.getTime() + IST_MINUTES * 60e3);
  const sinceMonday = (ist.getUTCDay() + 6) % 7;
  const monday = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - sinceMonday);
  const next = monday + 7 * DAY;
  return {
    week: new Date(monday).toISOString().slice(0, 10),
    nextWeek: new Date(next).toISOString().slice(0, 10),
    nextResetAt: new Date(next - IST_MINUTES * 60e3).toISOString(),
  };
}

const when = (iso: string) =>
  iso
    ? `${new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST`
    : "an unknown time";

let ready: Promise<void> | null = null;
/** Creates the two tabs the first time they're needed. */
function prepare(b: Book) {
  if (!ready) {
    ready = (async () => {
      await ensureTab(b, LOG, LOG_HEADERS);
      await ensureTab(b, PARTS, PARTS_HEADERS);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

async function readLog(b: Book): Promise<LogRow[]> {
  const rows = await readRange(b, LOG, "A2:K");
  return rows.map((r, i) => ({
    row: i + 2,
    site: String(r[0] ?? ""),
    week: String(r[1] ?? ""),
    status: String(r[2] ?? "").trim().toLowerCase(),
    by: String(r[3] ?? ""),
    started: String(r[4] ?? ""),
    finished: String(r[5] ?? ""),
    mode: String(r[6] ?? ""),
    days: Number(r[7]) || 0,
    trimmed: String(r[8] ?? "").toLowerCase() === "yes",
    pieces: Number(r[9]) || 0,
    id: String(r[10] ?? ""),
  }));
}

/** A saved run, or a running one that started less than RUN_HOURS ago. */
const isLive = (r: LogRow) => r.status === "saved" || (r.status === "running" && Date.now() - Date.parse(r.started) < RUN_HOURS * 3600e3);
/** The run that holds the week for a property: the earliest live row. */
const holder = (rows: LogRow[], site: string, week: string) => rows.find((r) => r.site === site && r.week === week && isLive(r));

async function readReport(b: Book, r: LogRow): Promise<unknown | null> {
  if (!r.id || !r.pieces) return null;
  const keys = await readRange(b, PARTS, "A2:A");
  const first = keys.findIndex((k) => String(k[0] ?? "") === r.id);
  if (first < 0) return null;
  const top = first + 2;
  const data = await readRange(b, PARTS, `C${top}:C${top + r.pieces - 1}`);
  try {
    return JSON.parse(data.map((x) => String(x[0] ?? "")).join(""));
  } catch {
    return null;
  }
}

const meta = (r: LogRow, result: unknown): SavedRun => ({
  site: r.site, week: r.week, ranBy: r.by, ranAt: r.finished || r.started, mode: r.mode, days: r.days, trimmed: r.trimmed, result,
});

/** This week's saved run (with its report), anyone running it now, and earlier weeks. */
export async function weekState(site: string, email: string) {
  const b = book();
  await prepare(b);
  const w = investigationWeek();
  const rows = (await readLog(b)).filter((r) => r.site === site);
  const h = holder(rows, site, w.week);
  // A saved row whose report can't be read still uses the week; it just shows an empty report.
  const saved = h?.status === "saved" ? meta(h, (await readReport(b, h)) ?? {}) : null;
  const history = rows
    .filter((r) => r.status === "saved" && r.pieces > 0)
    .sort((p, q) => (p.week < q.week ? 1 : p.week > q.week ? -1 : 0))
    .slice(0, KEEP_WEEKS)
    .map((r) => ({ week: r.week, ranBy: r.by, ranAt: r.finished || r.started, mode: r.mode }));
  return {
    ...w,
    saved,
    running: h && h.status === "running" ? { by: h.by, at: h.started, mode: h.mode, mine: h.by === email } : null,
    history,
  };
}

/** A saved run from an earlier week (null when it's no longer kept). */
export async function savedWeek(site: string, week: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new HttpError(400, "Pick a week.");
  const b = book();
  await prepare(b);
  const r = (await readLog(b)).find((x) => x.site === site && x.week === week && x.status === "saved");
  if (!r) return null;
  const result = await readReport(b, r);
  return result ? meta(r, result) : null;
}

/** Claims this week's run for this person, or explains who already has it. */
export async function claimRun(site: string, email: string, mode: string) {
  const b = book();
  await prepare(b);
  const { week } = investigationWeek();
  const before = holder(await readLog(b), site, week);
  if (before?.status === "saved") {
    throw new HttpError(
      409,
      `This property was already investigated this week, by ${before.by} on ${when(before.finished)}. Everyone with access sees that report; the next run is possible from Monday.`
    );
  }
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await appendRows(b, LOG, [[site, week, "running", email, new Date().toISOString(), "", mode, "", "", "", id]]);
  const after = await readLog(b);
  const me = after.find((r) => r.id === id);
  if (!me) throw new HttpError(503, "Couldn't confirm the start in Google Sheets. Try again in a moment.");
  const h = holder(after, site, week);
  if (!h || h.id === id) return { ok: true, week };
  if (h.status === "running" && h.by === email) {
    // This person already has a live run for the week (for example a tab that was closed): carry on with that one.
    await writeRange(b, LOG, `C${me.row}`, [["released"]]);
    return { ok: true, week };
  }
  await writeRange(b, LOG, `C${me.row}`, [["lost"]]);
  throw new HttpError(
    409,
    h.status === "saved"
      ? `This property was already investigated this week, by ${h.by}. Everyone with access sees that report.`
      : `${h.by} started this week's investigation at ${when(h.started)}. It shows here when it finishes.`
  );
}

/** Recent positive checks, so the AI-fix calls of one run don't each read the Sheet (about one read a minute instead). */
const okRecently = new Map<string, number>();

/** Called by the investigate and AI-fix routes: only the person running this week's investigation gets through. */
export async function requireClaim(site: string, email: string) {
  if (!site) throw new HttpError(400, "Pick a property.");
  const { week } = investigationWeek();
  const key = `${site}|${week}|${email}`;
  const at = okRecently.get(key);
  if (at && Date.now() - at < 60_000) return;
  const b = book();
  await prepare(b);
  const h = holder(await readLog(b), site, week);
  if (h && h.status === "running" && h.by === email) {
    okRecently.set(key, Date.now());
    return;
  }
  okRecently.delete(key);
  throw new HttpError(
    409,
    h?.status === "saved"
      ? `This property was already investigated this week, by ${h.by}. Open Site investigation to see that report.`
      : "Start the investigation from the Site investigation tab. Each property gets one run a week."
  );
}

/** Saves the finished run for the week: the report in pieces, then the row marked "saved". */
export async function saveRun(site: string, email: string, o: { mode: string; days: number; result: unknown }) {
  const b = book();
  await prepare(b);
  const { week } = investigationWeek();
  const rows = await readLog(b);
  const h = holder(rows, site, week);
  if (!h || h.status !== "running" || h.by !== email) {
    throw new HttpError(409, `This run is no longer held (runs are held for ${RUN_HOURS} hours, and the week may have changed). Start it again.`);
  }
  if (!o.result || typeof o.result !== "object") throw new HttpError(400, "Nothing to save.");
  const fit = fitForStorage(o.result);
  if (!fit) throw new HttpError(413, "This investigation is too large to save. Run it in Quick mode or with a smaller deep crawl.");
  const json = JSON.stringify(fit.value);
  const pieces: Row[] = [];
  for (let i = 0, n = 1; i < json.length; i += PIECE, n++) pieces.push([h.id, n, json.slice(i, i + PIECE)]);
  await appendRows(b, PARTS, pieces);
  await writeRange(b, LOG, `C${h.row}:J${h.row}`, [
    ["saved", h.by, h.started, new Date().toISOString(), o.mode, o.days, fit.trimmed ? "yes" : "", pieces.length],
  ]);
  okRecently.delete(`${site}|${week}|${email}`);
  await prune(b, rows).catch(() => undefined);
  return { ok: true, week };
}

/** Gives the week back after a stopped or failed run. */
export async function releaseRun(site: string, email: string) {
  const b = book();
  await prepare(b);
  const { week } = investigationWeek();
  const mine = (await readLog(b)).filter((r) => r.site === site && r.week === week && r.status === "running" && r.by === email);
  for (const r of mine) await writeRange(b, LOG, `C${r.row}`, [["released"]]);
  okRecently.delete(`${site}|${week}|${email}`);
}

/** Clears the saved reports of weeks older than KEEP_WEEKS (a few per save, to stay inside Google's per-minute limit). */
async function prune(b: Book, rows: LogRow[]) {
  const cutoff = new Date(Date.parse(`${investigationWeek().week}T00:00:00Z`) - KEEP_WEEKS * 7 * DAY).toISOString().slice(0, 10);
  const old = rows.filter((r) => r.status === "saved" && r.pieces > 0 && r.week < cutoff).slice(0, 3);
  if (!old.length) return;
  const keys = await readRange(b, PARTS, "A2:A");
  for (const r of old) {
    const first = keys.findIndex((k) => String(k[0] ?? "") === r.id);
    if (first >= 0) await clearRange(b, PARTS, `A${first + 2}:C${first + 1 + r.pieces}`);
    await writeRange(b, LOG, `J${r.row}`, [[0]]);
  }
}
