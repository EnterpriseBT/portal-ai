import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, CircularProgress, Typography } from "@mui/material";

import {
  DataTableBlock,
  PartialDataNotice,
  StatusMessage,
  WidgetFreshnessBar,
} from "@portalai/core";
import {
  DataTableBlockContentSchema,
  NotKeptContentSchema,
} from "@portalai/core/contracts";
import { READ_HANDLE_TTL_MS } from "@portalai/core/constants";
import {
  partialDataNote,
  resultNumberDisplays,
  type DisplayZone,
  type NumberDisplay,
  type ResultColumnUnit,
} from "@portalai/core/utils";

import { useWidgetRefresh } from "../../utils/use-widget-refresh.util";
import { useViewerTimeZone } from "../../utils/time-zone.util";
import { StoredResultNoticeUI } from "../../components/StoredResultNotice.component";
import {
  HANDLE_PAGE_SIZE,
  useHandlePages,
} from "./utils/use-handle-pages.util";

import type { BlockRef } from "@portalai/core";
import type { DataTableBlockPaging } from "@portalai/core/ui";
import type { DataTableBlockContent } from "@portalai/core/contracts";

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface TableWidgetUIProps {
  columns: string[];
  /** #1349: number columns' units and places (`resultNumberDisplays`). */
  numberDisplays?: Readonly<Record<string, NumberDisplay>>;
  /** The viewer's zone: a column of instants shows in it (#1407). */
  zone?: DisplayZone;
  rows: Record<string, unknown>[];
  /** Staged total for a handle-backed table — drives the row-cap notice. */
  rowCount?: number;
  /** `rowCount` is a lower bound (staging hit the cap) — render "N+". */
  truncated?: boolean;
  /** True total the query matched — the value to display (#340). */
  matchedCount?: number;
  /** Whether `matchedCount` is exact (#340). */
  matchedCountExact?: boolean;
  title?: string;
  /** Set by `visualize_d3`'s codegen-failure fallback. */
  message?: string;
  loading?: boolean;
  error?: string | null;
  lastUpdatedAt?: number | null;
  canRefresh?: boolean;
  isRefreshing?: boolean;
  notRefreshable?: boolean;
  /** The last refresh failed or was rate-limited (#349). */
  degraded?: boolean;
  onRefresh?: () => void;
  /** #1267: a handle table pages on the server, through every row it can.
   *  Absent ⇒ every row is in hand, and the table searches and sorts them. */
  paging?: DataTableBlockPaging;
  /** #1267: `partialDataNote` for a table that can't page past its saved
   *  rows. Its line is reserved whenever the table pages. */
  partialNote?: string;
  /** #1267: the page asked for didn't load; the rows shown stay. */
  pageError?: string | null;
  /** #1267: offered with `pageError` when the same page may be tried again. */
  onRetryPage?: () => void;
  /** #1267: the saved rows expired and the pages now come from a fresh run. */
  renewed?: boolean;
}

export const TableWidgetUI: React.FC<TableWidgetUIProps> = ({
  columns,
  numberDisplays,
  zone,
  rows,
  rowCount = 0,
  truncated,
  matchedCount,
  matchedCountExact,
  title,
  message,
  loading = false,
  error = null,
  lastUpdatedAt = null,
  canRefresh = false,
  isRefreshing = false,
  notRefreshable = false,
  degraded = false,
  onRefresh,
  paging,
  partialNote,
  pageError = null,
  onRetryPage,
  renewed = false,
}) => {
  // #340: display the TRUE matched total (falling back to rowCount for
  // pre-#340 blocks). "N+" only when it's a lower bound, not exact.
  const matched = matchedCount ?? rowCount;
  const exact = matchedCountExact ?? !truncated;
  const rowCountLabel = `${matched.toLocaleString()}${exact ? "" : "+"}`;

  const header = (
    <WidgetFreshnessBar
      title={title}
      zone={zone}
      lastUpdatedAt={lastUpdatedAt}
      isRefreshing={isRefreshing}
      canRefresh={canRefresh}
      notRefreshable={notRefreshable}
      degraded={degraded}
      status={isRefreshing ? "refreshing" : error ? "error" : "ready"}
      refreshLabel="Refresh table"
      onRefresh={onRefresh}
    />
  );

  if (error) {
    return (
      <>
        {header}
        <Box data-testid="table-widget-error" sx={{ p: 2 }}>
          <StatusMessage variant="error" message={error} />
        </Box>
      </>
    );
  }

  if (loading) {
    const willCap = matched > HANDLE_PAGE_SIZE;
    return (
      <>
        {header}
        <Box
          data-testid="table-widget-loading"
          sx={{ p: 2, display: "flex", alignItems: "center", gap: 1 }}
        >
          <CircularProgress size={16} />
          <Typography variant="caption" color="text.secondary">
            {/* Name what will actually render — this promised the full total
                and then listed a capped subset (#277). */}
            {willCap
              ? `Loading the first ${HANDLE_PAGE_SIZE.toLocaleString()} of ${rowCountLabel} rows…`
              : `Loading ${rowCountLabel} rows…`}
          </Typography>
        </Box>
      </>
    );
  }

  return (
    <>
      {header}
      {message ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="table-widget-message"
          sx={{ display: "block", mb: 1 }}
        >
          {message}
        </Typography>
      ) : null}
      {paging ? (
        <PartialDataNotice
          message={partialNote}
          data-testid="table-widget-partial-notice"
        />
      ) : null}
      {/*
        DataTableBlock DIRECTLY — never through ContentBlockRenderer. The
        renderer registry maps `data-table` to this very widget, so re-entering
        it (as the retired QueryResultDataBlock did) is infinite recursion.
      */}
      <DataTableBlock
        label="Query results"
        columns={columns}
        rows={rows}
        paging={paging}
        zone={zone}
        numberDisplays={numberDisplays}
      />
      {pageError ? (
        <Box
          data-testid="table-widget-page-error"
          sx={{ display: "flex", alignItems: "center", gap: 1 }}
        >
          <StatusMessage variant="error" message={pageError} />
          {onRetryPage ? (
            <Button type="button" size="small" onClick={onRetryPage}>
              Retry
            </Button>
          ) : null}
        </Box>
      ) : null}
      {renewed ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="table-widget-renewed"
        >
          Rows now come from a fresh run.
        </Typography>
      ) : null}
    </>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface TableWidgetProps {
  /** A `data-table` block's content — inline rows or a handle envelope. */
  content: DataTableBlockContent | unknown;
  /** Persisted-block reference (#270/#312) — enables refresh. Absent for
   *  streaming/unpersisted blocks. */
  blockRef?: BlockRef;
  /** Epoch ms the block was persisted. Not shown: a persisted table shows
   *  the time of the read that drew it (#1038). */
  dataUpdatedAt?: number;
}

/** #1321: a stored handle can't be read: expired, or not the reader's. */
const STORED_HANDLE_GONE_MESSAGE = `This result is kept for ${
  READ_HANDLE_TTL_MS / 3_600_000
} hours, for the person who ran the tool.`;

export const TableWidget: React.FC<TableWidgetProps> = ({
  content,
  blockRef,
}) => {
  const zone = useViewerTimeZone();
  const parsed = useMemo(
    () => DataTableBlockContentSchema.safeParse(content),
    [content]
  );
  // Parse failure is not fatal: fall back to reading the shape loosely so a
  // block minted by an older server still renders its rows.
  const raw = (content ?? {}) as {
    columns?: string[];
    rows?: Record<string, unknown>[];
    queryHandle?: string;
    rowCount?: number;
    truncated?: boolean;
    matchedCount?: number;
    matchedCountExact?: boolean;
    title?: string;
    message?: string;
    schema?: Array<{ name: string } & ResultColumnUnit>;
    numberColumns?: Record<string, ResultColumnUnit>;
  };
  const parsedContent = parsed.success ? (parsed.data as typeof raw) : raw;

  // #1321: a persisted table with no query to re-run (a custom tool's staged
  // result) keeps its handle's id instead of a recipe, and reads it until it
  // expires. The handle's reads re-check its org and user. With nothing to
  // re-run, it neither refreshes on mount nor offers Refresh.
  const storedHandle =
    blockRef != null &&
    (content as { pipeline?: unknown } | null)?.pipeline == null &&
    typeof parsedContent.queryHandle === "string"
      ? parsedContent.queryHandle
      : null;

  const {
    fresh,
    isRefreshing,
    error: refreshError,
    notRefreshable,
    retired,
    allowed: refreshAllowed,
    lastUpdatedAt,
    unavailable,
    refresh,
  } = useWidgetRefresh(storedHandle == null ? blockRef : undefined);

  // #1038: a persisted table draws only what a live read returns — never
  // rows or a handle the block itself carries (a stored copy would outlive
  // the reader's access). Only the in-turn delivery (no blockRef yet) draws
  // from its content.
  const persisted = blockRef != null;
  const notKept = NotKeptContentSchema.safeParse(content).success;

  // A successful refresh's delivery overrides the persisted binding.
  const freshHandle = fresh?.kind === "handle" ? fresh : null;
  const freshInlineRows = fresh?.kind === "inline" ? fresh.rows : null;

  const baseHandle = persisted
    ? storedHandle
    : (parsedContent.queryHandle ?? null);
  const effectiveHandle = freshHandle
    ? freshHandle.queryHandle
    : freshInlineRows
      ? null
      : baseHandle;

  // #1267: a handle table pages on the server (the hook is idle without one).
  const pages = useHandlePages(effectiveHandle, { serverView: true });
  const response = pages.response;
  // #1305: what the result itself holds, whatever the reader is searching.
  const base = pages.base ?? response;
  // Every row already arrived on the first page: let the table search and
  // sort them in hand. Judged on the result, so a search that narrows it to
  // one page keeps searching on the server.
  const allInHand =
    !pages.viewActive &&
    base != null &&
    !base.truncated &&
    base.total <= pages.paging.rowsPerPage &&
    pages.paging.page === 0;

  // #1267: an expired handle is run again once, and paging resumes where it
  // was (the cursors outlive the handle: they're bound to its query).
  const [renewedFor, setRenewedFor] = useState<string | null>(null);
  const expired = pages.failure?.kind === "expired";
  // A stored handle has nothing to re-run: when it expires, ask again.
  const canRenew = refreshAllowed && !notRefreshable;
  if (
    expired &&
    canRenew &&
    !isRefreshing &&
    effectiveHandle != null &&
    renewedFor !== effectiveHandle
  ) {
    setRenewedFor(effectiveHandle);
  }
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  });
  useEffect(() => {
    if (renewedFor != null) refreshRef.current();
  }, [renewedFor]);

  const inlineRows =
    freshInlineRows ??
    (fresh || persisted ? null : (parsedContent.rows ?? null));
  // #1038: rows never outlive the reader's access. A page refused for lost
  // access drops them, and the table gives the server's reason instead.
  const accessLost = pages.failure?.kind === "access";
  const rows = inlineRows ?? (accessLost ? [] : pages.rows);

  // #1349: the units of the columns read from an entity's number column,
  // from whichever delivery the rows came from.
  const numberDisplays = useMemo(
    () =>
      resultNumberDisplays(
        freshHandle
          ? { schema: freshHandle.schema }
          : fresh?.kind === "inline"
            ? { numberColumns: fresh.numberColumns }
            : {
                schema: parsedContent.schema,
                numberColumns: parsedContent.numberColumns,
              }
      ),
    [freshHandle, fresh, parsedContent.schema, parsedContent.numberColumns]
  );

  const columns =
    parsedContent.columns ??
    (rows.length > 0 ? Object.keys(rows[0] as Record<string, unknown>) : []);

  const failureMessage = (() => {
    const failure = pages.failure;
    if (!failure || effectiveHandle == null) return null;
    if (failure.kind === "expired") {
      // The route answers "expired" to anyone but the user who ran the
      // tool too (it doesn't reveal another user's result), so the copy
      // holds for both.
      if (storedHandle != null) return STORED_HANDLE_GONE_MESSAGE;
      return canRenew
        ? null
        : "This table's data has expired from cache. Re-run the original query to refresh.";
    }
    return failure.message;
  })();
  const error = refreshError ? refreshError.message : failureMessage;

  const partialNote =
    pages.scope === "saved" && base
      ? partialDataNote({
          shown: base.total,
          matchedCount: base.matchedCount,
          matchedCountExact: base.matchedCountExact,
          truncated: true,
          unit: "rows",
          surface: "table",
          scope: "saved",
        })
      : response && response.truncated && !response.continuable
        ? partialDataNote({
            shown: response.total,
            matchedCount: response.matchedCount,
            matchedCountExact: response.matchedCountExact,
            truncated: true,
            unit: "rows",
            surface: "table",
          })
        : undefined;

  const hasData = rows.length > 0;

  // No recipe (not kept, or a block from before pipelines): nothing to draw.
  // A pin's own view renders its not-re-executable state.
  if (notKept || (blockRef?.kind === "message" && notRefreshable)) {
    return (
      <StoredResultNoticeUI
        reason={retired ? "retired" : "not-kept"}
        title={parsedContent.title}
      />
    );
  }
  if (unavailable) {
    return (
      <StoredResultNoticeUI reason="unavailable" title={parsedContent.title} />
    );
  }

  // A persisted table waits for its read rather than painting anything.
  const awaitingRead =
    persisted && storedHandle == null && fresh == null && refreshError == null;

  return (
    <TableWidgetUI
      zone={zone}
      columns={columns}
      numberDisplays={numberDisplays}
      rows={rows}
      rowCount={freshHandle?.rowCount ?? parsedContent.rowCount}
      truncated={freshHandle?.truncated ?? parsedContent.truncated}
      matchedCount={freshHandle?.matchedCount ?? parsedContent.matchedCount}
      matchedCountExact={
        freshHandle?.matchedCountExact ?? parsedContent.matchedCountExact
      }
      title={parsedContent.title}
      message={parsedContent.message}
      loading={
        awaitingRead || (effectiveHandle != null && pages.initialLoading)
      }
      // A refresh failure with rows still on screen is reported by the cue,
      // not by replacing the table (#349).
      error={hasData ? null : error}
      lastUpdatedAt={lastUpdatedAt}
      canRefresh={refreshAllowed && !notRefreshable}
      isRefreshing={isRefreshing}
      notRefreshable={notRefreshable}
      degraded={refreshError != null && hasData}
      onRefresh={refresh}
      paging={
        inlineRows == null &&
        effectiveHandle != null &&
        !allInHand &&
        !accessLost
          ? pages.paging
          : undefined
      }
      partialNote={partialNote}
      pageError={hasData && inlineRows == null ? failureMessage : null}
      onRetryPage={
        pages.failure?.kind === "retryable" ? pages.retry : undefined
      }
      renewed={renewedFor != null && hasData}
    />
  );
};
