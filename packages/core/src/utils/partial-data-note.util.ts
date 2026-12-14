/**
 * The sentence a view shows when it holds only part of a result (#1267):
 * how many rows it shows and the true total, "at least" when the total is a
 * lower bound. Every table, chart, map and Show data view uses it, through
 * `PartialDataNotice`.
 */

export interface PartialDataNoteInput {
  /** Rows (or features) the view can show. */
  shown: number;
  /** The result's total; a lower bound unless `matchedCountExact`. */
  matchedCount?: number;
  matchedCountExact?: boolean;
  truncated: boolean;
  unit: "rows" | "features";
  /**
   * `table`: a pager that can't go past the saved copy; `data`: Show data;
   * `chart` / `map`: a drawing of the first rows.
   */
  surface: "table" | "chart" | "map" | "data";
  /**
   * #1305: `"saved"` when a table's search or sort covered only the saved
   * rows (a result with no query to re-run). `shown` and the total are then
   * the whole result's.
   */
  scope?: "result" | "saved";
}

const format = (n: number): string => n.toLocaleString("en-US");

export function partialDataNote(
  input: PartialDataNoteInput
): string | undefined {
  const { shown, matchedCount, matchedCountExact, truncated, unit, surface } =
    input;
  if (!truncated) return undefined;
  if (matchedCount !== undefined && matchedCount <= shown) return undefined;

  const total =
    matchedCount === undefined
      ? `of more than ${format(shown)}`
      : matchedCountExact === true
        ? `of ${format(matchedCount)}`
        : `of at least ${format(matchedCount)}`;

  if (input.scope === "saved" && (surface === "table" || surface === "data")) {
    return `Search and sort cover the first ${format(shown)} ${unit} ${total}; the rest isn't included.`;
  }

  const lead =
    surface === "chart"
      ? `This chart draws the first ${format(shown)}`
      : `Showing the first ${format(shown)}`;
  const tail =
    surface === "table"
      ? ` ${unit}. The rest can't be paged here.`
      : ` ${unit}.`;
  return `${lead} ${total}${tail}`;
}
