# Environment variables (Search & traffic dashboard)

Every variable the code reads, what it does, and where its value comes from. **No values here**: this repository is
public. The working values are kept privately, outside git.

Set them in Vercel > project > Settings > Environment Variables (Production, plus Preview where marked). After any
change, **redeploy** (Deployments > latest > Redeploy): a running deployment keeps the values it started with.

Quick paste: Vercel's "Add Environment Variable" box accepts a whole `.env` file pasted into the first Key field. It
fills in one row per line.

## Where it runs (14 Dec 2026)

| What | Where |
|---|---|
| Code | github.com/hsingh-eng/seo-dashboard (branch `main`; every push deploys to production) |
| Vercel | team `hsingh-engs-projects` (Hobby plan), project `kr-seo-dashboard` |
| Address | https://kr-seo-dashboard.vercel.app |
| Google Cloud | project DD-KR-Dash (`dd-kr-dash`): sign-in client "SEO Dashboard Web", service accounts `index-checker` and `sheets-reader` |
| Data | Google Sheets in the "SEO Dashboard" shared drive (control Sheet "SEO Dashboard – Control") |
| Shared storage | Upstash Redis `kr-dashboard-redis` (Free plan, region iad1) in this team's Vercel > Storage, connected to the project: Vercel manages its `KV_*` and `REDIS_URL` variables, so don't paste them by hand |
| Scheduled jobs | GitHub Actions `.github/workflows/index-checks.yml` (see "Scheduled jobs" below) |

## Required: the dashboard doesn't work without these

| Variable | Envs | What it is | Where the value comes from | If it changes |
|---|---|---|---|---|
| `NEXTAUTH_URL` | Prod + Preview | The site's address, e.g. `https://kr-seo-dashboard.vercel.app`. Google sends people back to `NEXTAUTH_URL/api/auth/callback/google` after sign-in | The address you use | Also add the new address to the Google client (see DOMAIN-CHANGE notes below) |
| `NEXTAUTH_SECRET` | Prod + Preview | Signs sign-in sessions, the Chrome extension keys and the Manage access email codes | Any random string of 32+ characters (`openssl rand -base64 32`) | Everyone is signed out once, and every Chrome extension key changes (download the extension again from the dashboard) |
| `GOOGLE_CLIENT_ID` | Prod + Preview | Google sign-in client ID | Google Cloud > DD-KR-Dash > Google Auth Platform > Clients > "SEO Dashboard Web" | — |
| `GOOGLE_CLIENT_SECRET` | Prod + Preview | Secret of that client | Same page (a client can have two secrets at once) | Nothing, as long as the secret is enabled on the client |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Prod | The whole key file (JSON, on one line) of `index-checker@dd-kr-dash.iam.gserviceaccount.com`. Reads and writes the Sheets, creates property Sheets in Drive, and runs the daily URL Inspection checks | Google Cloud > IAM > Service accounts > index-checker > Keys > Add key (JSON) | Nothing, if the new key is for the same account |
| `INDEX_SHEET_ID` | Prod | ID of the "SEO Dashboard – Control" Sheet (the part of its link between `/d/` and `/edit`) | The Sheet's link | Points the dashboard at a different set of Sheets |
| `CRON_SECRET` | Prod | The scheduled jobs must send `Authorization: Bearer <CRON_SECRET>`; any other call is refused | Any random string | While on Hobby, put the same value in GitHub > Settings > Secrets and variables > Actions > `CRON_SECRET` |
| `KV_REST_API_URL` | Prod + Preview | Upstash Redis REST address (`UPSTASH_REDIS_REST_URL` also works) | Added by Vercel when the Upstash database is connected to the project (Storage > database > Connect to Project) | Points the dashboard at another database: copy the keys over first |
| `KV_REST_API_TOKEN` | Prod + Preview | Upstash Redis REST token, read/write (`UPSTASH_REDIS_REST_TOKEN` also works) | Same (added by the connection) | — |

What Redis holds: the Manage access list (`access:config`), each person's weekly-report sites (`weekly:sites:*`), saved
Search Console connections (`gsc-cred:*`), Manage access email codes, crawl-activity jobs, site-investigation results
and the shared Sheets quota counters. Without Redis, only the two admins and the built-in domains can sign in, and
those tools stop working.

## Recommended

| Variable | Envs | What it is | Default when unset |
|---|---|---|---|
| `GOOGLE_SHEETS_READER_JSON` | Prod | Key file of `sheets-reader@dd-kr-dash.iam.gserviceaccount.com` (Viewer on the shared drive). Spreads Sheets reads over a second account, so pages load faster | All reads go through index-checker |
| `TOKEN_SECRET` | Prod | Encrypts the Search Console connections saved in Redis | `NEXTAUTH_SECRET`. If it changes, everyone connects Search Console again |
| `LOGIN_LOG_URL` | Prod | Address of the Apps Script web app that logs each sign-in to a Sheet **and emails the Manage access codes** | No sign-in log; **Manage access changes can't be confirmed** ("Codes can't be emailed") |
| `LOGIN_LOG_SECRET` | Prod | The secret written in that Apps Script | — |
| `OPENAI_API_KEY` | Prod | OpenAI key for the AI parts of the audit and site investigation | AI steps are switched off |
| `OPENAI_MODEL` | Prod | Model name | `gpt-5-mini` |
| `OPENAI_BASE_URL` | Prod | Another OpenAI-compatible endpoint | `https://api.openai.com/v1` |
| `OPENAI_REASONING_EFFORT` | Prod | `low` / `medium` / `high`, reasoning models only | Not sent |
| `JEV_API_KEY` | Prod | TypeSafe (Jev) key for cheap yes/no checks (cost gate, fact-check) | Those checks are skipped |
| `JEV_BASE_URL` | Prod | Jev endpoint (or `https://ai-gateway.vercel.sh/typesafe` through Vercel AI Gateway) | `https://api.typesafe.ai` |
| `JEV_MODEL` | Prod | Jev model | `jev-latest` |

## Optional: the defaults are fine

| Variable | What it does | Default |
|---|---|---|
| `ALLOWED_DOMAINS` | Comma-separated sign-in domains. **Replaces** the built-in list | kingsresearch.com, datademand.com, ondot.com, kingsglobal.com, kgv.ae, kingstechmedia.com, mediaofmedia.com, underratedclub.com (underratedclub.com is always allowed) |
| `ALLOWED_EMAILS` | Extra individual Google accounts that may sign in | None (people are normally added in Manage access) |
| `CAPTURE_EMAILS`, `VIEWER_EMAILS`, `WEEKLY_REPORT_EMAILS`, `AUDIT_EMAILS`, `WEEKLY_SITES` | Used **only once**, to fill Manage access when Redis has no list yet. Ignored after that | Built-in fallbacks in `lib/accessList.ts` |
| `CAPTURE_SECRET` | Signs the Chrome extension keys. Change it to cancel every key at once | `NEXTAUTH_SECRET` |
| `SHEETS_FOLDER_ID` | Drive folder where new property Sheets are created | The folder of the control Sheet |
| `INVESTIGATIONS_SHEET_ID` | Sheet that keeps site-investigation history | The control Sheet |
| `INDEX_DAILY_BUDGET` | URL Inspections per property per day for the scheduled checks (Google allows 2,000) | `1800` (max 1900) |
| `INDEX_LANES` | Properties checked at the same time in one run | `3` (1–6) |
| `SHEETS_PER_MINUTE` | Sheets requests per minute per account, across all servers | `50` |
| `ARCHIVE_ROWS_PER_MONTH` | Top pages and top queries kept per month in the archive | `10000` (1,000–25,000) |
| `AUDIT_MAX_AI_GROUPS` | Most issue groups sent to the AI in one audit | `15` (1–40) |
| `SITE_CHECK_ALLOWED_HOSTS` | Limits site checks to these hosts (comma-separated) | Any host in your Search Console properties |
| `WEEKLY_GA4` | Fixes the GA4 property for a weekly-report site: `name=123456789,other.com=987654321` | Found automatically |

Upstash Free plan: 500,000 commands a month, 10,000 a second, 250 MB of data (Vercel > Storage > kr-dashboard-redis >
Usage shows how much is used).

Not set by hand: `NODE_ENV` and `VERCEL_*` (Vercel sets them). The Upstash integration also adds `KV_URL`, `REDIS_URL`
and `KV_REST_API_READ_ONLY_TOKEN`; the code doesn't read them. Access admins are fixed in `lib/accessList.ts`, not in
an env variable.

## Scheduled jobs

The daily URL Inspection checks need two jobs **every 30 minutes**:

| Job | Times (UTC) | Address |
|---|---|---|
| Plan | :05 and :35 | `GET /api/cron/index-plan` |
| Run | :20 and :50 | `GET /api/cron/index-run` (works up to about 4½ minutes; the function limit is 300 s) |

Both must send `Authorization: Bearer <CRON_SECRET>`.

- **On Vercel Hobby (now):** Hobby only allows daily Vercel cron jobs, so `vercel.json` has none. GitHub Actions
  (`.github/workflows/index-checks.yml`) calls the two addresses at the same times. Free for a public repo. It needs the
  repository secret `CRON_SECRET`. GitHub may start a scheduled run a few minutes late. It pauses schedules in a public
  repo after 60 days without commits (Actions tab > enable it again).
- **When the team is upgraded to Vercel Pro:** nothing has to change. The project, address, variables, Redis and the
  GitHub Actions scheduler all keep working. Upgrade this team in place (Settings > Billing) rather than moving the
  project to another team: the Upstash database belongs to this team's Vercel Storage. Optional, for exact timing:
  in ONE commit put this back in `vercel.json` and delete the workflow file, so the jobs never run twice:

```json
{
  "crons": [
    { "path": "/api/cron/index-plan", "schedule": "5,35 * * * *" },
    { "path": "/api/cron/index-run", "schedule": "20,50 * * * *" }
  ]
}
```

## Changing the address

1. `NEXTAUTH_URL` = the new address (Production + Preview), then redeploy.
2. Google Cloud > DD-KR-Dash > Clients > "SEO Dashboard Web": add the new address to Authorised JavaScript origins, and
   `<new address>/api/auth/callback/google` to Authorised redirect URIs.
3. `DASH_URL` in `.github/workflows/index-checks.yml`.
4. Chrome extension: download it again from the dashboard, or edit `config.json` > `dashUrl` (and change `createdAt`)
   and add the address to `manifest.json` > `host_permissions` and `content_scripts` > `matches`.
5. Line 5 of `HOW-IT-WORKS.md`.

## Moving the project to another Vercel team

A project transfer (Settings > General > Transfer Project) carries the project's own variables, the
`kr-seo-dashboard.vercel.app` address, the deployments and the GitHub link. It does **not** carry the Upstash Redis
database or the five variables it created (`KV_REST_API_URL`, `KV_REST_API_TOKEN`, `KV_REST_API_READ_ONLY_TOKEN`,
`KV_URL`, `REDIS_URL`), and Vercel refuses the transfer while the project is still connected to it. So:

1. You need to be an owner of the current team and a member of the target team (a Pro team).
2. Back up Redis (every key, read-only) and don't push to `main` until step 7: a deployment made while Redis is
   disconnected runs without it.
3. Storage > `kr-dashboard-redis` > Projects > disconnect `kr-seo-dashboard`. The live deployment keeps working.
4. Transfer the project to the target team.
5. Give it Redis again, either way:
   - **Move the same database:** Integrations > Upstash > Manage > Settings > Transfer Integration (target team
     has no Upstash yet), or Storage > `kr-dashboard-redis` > Settings > Transfer Database (target team already
     has Upstash). Data stays. If no Transfer option is shown, use the next way.
   - **New database + copy:** target team > Storage > Create Database > Upstash for Redis, region Washington,
     D.C. (iad1), Free plan, eviction off. Then copy every key from the old database (or the backup) into it.
6. Target team > Storage > the database > Connect to Project > `kr-seo-dashboard`, Production + Preview. Vercel
   adds the five `KV_*`/`REDIS_URL` variables itself; never add them by hand.
7. Redeploy, then check that Manage access shows the full list (it comes from Redis).
8. If the target team is on Pro, move the 30-minute jobs back to Vercel cron (see "Scheduled jobs").

## Keep safe

- Never commit values: this repo is public, and Google disables service-account keys it finds in public code.
- Vercel can't show "Sensitive" variables again after they're saved, so keep the private copy of the values up to date.
