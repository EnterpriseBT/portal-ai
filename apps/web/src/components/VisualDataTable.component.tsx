import React from "react";
import { Box, Button, Stack, Typography } from "@mui/material";

import {
  DataTableBlock,
  PartialDataNotice,
  StatusMessage,
} from "@portalai/core/ui";
import { partialDataNote, type DisplayZone } from "@portalai/core/utils";

import { useHandlePages } from "../modules/TableWidget/utils/use-handle-pages.util";
import { toServerError } from "../utils/api.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { serverErrorMessage } from "../utils/permission-denied.util";

import type { DataTableBlockPaging } from "@portalai/core/ui";
import type { ServerError } from "../utils/api.util";

/** Where a chart's or map's data lives (#796): the rows it holds, or the
 *  staged query handle it reads from. */
export type VisualDataSource =
  | {
      kind: "inline";
      rows: Record<string, unknown>[];
      /** Columns to show, in order. Absent ⇒ the first row's keys. */
      columns?: string[];
    }
  | {
      kind: "handle";
      handleId: string;
      /** The true total the query matched, when known (#340). */
      matchedCount?: number;
      matchedCountExact?: boolean;
      /** Staging stopped at `HANDLE_ROW_CAP`: the handle holds the first rows. */
      truncated?: boolean;
      /** Columns to show, in order. Absent ⇒ the first page's keys. */
      columns?: string[];
    };

const DEFAULT_ROWS_PER_PAGE = 10;

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface VisualDataTableUIProps {
  /** The table's name: "Data for <title>". */
  label: string;
  columns: string[];
  /** The viewer's zone: a column of instants shows in it (#1407). */
  zone?: DisplayZone;
  rows: Record<string, unknown>[];
  /** Server paging for a handle-backed result. Absent ⇒ client-side table. */
  paging?: DataTableBlockPaging;
  /** Says the table holds the first rows of a larger result. */
  capNote?: string;
  error?: ServerError | null;
  /** The staged rows aged out (24h): offer Refresh instead of a table. */
  expired?: boolean;
  /** A failure the table outlives (#1305: a sort it dropped, a search
   *  refused for now), said above it. */
  pageError?: string | null;
  /** Offered with `pageError` when the same request may pass if tried again
   *  (a rate limit, a timeout). */
  onRetryPage?: () => void;
  onRefresh?: () => void;
}

export const VisualDataTableUI: React.FC<VisualDataTableUIProps> = ({
  label,
  zone,
  columns,
  rows,
  paging,
  capNote,
  error = null,
  expired = false,
  pageError = null,
  onRetryPage,
  onRefresh,
}) => {
  if (expired) {
    return (
      <Box>
        <Typography variant="body2">
          This data has expired. Refresh to load it again.
        </Typography>
        {onRefresh ? (
          <Button size="small" onClick={onRefresh}>
            Refresh
          </Button>
        ) : null}
      </Box>
    );
  }
  if (error) {
    return (
      <StatusMessage
        variant="error"
        message={serverErrorMessage(error, "Couldn't load this data.")}
      />
    );
  }
  return (
    <Box>
      {/* #1267: reserved for a handle's partial-data notice. */}
      {paging ? (
        <PartialDataNotice
          message={capNote}
          data-testid="visual-data-table-partial-notice"
        />
      ) : null}
      {pageError ? (
        <Stack direction="row" spacing={1} alignItems="center">
          <StatusMessage variant="error" message={pageError} />
          {onRetryPage ? (
            <Button type="button" size="small" onClick={onRetryPage}>
              Retry
            </Button>
          ) : null}
        </Stack>
      ) : null}
      <DataTableBlock
        label={label}
        columns={columns}
        rows={rows}
        paging={paging}
        zone={zone}
      />
    </Box>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface VisualDataTableProps {
  label: string;
  source: VisualDataSource;
  /** The widget's refresh, offered when the handle has expired. */
  onRefresh?: () => void;
}

/** Reads a handle's rows a page at a time through the table's pager
 *  (#1267, #1305): the saved rows by offset, past them by cursor, searched
 *  and sorted over the whole result on the server. Inline rows need no
 *  request. Key it by handle id so a new delivery starts at page one. */
export const VisualDataTable: React.FC<VisualDataTableProps> = ({
  label,
  source,
  onRefresh,
}) => {
  const zone = useViewerTimeZone();
  const pages = useHandlePages(
    source.kind === "handle" ? source.handleId : null,
    { serverView: true, pageSize: DEFAULT_ROWS_PER_PAGE }
  );

  if (source.kind === "inline") {
    return (
      <VisualDataTableUI
        zone={zone}
        label={label}
        columns={source.columns ?? Object.keys(source.rows[0] ?? {})}
        rows={source.rows}
      />
    );
  }

  const failure = pages.failure;
  const replaced =
    failure != null &&
    failure.kind !== "expired" &&
    pages.error != null &&
    (pages.response == null || failure.kind === "access");
  // The result's own counts, whatever the reader is searching.
  const base = pages.base ?? pages.response;
  const saved = base?.total ?? 0;
  const capNote =
    pages.scope === "saved"
      ? partialDataNote({
          shown: saved,
          matchedCount: base?.matchedCount ?? source.matchedCount,
          matchedCountExact:
            base?.matchedCountExact ?? source.matchedCountExact,
          truncated: true,
          unit: "rows",
          surface: "data",
          scope: "saved",
        })
      : // A result that pages past its saved rows is all here.
        base?.continuable
        ? undefined
        : partialDataNote({
            shown: saved,
            matchedCount: source.matchedCount,
            matchedCountExact: source.matchedCountExact,
            truncated: source.truncated === true && saved > 0,
            unit: "rows",
            surface: "data",
          });

  return (
    <VisualDataTableUI
      zone={zone}
      label={label}
      columns={source.columns ?? Object.keys(pages.rows[0] ?? {})}
      rows={pages.rows}
      paging={pages.paging}
      capNote={capNote}
      expired={failure?.kind === "expired"}
      // A failure replaces the table only while it has no rows to show, or
      // when the reader can no longer read the result. Otherwise the table
      // stays, with its search and sort, and the failure is said above it
      // (with Retry when the same request may pass), like the table widget.
      error={replaced ? toServerError(pages.error) : null}
      pageError={
        failure && failure.kind !== "expired" && !replaced
          ? failure.message
          : null
      }
      onRetryPage={failure?.kind === "retryable" ? pages.retry : undefined}
      onRefresh={onRefresh}
    />
  );
};
