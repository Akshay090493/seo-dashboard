// lib/investigationFit.ts
// Shortens a saved site investigation so it fits in shared storage (Upstash Redis takes about 1 MB per request).
// Used in the browser before sending it and again on the server before saving. Long lists are cut, in steps, until it fits.
export const MAX_SAVED_CHARS = 700_000;

function cut(v: unknown, max: number, depth: number): unknown {
  if (Array.isArray(v)) return v.slice(0, max).map((x) => cut(x, max, depth + 1));
  if (v && typeof v === "object" && depth < 8) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = cut(x, max, depth + 1);
    return o;
  }
  return v;
}

/** The value itself when it fits; otherwise a copy with long lists shortened. Null when even that is too big. */
export function fitForStorage<T>(value: T): { value: T; trimmed: boolean } | null {
  if (JSON.stringify(value).length <= MAX_SAVED_CHARS) return { value, trimmed: false };
  for (const max of [2000, 500, 200, 50, 15]) {
    const t = cut(value, max, 0) as T;
    if (JSON.stringify(t).length <= MAX_SAVED_CHARS) return { value: t, trimmed: true };
  }
  return null;
}
