// lib/creator.ts
// Search Console "creator" properties (sc-creator-profile:…): a brand's Instagram, YouTube or X profile. Google added
// them to Search Console in late 2026. They only have Performance (Search results and Generative AI), Insights and
// Achievements: no Page indexing, sitemaps, URL Inspection or Crawl stats, and no GA4 of their own. The dashboard shows
// them in their own view (components/CreatorView.tsx). Shared by the server route (app/api/gsc/creator) and the browser.

export const isCreator = (site: string) => /^sc-creator(-profile)?:/i.test(site || "");

export type Network = "Instagram" | "YouTube" | "X (Twitter)" | "Facebook" | "TikTok" | "LinkedIn" | "Threads" | "Other";

const NETS: [RegExp, Network][] = [
  [/(^|\.)instagram\.com$/i, "Instagram"],
  [/(^|\.)(youtube\.com|youtu\.be)$/i, "YouTube"],
  [/(^|\.)(twitter\.com|x\.com)$/i, "X (Twitter)"],
  [/(^|\.)facebook\.com$/i, "Facebook"],
  [/(^|\.)tiktok\.com$/i, "TikTok"],
  [/(^|\.)linkedin\.com$/i, "LinkedIn"],
  [/(^|\.)threads\.(net|com)$/i, "Threads"],
];

/** Short names for labels ("X" rather than "X (Twitter)"). The long names match lib/socialSources.ts, used by GA4. */
const SHORT: Record<Network, string> = {
  Instagram: "Instagram", YouTube: "YouTube", "X (Twitter)": "X", Facebook: "Facebook", TikTok: "TikTok", LinkedIn: "LinkedIn",
  Threads: "Threads", Other: "Profile",
};

export type CreatorInfo = { network: Network; short: string; host: string; path: string; handle: string | null; channelId: string | null };

/** "sc-creator-profile:youtube.com/channel/ck8a…" → YouTube, channel id; "…:instagram.com/data.demand" → Instagram, @data.demand. */
export function creatorInfo(site: string): CreatorInfo {
  const rest = (site || "").replace(/^sc-creator(-profile)?:/i, "");
  const [host = "", ...parts] = rest.split("/");
  const path = parts.join("/");
  const network = NETS.find(([re]) => re.test(host))?.[1] || "Other";
  let handle: string | null = null;
  let channelId: string | null = null;
  if (network === "YouTube") {
    const h = path.match(/^@([^/]+)/);
    if (h) handle = h[1];
    const c = path.match(/^(?:channel|c|user)\/([^/]+)/);
    if (c) channelId = c[1];
  } else if (parts[0]) {
    handle = parts[0].replace(/^@/, "");
  }
  return { network, short: SHORT[network], host, path, handle, channelId };
}

/** The profile's @handle as Google shows it in the URLs (YouTube properties are named by channel id, not handle). */
export function handleFromUrls(site: string, urls: string[]): string | null {
  const c = creatorInfo(site);
  if (c.handle) return c.handle;
  if (c.network !== "YouTube") return null;
  for (const u of urls) {
    const m = u.match(/^https?:\/\/(?:www\.|m\.)?youtube\.com\/@([^/?#]+)/i);
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}

/** "Instagram · @data.demand". `seen` is the handle found in the data (YouTube). */
export function creatorLabel(site: string, seen?: string | null) {
  const c = creatorInfo(site);
  const h = seen || c.handle;
  return `${c.short} · ${h ? `@${h.replace(/^@/, "")}` : c.channelId ? `channel ${c.channelId.slice(0, 8)}…` : c.path || c.host}`;
}

/* ---------------- What kind of content a URL is ---------------- */

export const PROFILE_TYPES = new Set(["Profile page", "Channel page"]);

/** Reel, Post, Short, Video, Channel page… from the URL Google reports. */
export function contentType(network: Network, url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "Other";
  }
  const s = u.pathname.split("/").filter(Boolean).map((x) => x.toLowerCase());
  switch (network) {
    case "Instagram": {
      const k = ["reel", "reels", "p", "tv", "stories"].includes(s[0]) ? s[0] : s[1];
      if (k === "reel" || k === "reels") return s.length > 1 ? "Reel" : "Other";
      if (k === "p") return "Post";
      if (k === "tv") return "Video";
      if (k === "stories") return "Story";
      if (s.length >= 1 && !["explore", "accounts", "about", "direct", "web"].includes(s[0])) return "Profile page";
      return "Other";
    }
    case "YouTube": {
      if (u.hostname.endsWith("youtu.be") || s[0] === "watch") return "Video";
      if (s[0] === "shorts") return "Short";
      if (s[0] === "live") return "Live";
      if (s[0] === "playlist") return "Playlist";
      if (s[0] === "post") return "Community post";
      if (s[0]?.startsWith("@") || ["channel", "c", "user"].includes(s[0])) return "Channel page";
      return "Other";
    }
    case "X (Twitter)": {
      if (s[1] === "status") return "Post";
      if (s.length >= 1 && !["i", "search", "hashtag", "explore"].includes(s[0])) return "Profile page";
      return "Other";
    }
    default:
      return s.length <= 1 ? "Profile page" : "Page";
  }
}

/* ---------------- Who searched: the brand, a topic, or someone else with a similar name ---------------- */

export const squash = (s: string) =>
  (s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "");

/** Words brands add to a handle that aren't part of the name people search ("kingsresearch_official" → "kingsresearch"). */
const HANDLE_EXTRAS = ["official", "insider", "insights", "global", "group", "media", "channel", "hub", "hq", "inc", "ltd", "llc", "dxb", "uae", "india", "tv"];

/** The brand name people would search, from a handle or a website name. */
export function brandRoot(raw: string) {
  let r = squash(raw);
  for (let changed = true; changed; ) {
    changed = false;
    for (const x of HANDLE_EXTRAS) {
      if (r.length - x.length >= 4 && r.endsWith(x)) {
        r = r.slice(0, -x.length);
        changed = true;
      }
    }
  }
  return r;
}

function lev(a: string, b: string) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** True when some part of `s` is within `k` edits of `root` ("kingresearch" ≈ "kingsresearch"). */
function nearIn(s: string, root: string, k: number) {
  for (let len = Math.max(1, root.length - k); len <= root.length + k; len++) {
    for (let i = 0; i + len <= s.length; i++) if (lev(s.slice(i, i + len), root) <= k) return true;
  }
  return false;
}

const commonPrefix = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

export type QueryKind = "brand" | "topic" | "lookalike";
export const KIND_LABEL: Record<QueryKind, string> = { brand: "Brand", topic: "Topic", lookalike: "Look-alike name" };

/**
 * brand: the query names the brand, spaces and small misspellings allowed ("king research").
 * lookalike: its first word starts like the brand but is another name ("kingsrich innovation"): people looking for
 *   someone else, so not interest in this brand.
 * topic: everything else: people who found the profile through a subject, not its name.
 */
export function queryKind(query: string, roots: string[]): QueryKind {
  const s = squash(query);
  if (!s) return "topic";
  for (const r of roots) {
    if (s.includes(r)) return "brand";
    if (r.length >= 7 && nearIn(s, r, r.length >= 10 ? 2 : 1)) return "brand";
  }
  const first = squash(query.trim().split(/\s+/)[0] || "");
  for (const r of roots) if (first.length >= 6 && commonPrefix(first, r) >= 6) return "lookalike";
  return "topic";
}

export const QUESTION = /^(how|what|why|when|where|who|which|can|does|do|is|are|should|will)\b/i;

/* ---------------- Countries (Search Console uses ISO 3166-1 alpha-3 codes) ---------------- */

const COUNTRIES: Record<string, string> = {
  ind: "India", usa: "United States", are: "United Arab Emirates", gbr: "United Kingdom", can: "Canada", aus: "Australia",
  deu: "Germany", fra: "France", sau: "Saudi Arabia", sgp: "Singapore", pak: "Pakistan", bgd: "Bangladesh", npl: "Nepal",
  lka: "Sri Lanka", phl: "Philippines", idn: "Indonesia", mys: "Malaysia", tha: "Thailand", vnm: "Vietnam", jpn: "Japan",
  kor: "South Korea", chn: "China", hkg: "Hong Kong", twn: "Taiwan", nzl: "New Zealand", zaf: "South Africa", nga: "Nigeria",
  ken: "Kenya", egy: "Egypt", qat: "Qatar", kwt: "Kuwait", omn: "Oman", bhr: "Bahrain", tur: "Turkey", isr: "Israel",
  irl: "Ireland", nld: "Netherlands", bel: "Belgium", che: "Switzerland", aut: "Austria", esp: "Spain", prt: "Portugal",
  ita: "Italy", swe: "Sweden", nor: "Norway", dnk: "Denmark", fin: "Finland", pol: "Poland", cze: "Czechia", rou: "Romania",
  ukr: "Ukraine", rus: "Russia", bra: "Brazil", mex: "Mexico", arg: "Argentina", col: "Colombia", chl: "Chile", per: "Peru",
  grc: "Greece", hun: "Hungary", mar: "Morocco", gha: "Ghana", jor: "Jordan", lbn: "Lebanon", irq: "Iraq", irn: "Iran",
};
export const countryName = (code: string) => COUNTRIES[(code || "").toLowerCase()] || (code || "").toUpperCase() || "Unknown";
