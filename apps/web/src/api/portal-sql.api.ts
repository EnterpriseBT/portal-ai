import {
  useAuthMutation,
  useAuthQuery,
  LONG_WRITE_TIMEOUT_MS,
} from "../utils/api.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";
import type {
  QueryHandleSnapshotResponse,
  WidgetRefreshResponse,
} from "@portalai/core/contracts";

/**
 * Frontend SDK for the portal-sql query-handle endpoints (#85 Phase 3).
 *
 * Snapshot fetch returns a paged window of rows the server staged in
 * Redis. The handle was produced by `sql_query` / `visualize_d3` /
 * `visualize_map` for result sets exceeding `INLINE_ROWS_THRESHOLD`.
 */

/** One page of a handle (#1267): its rows, the saved count (`total`), and
 *  whether and how to page past the saved rows. */
export type HandleSnapshotPayload = QueryHandleSnapshotResponse;

/** A page by `offset` within the saved rows, or by the previous page's
 *  `nextCursor` past them (#1267). */
export interface HandleSnapshotParams {
  offset?: number;
  limit?: number;
  cursor?: string;
  /** #1305: search and sort the whole result. */
  search?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
}

function handleSnapshotUrl(handleId: string, params: HandleSnapshotParams) {
  const query = new URLSearchParams({
    limit: String(params.limit ?? 5_000),
  });
  if (params.cursor !== undefined) query.set("cursor", params.cursor);
  else query.set("offset", String(params.offset ?? 0));
  if (params.search) query.set("search", params.search);
  if (params.sortBy) {
    query.set("sortBy", params.sortBy);
    query.set("sortDir", params.sortDir ?? "asc");
  }
  return `/api/portal-sql/handle/${encodeURIComponent(handleId)}?${query}`;
}

export const portalSql = {
  /**
   * Paged snapshot of a query handle's staged rows. Surfaces
   * READ_HANDLE_EXPIRED via the standard SDK error path when the
   * handle's cache has aged out (24h TTL).
   */
  handleSnapshot: (
    handleId: string,
    params: HandleSnapshotParams = {},
    options?: QueryOptions<HandleSnapshotPayload>
  ) =>
    useAuthQuery<HandleSnapshotPayload>(
      queryKeys.portalSql.handleSnapshot(handleId, params),
      handleSnapshotUrl(handleId, params),
      undefined,
      options
    ),

  /**
   * Imperative paged snapshot read (#268) — drives the D3 widget's
   * progressive fetch loop (`useProgressiveHandleRows`), which issues
   * one call per page as the loop advances. A per-invocation GET, so
   * it rides `useAuthMutation` rather than a keyed declarative query.
   */
  handleSnapshotPage: () =>
    useAuthMutation<
      HandleSnapshotPayload,
      { handleId: string; offset: number; limit: number }
    >({
      url: (vars) =>
        `/api/portal-sql/handle/${encodeURIComponent(vars.handleId)}?offset=${
          vars.offset
        }&limit=${vars.limit}`,
      method: "GET",
      body: () => undefined,
    }),

  /**
   * Re-execute a persisted `d3` widget's durable pipeline for fresh data
   * (#270). Reference-based — the server holds the SQL; the client sends only
   * `{ messageId, blockIndex }`. Returns a fresh delivery (inline rows or a new
   * handle envelope) the widget swaps into its render branch. Imperative, so it
   * rides `useAuthMutation` (fired on mount/visibility or the manual button).
   */
  widgetRefresh: () =>
    useAuthMutation<
      WidgetRefreshResponse,
      { messageId: string; blockIndex: number }
    >({
      url: () => `/api/portal-sql/widget-refresh`,
      timeoutMs: LONG_WRITE_TIMEOUT_MS,
      method: "POST",
      body: (vars) => vars,
      // #753: a read shaped as a POST. A manual refresh must not join the
      // auto-refresh already in flight, or it shows the older data.
      dedupeInFlight: false,
    }),
};
