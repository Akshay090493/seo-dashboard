// Runs on the dashboard's own pages only (added by the dashboard's download). Lets the dashboard reach this
// extension: the page posts a message, this script passes it on and posts the answer back.
const REPLY = "kr-capture-reply";
const KINDS = ["indexing", "crawl", "ai"];
const BUSY_MS = 45 * 60e3;

const answer = (data) => window.postMessage({ kind: REPLY, ...data }, location.origin);
const strs = (a) => (Array.isArray(a) ? a.map(String) : undefined);

async function statusOf(sites) {
  const keys = ["running", "now", "lastError", "queue", ...sites.flatMap((s) => KINDS.map((k) => `status:${s}:${k}`))];
  const st = await chrome.storage.local.get(keys);
  const bySite = {};
  for (const s of sites) {
    bySite[s] = {};
    for (const k of KINDS) bySite[s][k] = st[`status:${s}:${k}`] || null;
  }
  return {
    running: !!st.running && Date.now() - st.running < BUSY_MS,
    now: st.now || "",
    error: st.lastError || "",
    waiting: (st.queue || []).length,
    reports: sites.length ? bySite[sites[0]] : {}, // single-property shape WeeklyCaptures already reads
    sites: bySite,
  };
}

window.addEventListener("message", async (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data;
  if (!d || d.kind !== "kr-capture") return;
  const id = d.id;
  try {
    if (d.type === "ping") {
      // profiles: captures social profiles (Generative AI report only), since 1.3.0.
      answer({ id, type: "pong", version: chrome.runtime.getManifest().version, multi: true, profiles: true });
    } else if (d.type === "status") {
      const sites = (strs(d.sites) || [String(d.site || "")]).filter(Boolean);
      answer({ id, type: "status", ...(await statusOf(sites)) });
    } else if (d.type === "run") {
      const jobs = Array.isArray(d.jobs)
        ? d.jobs.map((j) => ({ site: String(j?.site || ""), kinds: strs(j?.kinds) }))
        : undefined;
      const r = await chrome.runtime.sendMessage({
        type: "run",
        site: String(d.site || ""),
        sites: strs(d.sites),
        kinds: strs(d.kinds),
        jobs,
      });
      answer({ id, type: "run", ...(r || { ok: false, error: "No answer from the extension." }) });
    }
  } catch (err) {
    answer({ id, type: d.type, ok: false, error: String((err && err.message) || err) });
  }
});
