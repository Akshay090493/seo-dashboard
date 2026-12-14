// app/api/capture/targets/route.ts
// GET (with the extension key) → the properties the Chrome extension should capture: every property with daily index
// checks turned on, plus every property on the weekly capture list (_Captures). Only capture accounts are answered.
// Social profiles (sc-creator-profile:…) are sent only with ?profiles=1, which extension 1.3.0 and later ask for: they
// capture only the profile's Generative AI report, while older versions would try Page indexing and Crawl stats too.
import { NextRequest, NextResponse } from "next/server";
import { verifyCaptureKey } from "@/lib/captureKey";
import { requireCapture } from "@/lib/permissions";
import { serviceAccountReady } from "@/lib/serviceAccount";
import { readJobs } from "@/lib/indexJob";
import { captureList } from "@/lib/captureList";
import { isCreator } from "@/lib/creator";
import { fail } from "@/lib/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  try {
    await requireCapture(verifyCaptureKey(req.headers.get("x-capture-key")));
    if (!serviceAccountReady()) return NextResponse.json({ sites: [], note: "The dashboard's Google Sheet isn't set up yet." });
    const [jobs, list] = await Promise.all([readJobs(), captureList()]);
    const all = Array.from(new Set([...jobs.filter((j) => j.enabled).map((j) => j.site), ...list]));
    const sites = req.nextUrl.searchParams.get("profiles") === "1" ? all : all.filter((s) => !isCreator(s));
    return NextResponse.json({ sites });
  } catch (e) {
    return fail(e);
  }
}
