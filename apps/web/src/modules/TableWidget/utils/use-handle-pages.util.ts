import { useState } from "react";

import { keepPreviousData } from "@tanstack/react-query";

import { sdk } from "../../../api/sdk";
import { serverErrorMessage } from "../../../utils/permission-denied.util";

import type { DataTableBlockPaging } from "@portalai/core/ui";
import type { HandleSnapshotPayload } from "../../../api/portal-sql.api";
import type { ApiError } from "../../../utils/api.util";

/** A handle table's first page size (#1267). */
export const HANDLE_PAGE_SIZE = 100;

/** Why the page asked for didn't arrive. */
export type HandlePageFailure =
  /** The handle aged out of the cache; a fresh run can resume the page. */
  | { kind: "expired" }
  /** Lost access: the table drops its rows and gives the server's reason
   *  (#1038), e.g. that a pin's definer can no longer read the data. */
  | { kind: "access"; message: string }
  /** A server error, a rate limit or a dropped connection: the same page
   *  may load next time, so the table offers Retry. */
  | { kind: "retryable"; message: string }
  /** Any other refusal: asking again won't help, so there's no Retry (Next
   *  still asks again). */
  | { kind: "refused"; message: string };

export interface HandlePages {
  /** The rows on screen: the page asked for, or the last one that arrived
   *  while it loads or after it fails. */
  rows: Record<string, unknown>[];
  /** The latest page that arrived (saved count, totals, continuability). */
  response: HandleSnapshotPayload | null;
  /** The pager's props for `DataTableBlock`. */
  paging: DataTableBlockPaging;
  /** Nothing has arrived yet. */
  initialLoading: boolean;
  failure: HandlePageFailure | null;
  retry: () => void;
}

const EXPIRED = "READ_HANDLE_EXPIRED";
/** Refusals that mean "this page isn't in this result": a cursor from
 *  another result, or an offset past a fresh run's shorter saved copy. The
 *  pager starts again at page one rather than retrying a page that can't
 *  load. */
const START_AGAIN = new Set([
  "PORTAL_SQL_HANDLE_CURSOR_INVALID",
  "PORTAL_SQL_INVALID_QUERY",
]);

function classify(error: ApiError): HandlePageFailure {
  if (error.code === EXPIRED) return { kind: "expired" };
  // Only a refusal that means lost access ends the table; any other 4xx
  // stays retryable.
  if (
    error.status === 403 ||
    error.code.startsWith("PORTAL_RESULT_") ||
    error.code === "PERMISSION_DENIED" ||
    error.code === "VIZ_WIDGET_DATA_UNAVAILABLE"
  ) {
    return {
      kind: "access",
      message: serverErrorMessage(error, "You can no longer read this result."),
    };
  }
  const message = serverErrorMessage(error, "This page didn't load.");
  // Status 0 is a dropped connection or a timeout.
  const mayPass =
    error.status === 0 || error.status === 429 || error.status >= 500;
  return { kind: mayPass ? "retryable" : "refused", message };
}

/**
 * Pages a query handle (#1267). Pages within the saved rows are read by
 * offset, so any of them can be jumped to; past them, each page is read by
 * the cursor the page before it returned, so they're reached by Next (and
 * Previous, from the cursors kept for pages visited). A new handle for the
 * same result (a refresh after expiry) resumes at the same page: its cursors
 * stay valid, since they're bound to the query and its order.
 */
export function useHandlePages(handleId: string | null): HandlePages {
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(HANDLE_PAGE_SIZE);
  const [cursors, setCursors] = useState<Record<number, string>>({});
  const [shown, setShown] = useState<HandleSnapshotPayload | null>(null);
  // The page the rows on screen belong to: while a page fails, the pager
  // shows this one, so its range matches its rows.
  const [shownPage, setShownPage] = useState(0);

  const saved = shown?.total;
  const offset = page * rowsPerPage;
  const pastSaved =
    shown?.continuable === true && saved !== undefined && offset >= saved;
  const cursor = pastSaved ? cursors[page] : undefined;

  const query = sdk.portalSql.handleSnapshot(
    handleId ?? "",
    pastSaved ? { cursor, limit: rowsPerPage } : { offset, limit: rowsPerPage },
    {
      enabled: handleId != null && (!pastSaved || cursor !== undefined),
      placeholderData: keepPreviousData,
      retry: false,
    }
  );

  // Keep what arrived, and the cursor it hands the next page. Adjusted
  // during render (React's pattern for state derived from a change), so no
  // effect re-renders the table a second time.
  const arrived = query.isPlaceholderData ? undefined : query.data;
  if (arrived && arrived !== shown) {
    setShown(arrived);
    setShownPage(page);
    const next = arrived.nextCursor;
    if (next && cursors[page + 1] !== next) {
      setCursors({ ...cursors, [page + 1]: next });
    }
  }

  // A page this result doesn't have: start again.
  const [handledError, setHandledError] = useState<ApiError | null>(null);
  if (
    query.error &&
    query.error !== handledError &&
    START_AGAIN.has(query.error.code)
  ) {
    setHandledError(query.error);
    setCursors({});
    setPage(0);
    setShownPage(0);
  }

  const failure =
    query.error && !START_AGAIN.has(query.error.code)
      ? classify(query.error)
      : null;

  const truncated = shown?.truncated ?? false;
  const total = shown ? (shown.matchedCount ?? shown.total) : 0;
  const atEnd = shown
    ? shown.nextCursor == null &&
      shown.offset + shown.rows.length >= shown.total
    : false;

  // A failed page leaves the page before it on screen; the pager says so.
  const failedPage =
    failure?.kind === "retryable" || failure?.kind === "refused";
  const paging: DataTableBlockPaging = {
    total,
    page: failedPage && shown ? shownPage : page,
    rowsPerPage,
    onPageChange: (next) => {
      // Asking for the page that failed again tries it again.
      if (failedPage && next === page) {
        void query.refetch();
        return;
      }
      setPage(next);
    },
    onRowsPerPageChange: (next) => {
      setRowsPerPage(next);
      setCursors({});
      setPage(0);
      setShownPage(0);
    },
    loading: query.isFetching,
    totalIsLowerBound: truncated && shown?.matchedCountExact !== true,
    ...(truncated && saved !== undefined
      ? { sequentialFrom: Math.ceil(saved / rowsPerPage) }
      : {}),
    // Past the saved rows the total can't say whether a page follows.
    ...(shown && truncated ? { hasNext: !atEnd } : {}),
  };

  return {
    rows: (query.data ?? shown)?.rows ?? [],
    response: shown,
    paging,
    initialLoading: shown == null && query.error == null,
    failure,
    retry: () => {
      void query.refetch();
    },
  };
}
