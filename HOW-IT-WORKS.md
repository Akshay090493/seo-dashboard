# KR Search Dashboard: what it does and how it works

A sign-in-protected web dashboard for the company's websites and social profiles. It brings **Google Search Console**, **Google Analytics 4 (GA4)** and **Google's URL Inspection** together in one place. It also keeps the history Google throws away, checks every page's index status daily, copies the Search Console reports that have no API, and can run a weekly site investigation with AI-written fixes.

- **Live address:** https://kr-seo-dashboard.vercel.app (the old address, seo-dashboard-kr-dd.vercel.app, still opens the same app)
- **Built with:** Next.js 14 (App Router, TypeScript, React 18), NextAuth for Google sign-in, Recharts for charts, ExcelJS for Excel downloads
- **Runs on:** Vercel (web app + API routes + scheduled jobs)
- **Database:** Google Sheets (written by a Google service account) + Upstash Redis for small shared settings
- **Code:** this repository. Every push to `main` deploys automatically.

> This file explains the whole tool. `README.md` covers first-time setup. Most source files start with a comment explaining what they do, so the code is the most detailed reference.

---

## Contents

1. [The big picture](#1-the-big-picture)
2. [Signing in and who can do what](#2-signing-in-and-who-can-do-what)
3. [The screens](#3-the-screens)
4. [Where every number comes from](#4-where-every-number-comes-from)
5. [Reports Google has no API for: the Chrome extension](#5-reports-google-has-no-api-for-the-chrome-extension)
6. [Daily index checks (scheduled jobs)](#6-daily-index-checks-scheduled-jobs)
7. [Where data is stored](#7-where-data-is-stored)
8. [Site investigation and AI fixes](#8-site-investigation-and-ai-fixes)
9. [Weekly report](#9-weekly-report)
10. [Staying inside Google's and Vercel's limits](#10-staying-inside-googles-and-vercels-limits)
11. [Security](#11-security)
12. [Configuration (environment variables)](#12-configuration-environment-variables)
13. [Deploying and running it](#13-deploying-and-running-it)
14. [Project structure](#14-project-structure)
15. [Troubleshooting](#15-troubleshooting)

---

## 1. The big picture

```mermaid
flowchart LR
    U[Person in a browser] -->|Google sign-in| APP[Dashboard on Vercel<br/>Next.js pages + API routes]
    APP -->|person's own read-only Google access| GSC[Search Console API<br/>Search Analytics, Sitemaps,<br/>URL Inspection]
    APP -->|person's own read-only Google access| GA4[GA4 Data + Admin API]
    APP -->|service account| SHEETS[(Google Sheets<br/>control Sheet + one Sheet per property)]
    APP --> REDIS[(Upstash Redis<br/>access list, codes, shared counters)]
    APP -->|server-side keys| AI[OpenAI GPT + Jev<br/>Site investigation only]
    CRON[Vercel scheduled jobs<br/>every 30 min] -->|service account or saved sign-in| GSC
    CRON --> SHEETS
    EXT[Chrome extension<br/>team's capture accounts] -->|reads reports with no API| SCUI[Search Console website]
    EXT -->|POST /api/capture| APP
```

There are three ways data gets in:

| Path | When it runs | What it brings |
|---|---|---|
| **Live, from the person's own Google account** | Every time someone opens a screen | Search performance, queries, pages, sitemaps, GA4 traffic, on-demand URL Inspection |
| **Scheduled jobs on the server** | Every 30 minutes (Vercel cron) | Daily URL Inspection of every tracked page for properties with "Index checks" turned on |
| **The team's Chrome extension** | About once a week per property, while Chrome is open | Page indexing, Crawl stats and Generative AI (AI Overviews / AI Mode) reports, which have no API |

Everything that needs to be kept or shared ends up in **Google Sheets**. The dashboard reads it back from there, so everyone sees the same numbers and history survives after Google stops showing it (Search Console keeps about 16 months).

---

## 2. Signing in and who can do what

### Signing in
- Sign-in is **Google only** (NextAuth, `lib/auth.ts`). The dashboard asks for **read-only** access: `webmasters.readonly` (Search Console) and `analytics.readonly` (GA4), plus offline access so the session can stay signed in.
- Only **verified** Google addresses are accepted, and only if one of these is true:
  - the address is on one of the company domains in `lib/access.ts` (exact domain only; `x@mail.company.com` does not count), or the list in `ALLOWED_DOMAINS` if that is set;
  - the address is in `ALLOWED_EMAILS`;
  - an admin added the person or their domain in **Manage access**.
- **Signing in does not give access to data.** Each person sees only the Search Console properties and GA4 properties their own Google account can already open.
- Google tokens live only in the **encrypted session cookie** and are used only on the server; the browser never sees them. They are refreshed automatically.
- Every sign-in attempt (allowed or blocked, and why) is written to a Google Sheet through an Apps Script web app (`LOGIN_LOG_URL`). Logging never blocks a sign-in.

### Permissions ("Manage access")
Admins tick tools per person in the **Manage access** tab (`lib/accessList.ts`, stored in Redis):

| Tick | What it unlocks |
|---|---|
| **View only** | Can see everything but can't run URL Inspection or change any setting |
| **Weekly captures** | The *Weekly captures* tab, the Chrome extension download, "Capture this property now" |
| **Index checks** | Start or pause the daily server-side index checks for a property |
| **Site investigation** | The *Site investigation* tool (weekly audit with AI fixes) |
| **Weekly report** | The *Weekly report* tool |

- People on a sign-in domain who aren't listed can sign in and look, but get no extra tools.
- **The two access admins are fixed in the code** (`lib/accessList.ts`). Nothing saved in Redis or Vercel can make anyone else an admin.
- Changing access needs an **emailed 6-digit code** (`lib/otp.ts`). The Apps Script web app emails it to the admin's own address. The code unlocks changes in that browser for 10 minutes (signed, http-only cookie). Codes are stored hashed, allow 5 tries, and only one new code can be sent per minute.
- **Every API route checks the permission again** (`lib/permissions.ts`). Hiding a button is only for convenience.

---

## 3. The screens

### Top bar (always visible)
- **Property picker:** every Search Console property the person can open, plus **social profiles** (Search Console "creator" properties for the brand's Instagram, YouTube and X).
- **GA4 property:** matched automatically to the Search Console property by comparing the site's domain with each GA4 web stream's URL. If the guess is wrong, pick the right one; the choice is remembered per site.
- **Period and comparison period**, and **search type** (Web, Image, Video, News).
- **Look up a URL:** everything about one page (index status, search performance and queries, AI impressions, GA4 traffic including visits from AI assistants).
- **Compare months:** switches the whole dashboard into month-by-month comparison mode (see below).
- Charts mark **Google's confirmed ranking updates** (core, spam…) read from Google's Search Status Dashboard feed.

### Data tabs (websites)

| Group | Tab | What it shows |
|---|---|---|
| Search | **Overview** | Clicks, impressions, CTR, average position with change vs the comparison period, pages in the top 10, indexed / not-indexed counts, users, sessions, organic sessions, users active now, daily trends, **AI Overviews / AI Mode impressions** (and clicks), **visits from AI assistants** (ChatGPT, Perplexity, Gemini, Copilot, Claude…), and a **summary**: *Going well*, *Needs attention*, *Suggestions*. The summary is made **by fixed rules, not AI**; each point says where to look and can download the rows behind it as CSV. |
| | **Rankings** | Pages ranking 1–10, 11–20, 21–30 and beyond; pages that dropped 5+ positions; pages that stopped showing. Click a page to see every query it ranked for, this period vs the comparison period. |
| | **Queries** | A written summary of the queries the site shows up for, position and length distribution, branded share, top queries by clicks and impressions, queries close to page one, rising / falling / new queries, question queries. |
| | **Query growth** | Every query compared across two periods, from live data **or from an imported Search Console export** (the ZIP from *Export → Download CSV*, read in the browser). Can be saved as an HTML report. |
| Indexing | **Indexing** | Google's exact *Page indexing* numbers (from the extension captures), lists of indexed and unindexed pages, the **Live index monitor**, and **URL check** (inspect specific pages). |
| | **Index checks** | The server's daily URL Inspection of every tracked page: Indexed, Not indexed, Not checked yet, Google's own count, progress and status changes (see section 6). |
| | **Crawl activity** | How often Googlebot crawls the site (Crawl stats from the extension captures), when each page was last crawled (saved URL Inspection results), when Google last read each sitemap. |
| | **Weekly captures** | *Capture accounts only.* Which reports were captured, by whom and when, the extension download and "Capture this property now". |
| Traffic | **Traffic & geography** | Users, new users, sessions, page views, engagement, channels with drill-down, countries and cities, top landing pages, realtime users, **social media** visits (per network, landing pages, UTM campaigns), and a **Bot check** (suspicious sources, locations, languages, browsers/screens and hourly spikes). |
| | **CTAs** | Visits to the site's call-to-action pages (Buy / License, Request sample, Talk to expert, Customization, Connect), by channel, source / medium, country, city, device, report and the page people came from. The CTA page patterns are in `lib/cta.ts`. |

Every table can be filtered, sorted and exported to CSV.

### Tools (top-row buttons, only for accounts that have them)
- **Weekly report:** see section 9.
- **Site investigation:** see section 8.
- **Manage access:** the two admins only; see section 2.

### Social profiles
When a social profile (`sc-creator-profile:…`) is picked, the dashboard switches to its own tabs, because these properties have no indexing, sitemaps, URL Inspection, crawl stats or GA4: **Profile summary**, **Posts & videos**, **Searches**, **AI visibility**, **All social profiles**. Google started collecting data for these in late November 2026, so comparisons before that show "no data" instead of zeros.

### Compare months
Pick any months for period A and period B; every tab then compares them using the **saved history in Google Sheets**, including months Search Console no longer shows. Tabs: Summary, Search performance, Pages, Queries, Countries & devices, Traffic (GA4), Channels & landing pages, AI visibility, Indexing & crawl. It's written for executives: plain-language headlines, period names instead of A/B, "Not saved" instead of zeros, ranking updates on the charts, and a print / PDF button.

---

## 4. Where every number comes from

| Number | Source | How it's worked out |
|---|---|---|
| Clicks, impressions, CTR, position | Search Console Search Analytics API | Search ranges end about 3 days ago, because Search Console data lags. CTR = clicks ÷ impressions. Average position over a range is **weighted by impressions**, exactly as Search Console does it. |
| Ranking bands | Search Console | Each page is placed by its average position across all queries in the period (the number in Search Console's Pages tab). |
| Lost rankings | Search Console | Pages whose average position got worse by 5+ places and had at least 20 impressions in the previous period. "No longer showing" = 20+ impressions last period, none now. |
| Branded queries | Search Console | Queries containing the first part of the domain (e.g. `acme` for `acme.com`). |
| Query totals | Search Console | Lower than site totals, because Google hides rare (anonymised) queries. |
| Users, sessions, engagement | GA4 Data API | "Users" is GA4's **Active users**, so numbers match GA4's own reports. GA4 ranges are **full days ending yesterday** in the property's time zone. |
| Visits from AI assistants | GA4 | Sessions whose source matches the AI-assistant list in `lib/aiSources.ts`. |
| Social media visits | GA4 | Organic or Paid Social channel, or a source matching `lib/socialSources.ts` (LinkedIn often arrives as a referral). |
| Indexed / not indexed (per page) | **URL Inspection API** | Only URL Inspection decides whether a page is indexed. Search impressions are used only to decide what to check first. |
| Google's Page indexing totals and reasons | Search Console **website** (no API) | Copied by the Chrome extension and checked against the report's own tiles before saving. |
| Crawl stats | Search Console **website** (no API) | Copied by the extension; saved only if Refresh + Discovery = All crawl requests. |
| AI Overviews / AI Mode impressions and clicks | Search Console Generative AI report (no API) | Copied by the extension; daily numbers must add up to the report's total. |
| Google ranking updates | Google Search Status Dashboard feed | Read at most every 6 hours and also kept in the control Sheet, so older updates stay available. |

`lib/provenance.ts` records where each figure came from: which Google call produced it, or which inputs a calculated figure was built from.

---

## 5. Reports Google has no API for: the Chrome extension

Search Console's **Page indexing**, **Crawl stats** and **Generative AI** reports can only be seen on the Search Console website. The team's Chrome extension (`chrome-extension/`, "KR Search Dashboard capture") copies them.

**How it works**
1. A person with **Weekly captures** downloads the extension from the dashboard. The ZIP is built for them by `/api/extension`: `config.json` already holds the dashboard's address and **their personal extension key**, and the manifest lets Chrome reach the dashboard. To install it, they unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `kr-search-capture` folder. To update it, they extract the new ZIP over the old folder and click the extension's reload icon.
2. While Chrome is open, the extension checks **every hour** which properties to capture (`/api/capture/targets`: every property with daily index checks plus those added with "Capture this property now"). Social profiles get only the AI report.
3. A report is captured when:
   - a week has passed since its last capture;
   - the saved data doesn't reach the end of the latest Monday–Sunday week that Search Console already shows in full;
   - or the dashboard asks for it ("Capture this property now", or the Weekly report's "this week isn't complete yet").
4. It opens Search Console in a small window of its own, using **that Chrome profile's Google sign-in**, reads the report (`scrapers.js`) and sends it to `/api/capture` with the key.
5. The server **checks the numbers add up** (`lib/capture/parse*.ts`) and only then saves them to the property's Google Sheet, with who sent it and when. The dashboard shows "Updated by … on …" for each report.

**The extension key** is the person's email plus a signature made with `CAPTURE_SECRET` (or `NEXTAUTH_SECRET`). Nothing is stored. The person's "Weekly captures" tick is checked on every request, so removing it stops their extension at once. Changing `CAPTURE_SECRET` cancels every key.

**Without the extension:** the dashboard also offers bookmarks ("Copy page indexing", "Copy crawl stats", "Copy AI impressions") and a paste box that do the same reading by hand.

---

## 6. Daily index checks (scheduled jobs)

For each property where someone with **Index checks** turns them on, the server inspects every tracked URL with Google's URL Inspection, within a daily budget, so the team always knows which pages are indexed.

```mermaid
sequenceDiagram
    participant V as Vercel cron
    participant P as /api/cron/index-plan (:05, :35)
    participant R as /api/cron/index-run (:20, :50)
    participant G as URL Inspection API
    participant S as Google Sheets
    V->>P: twice an hour
    P->>S: once per Pacific day per property: build today's queue<br/>(sitemaps + pages with impressions, oldest result first)
    V->>R: twice an hour
    R->>G: batches of 40 URLs for ~4 minutes,<br/>up to INDEX_LANES properties at once
    R->>S: results, by-sitemap counts, status changes, 404 link sources
```

- **Which URLs:** every URL in the property's sitemaps (including sitemap indexes, robots.txt `Sitemap:` lines and `.gz` files) plus pages with search impressions. URLs are normalised and de-duplicated.
- **Rotation:** every URL is re-checked in turn, oldest result first, within the budget (`INDEX_DAILY_BUDGET`, default 1,800 a day, at most 1,900). That leaves room within Google's 2,000 a day for people's own inspections.
- **Throughput:** each run handles about 800–1,400 URLs, so 48 runs a day cover 1,800 checks for each of about 20–35 properties. If "Checked today" keeps stopping short, raise `INDEX_LANES` (default 3, max 6).
- **Whose Google access:** the **service account**, if it has been added to the property in Search Console. Otherwise the checks run with the **starter's own Google sign-in**. Their refresh token is encrypted (AES-256-GCM with `TOKEN_SECRET`) and kept in Redis, never in the Sheet.
- **One job per property,** whoever starts it, so nothing is checked twice.
- **Results** go in the property's Sheet: *URL checks*, *By sitemap*, *Status changes* and *404 link sources* (which pages link to a page that returns 404).
- **Security:** Vercel sends `Authorization: Bearer <CRON_SECRET>` with every scheduled call; nothing else can start the jobs (`lib/cron.ts`).
- **Plan requirement:** these jobs run every 30 minutes, which needs a **Vercel Pro** team. On the free (Hobby) plan Vercel only allows scheduled jobs once a day, and a deploy with these schedules fails.

**Live index monitor (in the browser):** on the Indexing tab, a lighter monitor can run while the tab is open. Every 15 minutes it reads fresh Search Console data, flags pages that suddenly stopped getting impressions, and confirms them with URL Inspection (10 at a time). It **switches itself off** for a property when the server's daily checks are on, because both would use the same 2,000 daily inspections.

---

## 7. Where data is stored

### Google Sheets (the database)
All access goes through the **service account** with the Sheets API (`lib/sheets.ts`).

- **Control Sheet** (`INDEX_SHEET_ID`) holds the shared bookkeeping in hidden tabs:
  - `_Jobs`: one row per property with daily checks
  - `_Sheets`: which Sheet belongs to which property
  - `_Updates`: who captured what, and when
  - `_Captures`: properties added to the weekly captures
  - `_Archive`: how far each property's saved history goes
  - `_Parts`: continuation Sheets
  - `_GoogleUpdates`: ranking updates
  - `_Log` and `_Meta`
  - plus an *Investigations* tab (one row per site investigation run)
- **One Sheet per property,** named `SEO Dashboard – <property>`, created automatically in the same shared-drive folder (or `SHEETS_FOLDER_ID`) the first time something is saved for it. It has one tab laid out in colour-coded sections side by side (`lib/sheetLayout.ts`):
  - Page indexing and reasons
  - Crawl stats and crawled URLs
  - AI impressions
  - URL checks, By sitemap, Status changes
  - Search daily and Traffic daily
  - 404 link sources
- **Large monthly lists** (top pages and queries, GA4 breakdowns, AI pages) get their own tabs, e.g. `Search · 2026-11`. When a Sheet nears Google's 10-million-cell limit, a continuation Sheet (`… · part 2`) is created and everything reads across all parts.
- The service account must be a **Content manager** of the shared drive, because it has no Drive storage of its own.

### Saved history (archive)
`lib/archive.ts` copies Search Console and GA4 numbers into the property's Sheet. There's no extra scheduled job: when someone opens a property, `/api/archive/refresh` brings its history up to date **using that person's own Google access**. The first open of a Pacific day does the work; later opens return at once. View-only accounts don't update it. Up to `ARCHIVE_ROWS_PER_MONTH` top pages and queries are kept per month (default 10,000). This history feeds **Compare months** and the **Weekly report**.

### Upstash Redis (small shared data)
Connected from Vercel → Storage, used over its REST API (`lib/kvStore.ts`). It holds:
- the access list (`access:config`) and each person's Weekly report properties;
- hashed admin codes;
- encrypted Google sign-ins for daily checks;
- the shared per-minute Google Sheets counter.

Site-investigation runs are saved in Google Sheets: the *Investigations* tab and its parts.

### In the browser
IndexedDB keeps the URL list, the latest inspection result per URL and status changes for the Indexing tab and Live monitor. Small choices (such as the GA4 pairing) are kept in local storage.

---

## 8. Site investigation and AI fixes

For accounts with **Site investigation**: a full check of one property, **once a week per property** (Monday 00:00 to Sunday 23:59, India time). The first person to run it uses that week's run. The finished run is saved and shown to everyone with the permission who can open the property. A stopped or failed run doesn't count.

**Steps**
1. **Quick investigation** (`lib/investigate.ts`):
   - GA4: which property holds the site's real traffic; bot signs (reading time, engagement, sudden jumps, one country or city, one device setup); visits recorded on other hostnames; sources with almost no engagement.
   - Search Console: the clicks trend and when a fall started; Google clicks vs GA4 Organic Search.
   - Captures: indexed pages falling, reasons that grew, crawl changes.
2. **Search Console issues** for a 7, 15 or 30-day window compared with the previous one, plus the Sitemaps report.
3. **Live page checks** (`lib/safeFetch.ts`) of up to 25 URLs per call: status code, redirect chain, noindex, canonical, robots.txt.
4. **Deep crawl:** follows internal links site-wide (8 pages per request), records which page links where, and respects robots.txt the way Googlebot reads it.
5. **Index results** from the daily checks. These are read from the Sheet and never spend URL Inspection quota.
6. **AI fixes, one issue group at a time** (`lib/audit/solve.ts`):
   1. **Jev** (a cheap yes/no model) decides whether the standard fix already covers it. If it does, GPT is skipped.
   2. **GPT** drafts a fix from the evidence (JSON only).
   3. **Code checks** that the fix uses no URLs or numbers that aren't in the data, gives no unsafe advice and is complete.
   4. **Jev** judges whether it's grounded, addresses the issue, is safe and is actionable. If there's no Jev key, a second GPT pass does this instead.
   5. If anything fails, GPT revises once and everything is re-checked. If it still fails, the fix is marked **"needs human review"**.

**Severity, counts and URLs always come from fixed rules and Google's data** (`lib/audit/catalog.ts`, `rules.ts`), never from the AI. Every figure carries a link to Google's own page for it and a note on how to verify it (`lib/audit/verify.ts`). At most `AUDIT_MAX_AI_GROUPS` issue groups go to the AI per run. API keys stay on the server.

---

## 9. Weekly report

For accounts with **Weekly report**: one Monday-to-Sunday week (Pacific time, as Search Console counts days) for the properties each person chose, side by side, then a full review of each property.

- **Which week:** the latest week is the one ending on the most recent Sunday. On Monday morning in India, Pacific Sunday is still running, so that week is marked **partial**: Monday–Saturday is compared with the same days of earlier weeks.
- **Search Console figures** use fresh data, so the latest days are included before Google marks them final. GA4 uses the same dates.
- **Health section** (indexing, 404s and errors, crawling) comes from what's already saved in the Sheets (captures and daily checks), with no extra Google calls (`lib/weeklyHealth.ts`).
- **"This week isn't complete yet"** appears when a property's captures don't cover the week yet. If the extension is installed, the report asks it to fetch what's missing.
- **Download Excel:** one workbook with a Summary sheet and one sheet per property (`lib/weeklyExcel.ts`).
- **Choosing properties:** each person picks theirs ("Choose properties", only properties their own Google account can open). Without a choice, the default list in `WEEKLY_SITES` is used.

---

## 10. Staying inside Google's and Vercel's limits

| Limit | How the dashboard handles it |
|---|---|
| **URL Inspection:** about 2,000 per property per day, 600 per minute, shared by everyone | The daily job uses up to 1,800 by default. The browser counts what's left (`lib/checks.ts`). A "too many requests" answer is never saved as a result: the URL is retried later. View-only accounts can't inspect. |
| **GA4:** about 10 reports running at once per property | Calls are queued a few at a time per property and retried when GA4 is busy (`lib/ga4-report.ts`). |
| **Google Sheets:** 60 requests a minute per account | Requests are paced at `SHEETS_PER_MINUTE` (default 50), counted **across every running server** in Redis (`lib/sharedBudget.ts`). Extra read-only service accounts in `GOOGLE_SHEETS_READER_JSON` spread the reads. |
| **Search Console keeps about 16 months** | The saved history in the Sheets keeps older months. |
| **Vercel function time limits** | Every Google call has a time limit. Most routes allow 60 s, heavy ones 120 s, scheduled jobs 300 s. Long jobs (such as the AI fixes) are split into one small request per step. |
| **GA4 answers repeated quickly** | Complete GA4 overview answers are kept for 3 minutes per person, property and period. |

---

## 11. Security

- **Read-only Google access.** The dashboard can't change anything in Search Console or GA4.
- **Tokens stay on the server.** Google tokens live in the encrypted session cookie. Refresh tokens saved for daily checks are AES-256-GCM encrypted in Redis.
- **Sign-in rules:** verified Google addresses on allowed domains or lists only. Permissions are re-checked on every API call. The two admins are fixed in code, and changing access needs an emailed code.
- **Scheduled jobs** only accept Vercel's `CRON_SECRET`.
- **Page fetching is SSRF-safe** (`lib/safeFetch.ts`): http(s) on standard ports, public IP addresses only (re-checked on every redirect), time and size limits, and only hosts of the person's own Search Console properties (plus `SITE_CHECK_ALLOWED_HOSTS`).
- **AI keys** (OpenAI, Jev) are only used server-side.
- **Extension keys** are signed and can all be cancelled by changing `CAPTURE_SECRET`.
- **No secrets in the repo.** `.env.local` is git-ignored. In Vercel, the keys are stored as secret (write-only) environment variables.

---

## 12. Configuration (environment variables)

Set these in Vercel → Project → Settings → Environment Variables (and in `.env.local` for local development). `.env.example` has a template.

| Variable | Needed? | Purpose |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Required | Google OAuth client for sign-in |
| `NEXTAUTH_SECRET` | Required | Encrypts the session cookie (and is the fallback for the other secrets) |
| `NEXTAUTH_URL` | Required | The dashboard's main address, e.g. `https://kr-seo-dashboard.vercel.app` |
| `ALLOWED_EMAILS` | Optional | Extra individual addresses allowed to sign in |
| `ALLOWED_DOMAINS` | Optional | **Replaces** the built-in sign-in domain list |
| `VIEWER_EMAILS`, `CAPTURE_EMAILS`, `AUDIT_EMAILS`, `WEEKLY_REPORT_EMAILS` | Optional | Starting values for the access list the first time it's created (after that, use Manage access) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Required for Sheets / daily checks | The service account's whole key file (JSON) |
| `GOOGLE_SHEETS_READER_JSON` | Optional | Extra service account key(s) used only to spread Sheets reads |
| `INDEX_SHEET_ID` | Required for Sheets | The control Sheet |
| `SHEETS_FOLDER_ID` | Optional | Folder for the per-property Sheets (default: the control Sheet's folder) |
| `INVESTIGATIONS_SHEET_ID` | Optional | Separate Sheet for site-investigation runs (same shared drive) |
| `CRON_SECRET` | Required for scheduled jobs | Any long random string; Vercel sends it with each scheduled call |
| `INDEX_DAILY_BUDGET` | Optional | URL Inspections per property per day for the job (default 1,800, max 1,900) |
| `INDEX_LANES` | Optional | Properties checked at the same time per run (default 3, 1–6) |
| `TOKEN_SECRET` | Optional | Encrypts saved Google sign-ins (default: `NEXTAUTH_SECRET`) |
| `CAPTURE_SECRET` | Optional | Signs extension keys (default: `NEXTAUTH_SECRET`). Change it to cancel every key. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `_TOKEN`) | Required | Upstash Redis. Added automatically when the store is connected in Vercel → Storage. |
| `LOGIN_LOG_URL`, `LOGIN_LOG_SECRET` | Optional | Apps Script web app that logs sign-ins and emails admin codes |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL`, `OPENAI_REASONING_EFFORT` | For Site investigation | GPT, which writes the fixes |
| `JEV_API_KEY`, `JEV_BASE_URL`, `JEV_MODEL` | For Site investigation | Jev, which handles the yes/no checks |
| `AUDIT_MAX_AI_GROUPS` | Optional | Most issue groups sent to the AI per run |
| `WEEKLY_SITES`, `WEEKLY_GA4` | Optional | Default Weekly report properties and their GA4 pairing |
| `ARCHIVE_ROWS_PER_MONTH` | Optional | Top pages / queries saved per month (default 10,000) |
| `SHEETS_PER_MINUTE` | Optional | Sheets requests per minute per account (default 50; Google allows 60) |
| `SITE_CHECK_ALLOWED_HOSTS` | Optional | Extra hosts the page checker may fetch |

---

## 13. Deploying and running it

### On Vercel
- The Vercel project is connected to this repository: **every push to `main` deploys to production**, and other branches get preview deployments.
- `vercel.json` defines the two scheduled jobs. They run every 30 minutes, which needs a **Pro** team (see section 6).
- **Adding a new web address:**
  1. Add the domain in Vercel → Domains.
  2. Add `https://<address>/api/auth/callback/google` to the Google OAuth client's **Authorised redirect URIs**, and the address to its **JavaScript origins**.
  3. Set `NEXTAUTH_URL` to the main address and redeploy.
- **The Chrome extension** that capture accounts download always points at the address they downloaded it from.

### Google setup (summary; see README for the full steps)
1. In a Google Cloud project, enable the Search Console API, Google Analytics Admin API, Google Analytics Data API, Google Sheets API and Google Drive API.
2. Create an OAuth client of type "Web application", with the redirect URIs above. The consent screen should be **External** and **published**, because sign-in covers several company domains; while in Testing, refresh tokens expire after 7 days.
3. Create a service account:
   - put its key in `GOOGLE_SERVICE_ACCOUNT_JSON`;
   - add it to the Search Console properties (and GA4) that should get daily checks;
   - make it a **Content manager** of the shared drive holding the control Sheet.

### Locally
```bash
npm install
cp .env.example .env.local   # fill in the values
npm run dev                  # http://localhost:3000
```
`http://localhost:3000/api/auth/callback/google` must be on the OAuth client's redirect list.

---

## 14. Project structure

```
app/
  page.tsx, layout.tsx      the dashboard shell (components/Dashboard.tsx does the work)
  login/                    sign-in page
  privacy/                  privacy page
  site-check/               stand-alone page checker
  api/
    auth/                   Google sign-in (NextAuth)
    properties/             Search Console properties + GA4 pairing
    gsc/                    Search Console: performance, page queries, query growth, sitemaps,
                            sitemap URLs, URL Inspection, fresh data, indexed pages, social profiles
    ga4/                    GA4: overview, page, channels, AI traffic, social, signals, bot check, CTAs
    archive/, compare/      saved history and Compare months
    capture/, captures/     Chrome extension captures and the Weekly captures tab
    extension/              builds the personalised extension ZIP
    index-checks/, cron/    daily index checks and the two scheduled jobs
    index-stats/, crawl/, ai-impressions/   saved reports (read-only)
    audit/                  Site investigation steps
    weekly/                 Weekly report
    access/, role/          Manage access, admin codes, the person's permissions
    google-updates/         Google ranking updates
components/                 the screens (Dashboard, Overview, Rankings, Indexing, IndexChecks, CrawlActivity,
                            CompareMode, CreatorView, WeeklyReport, Audit, AccessManager, …)
lib/                        the logic: Google API wrappers, Sheets database, index job, archive, compare,
                            captures parsing, access list, AI pipeline, safe fetching, Excel export
lib/audit/                  issue catalog, rules, deep-crawl analysis, AI solve + verify
lib/capture/                readers that check captured reports add up
chrome-extension/           the capture extension (Manifest V3)
middleware.ts               every page needs a sign-in (API routes check it themselves)
vercel.json                 scheduled jobs
```

---

## 15. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Google says `redirect_uri_mismatch` at sign-in | The address isn't on the OAuth client's redirect list, or `NEXTAUTH_URL` points at another address. Add it (section 13) and redeploy. |
| `Error 403: org_internal` | The OAuth consent screen is set to *Internal*. Switch it to *External* and publish it. |
| Everyone has to sign in again every week | The OAuth app is still in *Testing*. Publish it. |
| "Blocked – no access" in the sign-in log | The address isn't on an allowed domain or list. Add it in Manage access or `ALLOWED_EMAILS`. |
| "Application error" right after a deploy | The open tab still asks for the old files. It reloads itself once; if not, refresh the page. |
| Index checks stop short of the daily budget | Raise `INDEX_LANES` to 4 in Vercel. |
| Index checks don't run at all | Check the Vercel team is on **Pro** (scheduled jobs every 30 min), `CRON_SECRET` is set, and the service account (or the starter's sign-in) can open the property. |
| A deploy fails with a cron error | The Vercel team is on the free plan, which only allows daily scheduled jobs. Move the project to a Pro team. |
| Page indexing / Crawl stats / AI numbers are old | Nobody's extension has captured them. Check the *Weekly captures* tab, make sure a capture account has Chrome open with the extension, or click "Capture this property now". |
| "Too many requests" from URL Inspection | Google's 2,000-a-day limit for the property is used up. It resets at midnight Pacific time. |
| Sheets errors about quota | Lower `SHEETS_PER_MINUTE` or add reader accounts in `GOOGLE_SHEETS_READER_JSON`. |
