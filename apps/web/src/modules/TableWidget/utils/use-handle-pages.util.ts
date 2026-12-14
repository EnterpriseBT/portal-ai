import { useState } from "react";

import { keepPreviousData } from "@tanstack/react-query";

import { sdk } from "../../../api/sdk";
import { serverErrorMessage } from "../../../utils/permission-denied.util";
import { useDebouncedValue } from "../../../utils/use-debounced-value.util";

import type {
  DataTableBlockPaging,
  DataTableBlockSearch,
  DataTableBlockSort,
} from "@portalai/core/ui";
import type { HandleSnapshotPayload } from "../../../api/portal-sql.api";
import type { ApiError } from "../../../utils/api.util";

/** A handle table's first page size (#1267). */
export const HANDLE_PAGE_SIZE = 100;

/** #1305: how long typing must pause before a search is asked for. */
export const HANDLE_SEARCH_DEBOUNCE_MS = 300;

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
  /** #1305: a search or sort is applied. */
  viewActive: boolean;
  /** #1305: the latest page read with no search or sort: the result's own
   *  totals, whatever the reader is searching. */
  base: HandleSnapshotPayload | null;
  /** #1305: `"saved"` when the search or sort covered only the saved rows. */
  scope: "result" | "saved";
  /** The failed page's error, as the server sent it. */
  error: ApiError | null;
}

export interface HandlePagesOptions {
  /** #1305: offer search and sort over the whole result, on the server
   *  (`paging.search` and `paging.sort`). */
  serverView?: boolean;
  /** Rows per page to start with. */
  pageSize?: number;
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
export function useHandlePages(
  handleId: string | null,
  { serverView = false, pageSize = HANDLE_PAGE_SIZE }: HandlePagesOptions = {}
): HandlePages {
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(pageSize);
  const [cursors, setCursors] = useState<Record<number, string>>({});
  const [shown, setShown] = useState<HandleSnapshotPayload | null>(null);
  // The page the rows on screen belong to: while a page fails, the pager
  // shows this one, so its range matches its rows.
  const [shownPage, setShownPage] = useState(0);
  const [base, setBase] = useState<HandleSnapshotPayload | null>(null);
  // A new handle's result may differ: its own pages say what it holds.
  const [baseFor, setBaseFor] = useState(handleId);
  if (handleId !== baseFor) {
    setBaseFor(handleId);
    setBase(null);
  }
  // #1305: why the reader's sort was dropped (a column the result doesn't
  // have, or has twice). Kept until the reader changes the search or sort.
  const [viewRefusal, setViewRefusal] = useState<string | null>(null);

  // #1305: the reader's search (asked for once typing pauses; a cleared one
  // at once) and sort. A new search or sort starts again at page one, with
  // no cursors: they belong to the result they came from.
  const [searchInput, setSearchInput] = useState("");
  const search = useDebouncedValue(searchInput, HANDLE_SEARCH_DEBOUNCE_MS, {
    immediate: searchInput.trim() === "",
  }).trim();
  const [sort, setSort] = useState<{
    column: string | null;
    direction: "asc" | "desc";
  }>({ column: null, direction: "asc" });
  const viewKey = JSON.stringify([search, sort.column, sort.direction]);
  const [appliedViewKey, setAppliedViewKey] = useState(viewKey);
  const viewChanged = viewKey !== appliedViewKey;
  if (viewChanged) {
    setAppliedViewKey(viewKey);
    setCursors({});
    setPage(0);
    setShownPage(0);
  }
  const viewActive = search !== "" || sort.column !== null;
  const searchControl: DataTableBlockSearch = {
    value: searchInput,
    applied: search,
    onChange: (value) => {
      setSearchInput(value);
      setViewRefusal(null);
    },
  };
  const sortControl: DataTableBlockSort = {
    column: sort.column,
    direction: sort.direction,
    onChange: (column, direction) => {
      setSort({ column, direction });
      setViewRefusal(null);
    },
  };
  const viewParams = {
    ...(search ? { search } : {}),
    ...(sort.column ? { sortBy: sort.column, sortDir: sort.direction } : {}),
  };

  const saved = shown?.total;
  // This render already asks for the new view's first page.
  const offset = viewChanged ? 0 : page * rowsPerPage;
  const pastSaved =
    shown?.continuable === true &&
    saved !== undefined &&
    offset > 0 &&
    offset >= saved;
  const cursor = pastSaved ? cursors[page] : undefined;

  const query = sdk.portalSql.handleSnapshot(
    handleId ?? "",
    pastSaved
      ? { cursor, limit: rowsPerPage, ...viewParams }
      : { offset, limit: rowsPerPage, ...viewParams },
    {
      enabled: handleId != null && (!pastSaved || cursor !== undefined),
      placeholderData: keepPreviousData,
      retry: false,
    }
  );

  // Keep what arrived, and the cursor it hands the next page. Adjusted
  // during render (React's pattern for state derived from a change), so no
  // effect re-renders the table a second time.
  // With no handle there's nothing to page: whatever the query holds isn't
  // this table's.
  const arrived =
    handleId == null || query.isPlaceholderData ? undefined : query.data;
  if (arrived && arrived !== shown) {
    setShown(arrived);
    setShownPage(page);
    if (!viewActive) setBase(arrived);
    const next = arrived.nextCursor;
    if (next && cursors[page + 1] !== next) {
      setCursors({ ...cursors, [page + 1]: next });
    }
  }

  // A page this result doesn't have: start again.
  // At page one there's nothing to start again from: the refusal is about
  // the request itself (#1305: a sort by a column the result doesn't have),
  // so it's shown like any other.
  const startsAgain =
    query.error != null && page > 0 && START_AGAIN.has(query.error.code);
  const [handledError, setHandledError] = useState<ApiError | null>(null);
  if (query.error && query.error !== handledError && startsAgain) {
    setHandledError(query.error);
    setCursors({});
    setPage(0);
    setShownPage(0);
  }

  // #1305: a sort the result refuses is dropped, so the table can't be stuck
  // on a column it no longer has (a header it can't click to clear); the
  // reason stays on screen.
  if (
    query.error &&
    query.error !== handledError &&
    !startsAgain &&
    sort.column !== null &&
    query.error.code === "PORTAL_SQL_INVALID_QUERY"
  ) {
    setHandledError(query.error);
    setViewRefusal(serverErrorMessage(query.error, "This sort didn't work."));
    setSort({ column: null, direction: sort.direction });
  }

  // A page that fails after a dropped sort says why it failed (an access
  // loss, a busy server); the sort's reason comes back once it loads.
  const freshError =
    query.error && !startsAgain && query.error !== handledError
      ? query.error
      : null;
  const failure: HandlePageFailure | null = freshError
    ? classify(freshError)
    : viewRefusal
      ? { kind: "refused", message: viewRefusal }
      : query.error && !startsAgain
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
    ...(serverView ? { search: searchControl, sort: sortControl } : {}),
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
    viewActive,
    base,
    scope: shown?.scope ?? "result",
    error: query.error ?? null,
  };
}
