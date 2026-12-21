import { DateTimeText, type DataTableColumn } from "@portalai/core/ui";
import {
  columnZoneLabel,
  type DisplayZone,
  type InstantPrecision,
} from "@portalai/core/utils";

/**
 * A table column of instants (#1407): its header names the zone once
 * ("When (EST)"), and each cell is the bare time, its full time and zone
 * on hover or focus. An empty cell shows `opts.empty` (blank by default).
 */
export function timeColumn(
  key: string,
  label: string,
  zone: DisplayZone,
  opts: {
    sortable?: boolean;
    precision?: InstantPrecision;
    empty?: string;
  } = {}
): DataTableColumn {
  return {
    key,
    label: `${label} (${columnZoneLabel(zone)})`,
    sortable: opts.sortable,
    render: (value) =>
      typeof value === "number" || typeof value === "string" ? (
        <DateTimeText
          value={
            typeof value === "string" && /^\d+$/.test(value)
              ? Number(value)
              : value
          }
          zone={zone}
          precision={opts.precision}
          variant="absolute-bare"
        />
      ) : (
        (opts.empty ?? "")
      ),
  };
}
