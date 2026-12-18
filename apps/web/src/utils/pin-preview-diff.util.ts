import type { PinDefinerPreviewSide } from "@portalai/core/contracts";

/** Where a sample row shows: only after the change, in both, or only now. */
export type PreviewPresence = "after" | "both" | "now";

export interface PreviewDiffRow {
  row: Record<string, unknown>;
  presence: PreviewPresence;
}

export interface PreviewDiff {
  /** Every column either sample has, in the order first seen. */
  columns: string[];
  /** After's rows in order (each in both or only after), then now-only. */
  rows: PreviewDiffRow[];
  /** A sample was cut short, so a row marked on one side may be in both. */
  partial: boolean;
}

type RowsSide = Extract<PinDefinerPreviewSide, { kind: "rows" }>;

/** A row's identity: its values by column, order-independent. */
function rowKey(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(row)
      .sort()
      .map((k) => [k, row[k]])
  );
}

/**
 * #1248: one table from a definer change's two samples. A row is matched
 * by its values, counting duplicates, so two identical rows now and one
 * after leave one marked "now". A side that reads nothing contributes no
 * rows.
 */
export function diffPreviewSamples(
  now: RowsSide | null,
  after: RowsSide | null
): PreviewDiff {
  const nowRows = now?.rows ?? [];
  const afterRows = after?.rows ?? [];
  const columns: string[] = [];
  for (const row of [...nowRows, ...afterRows]) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  const unmatched = new Map<string, number>();
  for (const row of nowRows) {
    const key = rowKey(row);
    unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
  }
  const rows: PreviewDiffRow[] = afterRows.map((row) => {
    const key = rowKey(row);
    const left = unmatched.get(key) ?? 0;
    if (left > 0) {
      unmatched.set(key, left - 1);
      return { row, presence: "both" };
    }
    return { row, presence: "after" };
  });
  for (const row of nowRows) {
    const key = rowKey(row);
    const left = unmatched.get(key) ?? 0;
    if (left > 0) {
      unmatched.set(key, left - 1);
      rows.push({ row, presence: "now" });
    }
  }
  return {
    columns,
    rows,
    partial: now?.truncated === true || after?.truncated === true,
  };
}
