// lib/sheetGrid.ts
// A property's tab can be smaller than the block the dashboard reads (itdigest.com is 1,500 × 90, so a read of
// CN3:CR fails with "exceeds grid limits"). That only means nothing has been saved there yet.

export const isGridLimit = (e: unknown): boolean =>
  /exceeds grid limits/i.test(String((e as { message?: unknown })?.message ?? e));

/** Runs a Sheets read; a range past the tab's edge counts as "nothing saved yet" instead of an error. */
export async function orEmpty<T>(read: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (isGridLimit(e)) return empty;
    throw e;
  }
}

/** Column letters to number: "CR" → 96. */
export const colNumber = (letters: string): number =>
  Array.from(letters.toUpperCase()).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** Optional, for writers: widens or lengthens a tab so a block can be written past its current edge. */
export async function ensureGrid(
  token: string,
  spreadsheetId: string,
  title: string,
  minCols: number,
  minRows = 0
): Promise<void> {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`;
  const auth = { Authorization: `Bearer ${token}` };
  const res = await fetch(`${base}?fields=sheets.properties(sheetId,title,gridProperties)`, {
    headers: auth,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Google Sheets: couldn't read the tab sizes (${res.status})`);
  const meta = (await res.json()) as {
    sheets?: { properties?: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
  };
  const p = meta.sheets?.find((s) => s.properties?.title === title)?.properties;
  if (!p) return;
  const requests: object[] = [];
  const cols = p.gridProperties?.columnCount ?? 0;
  const rows = p.gridProperties?.rowCount ?? 0;
  if (cols < minCols) requests.push({ appendDimension: { sheetId: p.sheetId, dimension: "COLUMNS", length: minCols - cols } });
  if (rows < minRows) requests.push({ appendDimension: { sheetId: p.sheetId, dimension: "ROWS", length: minRows - rows } });
  if (!requests.length) return;
  const up = await fetch(`${base}:batchUpdate`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
  });
  if (!up.ok) throw new Error(`Google Sheets: couldn't widen ${title} (${up.status})`);
}
