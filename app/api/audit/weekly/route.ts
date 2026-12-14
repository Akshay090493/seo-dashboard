// app/api/audit/weekly/route.ts
// Site investigation, once a week per property (lib/investigationWeek.ts). Audit permission plus Search Console access
// to the property, for every request.
// GET  ?site=…            → this week's saved run, anyone running it now, earlier weeks
// GET  ?site=…&week=…     → an earlier week's saved run
// POST { siteUrl, action: "start", mode }          → claims this week's run
// POST { siteUrl, action: "save", mode, days, result } → saves the finished run for everyone with access
// POST { siteUrl, action: "release" }              → gives the week back after a stopped or failed run
import { NextRequest, NextResponse } from "next/server";
import { HttpError, getGoogleAccessToken, requireAuditUser, requireUser } from "@/lib/token";
import { assertSiteAccess } from "@/lib/google";
import { claimRun, releaseRun, saveRun, savedWeek, weekState } from "@/lib/investigationWeek";
import { fail } from "@/lib/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

async function allowed(req: NextRequest, siteUrl: string): Promise<string> {
  await requireAuditUser(req);
  const email = await requireUser(req);
  if (!siteUrl) throw new HttpError(400, "Pick a property.");
  const token = await getGoogleAccessToken(req);
  await assertSiteAccess(token, siteUrl);
  return email;
}

export async function GET(req: NextRequest) {
  try {
    const site = req.nextUrl.searchParams.get("site") || "";
    const week = req.nextUrl.searchParams.get("week") || "";
    const email = await allowed(req, site);
    if (week) return NextResponse.json({ saved: await savedWeek(site, week) });
    return NextResponse.json(await weekState(site, email));
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    const b = await req.json().catch(() => ({}));
    const site = String(b.siteUrl || "");
    const email = await allowed(req, site);
    const mode = b.mode === "full" ? "full" : "quick";
    switch (String(b.action || "")) {
      case "start":
        return NextResponse.json(await claimRun(site, email, mode));
      case "save":
        return NextResponse.json(await saveRun(site, email, { mode, days: Number(b.days) || 30, result: b.result }));
      case "release":
        await releaseRun(site, email);
        return NextResponse.json({ ok: true });
      default:
        throw new HttpError(400, "Unknown action.");
    }
  } catch (e) {
    return fail(e);
  }
}
