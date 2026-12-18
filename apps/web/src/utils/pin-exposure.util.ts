import type { PinExposureResponsePayload } from "@portalai/core/contracts";

/** One source's share of the data: "21,960 rows and 12 columns of Invoices". */
function sourcePart(
  source: PinExposureResponsePayload["sources"][number]
): string {
  const rows =
    source.rowCount === null
      ? "more rows than could be counted quickly"
      : `${source.rowCount.toLocaleString("en-US")} ${source.rowCount === 1 ? "row" : "rows"}`;
  const columns = `${source.columnCount} ${source.columnCount === 1 ? "column" : "columns"}`;
  return `${rows} and ${columns} of ${source.label}`;
}

/**
 * #1248: what sharing a pin exposes, for its share dialog. A pin that runs
 * with a person's or group's access shows everyone it's shared with that
 * access's data, counted per source; one that runs as each viewer shows
 * each reader only their own. Null when there's nothing to say.
 *
 * @param asName whose access, as "as <name> sees it" reads: a person's or
 *   group's name, or "you".
 */
export function exposureLine(
  exposure: PinExposureResponsePayload | undefined,
  asName: string
): string | null {
  if (!exposure) return null;
  if (exposure.mode === "viewer") {
    return "Everyone you share this pin with sees only the data they can read themselves.";
  }
  if (exposure.sources.length === 0) return null;
  const sees = asName === "you" ? "you see it" : `${asName} sees it`;
  return `Everyone you share this pin with sees its data as ${sees}: ${exposure.sources
    .map(sourcePart)
    .join("; ")}.`;
}
