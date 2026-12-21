import React from "react";

import type { UseQueryResult } from "@tanstack/react-query";
import type {
  EntityRecordListRequestQuery,
  EntityRecordListResponsePayload,
  ResolvedColumn,
} from "@portalai/core/contracts";
import { SORTABLE_COLUMN_TYPES } from "@portalai/core/models";
import { CalendarDateText, DateTimeText, Stack } from "@portalai/core/ui";
import {
  columnZoneLabel,
  datetimeFieldInstant,
  type DisplayZone,
} from "@portalai/core/utils";
import {
  DataTable,
  useColumnConfig,
  type DataTableColumn,
  type ColumnConfig,
  type DataTableSelection,
} from "@portalai/core/ui";
import CancelIcon from "@mui/icons-material/Cancel";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import Chip from "@mui/material/Chip";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";

import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";

import { sdk } from "../api/sdk";
import { ApiError } from "../utils";
import { Formatter } from "../utils/format.util";
import { useStorage } from "../utils/storage.util";
import { EntityRecordCellCode } from "./EntityRecordCellCode.component";
import { RouterLink } from "./RouterLink.component";

/**
 * Soft cap on inline cell width so a 4kB note doesn't blow the
 * column out across the page. The wrapper sets a max-width + CSS
 * truncation; a Tooltip on hover surfaces the full value when the
 * user wants the rest. Tuned to roughly the width of two normal
 * text columns at the default font size.
 */
const CELL_MAX_WIDTH_PX = 280;

const TruncatedCell: React.FC<{ text: string }> = ({ text }) => {
  if (!text) return <>{text}</>;
  return (
    <Tooltip title={text} placement="top" arrow>
      <Box
        component="span"
        sx={{
          display: "inline-block",
          maxWidth: CELL_MAX_WIDTH_PX,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          verticalAlign: "bottom",
        }}
      >
        {text}
      </Box>
    </Tooltip>
  );
};

// ── Data component ──────────────────────────────────────────────────

export interface EntityRecordDataTableProps {
  connectorEntityId: string;
  query: EntityRecordListRequestQuery;
  children: (
    data: UseQueryResult<EntityRecordListResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const EntityRecordDataTable = (props: EntityRecordDataTableProps) => {
  const res = sdk.entityRecords.list(props.connectorEntityId, props.query);
  return props.children(res);
};

// ── Helpers ─────────────────────────────────────────────────────────

const VALID_COLUMN: DataTableColumn = {
  key: "isValid",
  label: "Valid",
  sortable: false,
  render: (value: unknown) =>
    value === false ? (
      // #794: the state is text to a screen reader, not only a colour.
      <CancelIcon fontSize="small" color="error" titleAccess="Invalid" />
    ) : (
      <CheckCircleIcon fontSize="small" color="success" titleAccess="Valid" />
    ),
};

function toDataTableColumns(
  columns: ResolvedColumn[],
  opts: { showValidity: boolean; zone: DisplayZone }
): DataTableColumn[] {
  const cols: DataTableColumn[] = columns.map((col) => {
    // Use normalizedKey as the header label since it's the field-mapping-level
    // identifier; show the column definition label as a caption alongside type.
    const headerLabel = col.normalizedKey;
    const caption =
      col.normalizedKey !== col.key ? `${col.label} · ${col.type}` : col.type;

    if (
      col.type === "json" ||
      col.type === "array" ||
      col.type === "reference-array"
    ) {
      return {
        key: col.normalizedKey,
        label: headerLabel,
        caption,
        sortable: SORTABLE_COLUMN_TYPES.has(col.type),
        render: (value: unknown) => (
          <EntityRecordCellCode
            value={value}
            type={col.type as "json" | "array" | "reference-array"}
          />
        ),
      };
    }
    // #1407: an instant column names its zone once, in the header; each
    // cell is the bare time, its full time and zone on hover or focus. A
    // date is a calendar day, shown as written.
    if (col.type === "datetime") {
      return {
        key: col.normalizedKey,
        label: `${headerLabel} (${columnZoneLabel(opts.zone)})`,
        caption,
        sortable: SORTABLE_COLUMN_TYPES.has(col.type),
        render: (value: unknown) =>
          typeof value === "string" || typeof value === "number" ? (
            <DateTimeText
              value={datetimeFieldInstant(value)}
              zone={opts.zone}
              variant="absolute-bare"
            />
          ) : (
            <TruncatedCell
              text={Formatter.format(value, col.type, { zone: opts.zone })}
            />
          ),
      };
    }
    if (col.type === "date") {
      return {
        key: col.normalizedKey,
        label: headerLabel,
        caption,
        sortable: SORTABLE_COLUMN_TYPES.has(col.type),
        render: (value: unknown) =>
          typeof value === "string" ? (
            <CalendarDateText value={value} />
          ) : (
            <TruncatedCell text={Formatter.format(value, col.type)} />
          ),
      };
    }
    return {
      key: col.normalizedKey,
      label: headerLabel,
      caption,
      sortable: SORTABLE_COLUMN_TYPES.has(col.type),
      // `render` (not `format`) so we can wrap the formatted value
      // in a truncating Box + Tooltip. Long free-text values (notes,
      // abstracts, links) used to stretch a single column past the
      // viewport on wide-table entities; now they cap at
      // CELL_MAX_WIDTH_PX with an ellipsis and reveal the full text
      // on hover.
      render: (value: unknown) => {
        const formatted = Formatter.format(value, col.type, {
          canonicalFormat: col.canonicalFormat,
          zone: opts.zone,
          // #1349: a number column's places and unit.
          display: { scale: col.scale ?? null, unit: col.unit ?? null },
        });
        return <TruncatedCell text={formatted} />;
      },
    };
  });

  // #678: a curated view's rows carry no is_valid, so it can opt out.
  if (opts.showValidity) cols.push(VALID_COLUMN);
  return cols;
}

// ── Pure UI component ───────────────────────────────────────────────

export interface EntityRecordDataTableUIProps {
  connectorEntityId: string;
  rows: Record<string, unknown>[];
  columns: ResolvedColumn[];
  /** The zone datetime columns show in, named in their headers (#1407). */
  zone: DisplayZone;
  /** The Cached/Live chip. Omitted → no chip (#678: a curated view has none). */
  source?: "cache" | "live";
  /** #678: include the `isValid` column (default true; views have no is_valid). */
  showValidity?: boolean;
  /** #678: column-config storage key
   *  (default `column-config:entity-records:<connectorEntityId>`). */
  columnConfigKey?: string;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSort?: (column: string) => void;
  /** Where a row leads (#794): its first cell links there, through the router. */
  rowHref?: (row: Record<string, unknown>) => string;
  /** #1304: a row's record id, required with `selection`. */
  getRowId?: (row: Record<string, unknown>) => string;
  /** #1304: row selection for bulk actions. Omitted = no checkbox column. */
  selection?: DataTableSelection;
  /** #1304: what sits directly above the table, at the start of its header
   *  row (the bulk action bar); the source chip stays at the row's end. */
  toolbar?: React.ReactNode;
}

export const EntityRecordDataTableUI: React.FC<
  EntityRecordDataTableUIProps
> = ({
  connectorEntityId,
  rows,
  columns,
  zone,
  source,
  showValidity = true,
  columnConfigKey,
  sortColumn,
  sortDirection,
  onSort,
  rowHref,
  getRowId,
  selection,
  toolbar,
}) => {
  const theme = useTheme();
  const isSmallScreen = useMediaQuery(theme.breakpoints.down("md"));

  const dataTableColumns = React.useMemo(
    () => toDataTableColumns(columns, { showValidity, zone }),
    [columns, showValidity, zone]
  );

  const { value: storedConfig, setValue: persistConfig } = useStorage<
    ColumnConfig[]
  >({
    key: columnConfigKey ?? `column-config:entity-records:${connectorEntityId}`,
    defaultValue: [],
  });

  const [columnConfig, setColumnConfig] = useColumnConfig(dataTableColumns, {
    initialValue: storedConfig.length > 0 ? storedConfig : undefined,
    onPersist: persistConfig,
    defaultVisibleCount: isSmallScreen ? 5 : 8,
  });

  // The first visible cell can be empty, "—" or a JSON block, so the link
  // names the record: its first value when that's text, else its row number
  // (code review, #794). The visible text stays in the name (WCAG 2.5.3).
  const firstVisibleKey = columnConfig.find((c) => c.visible)?.key;
  const recordLinkLabel = (row: Record<string, unknown>) => {
    const value = firstVisibleKey ? row[firstVisibleKey] : undefined;
    const text =
      typeof value === "string" || typeof value === "number"
        ? String(value).trim()
        : "";
    return text
      ? `Open record ${text}`
      : `Open record ${rows.indexOf(row) + 1}`;
  };

  return (
    <Stack spacing={1}>
      <DataTable
        label="Records"
        header={
          toolbar || source ? (
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              spacing={1}
              useFlexGap
              flexWrap="wrap"
            >
              <Box sx={{ minWidth: 0 }}>{toolbar}</Box>
              {source && (
                <Chip
                  label={source === "cache" ? "Cached" : "Live"}
                  size="small"
                  variant="outlined"
                  color={source === "live" ? "success" : "default"}
                />
              )}
            </Stack>
          ) : undefined
        }
        columns={dataTableColumns}
        rows={rows}
        sortColumn={sortColumn}
        sortDirection={sortDirection}
        onSort={onSort}
        emptyMessage="No records found"
        columnConfig={columnConfig}
        onColumnConfigChange={setColumnConfig}
        rowHref={rowHref}
        rowLinkLabel={recordLinkLabel}
        getRowId={getRowId}
        selection={selection}
        // #1304: the checkbox names its record as the link does.
        rowSelectLabel={(row) =>
          recordLinkLabel(row).replace(/^Open record/, "Select record")
        }
        linkComponent={RouterLink}
      />
    </Stack>
  );
};
