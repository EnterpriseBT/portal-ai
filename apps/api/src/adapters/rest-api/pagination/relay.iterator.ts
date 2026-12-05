/**
 * Pagination strategy `relay` — GraphQL cursor connections (#1164).
 *
 * The first request sends the cursor variable as null (`buildGraphqlBody`
 * sets it from the context's cursor). After each page:
 *   1. `hasNextPagePath` missing on page 1 → `REST_API_CURSOR_NOT_FOUND`
 *      (a config error); missing later → done.
 *   2. `hasNextPage` anything but `true` → done.
 *   3. An empty page → done.
 *   4. `endCursor` null or "" while `hasNextPage` is true →
 *      `REST_API_CURSOR_NOT_FOUND`.
 *   5. An `endCursor` seen before → `REST_API_PAGINATION_CURSOR_REPEATED`.
 * The ceiling and the user's limits are `PageBudget`'s.
 */
import type { PaginationRelay } from "@portalai/core/models";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import { ApiError } from "../../../services/http.service.js";
import type { PageIterator } from "./types.js";

const PATH_MISSING = Symbol("PATH_MISSING");

function softWalk(body: unknown, path: string): unknown {
  let current: unknown = body;
  for (const seg of path.split(".")) {
    if (current == null || typeof current !== "object") return PATH_MISSING;
    if (!(seg in (current as object))) return PATH_MISSING;
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

export async function* relayIterator(config: PaginationRelay): PageIterator {
  let cursor = "";
  let pageNumber = 1;
  const seen = new Set<string>();

  for (let count = 0; ; count++) {
    const page = yield {
      pageNumber,
      cursor,
      isFirstPage: count === 0,
      isLastPage: false,
    };

    const hasNextPage = softWalk(page.body, config.hasNextPagePath);
    if (hasNextPage === PATH_MISSING) {
      if (count === 0) {
        throw new ApiError(
          502,
          ApiCode.REST_API_CURSOR_NOT_FOUND,
          `hasNextPage path "${config.hasNextPagePath}" not found in first-page response`,
          { strategy: "relay", hasNextPagePath: config.hasNextPagePath }
        );
      }
      return;
    }
    if (hasNextPage !== true) return;
    if (page.records.length === 0) return;

    const endCursor = softWalk(page.body, config.endCursorPath);
    if (
      endCursor === PATH_MISSING ||
      endCursor === null ||
      endCursor === undefined ||
      endCursor === ""
    ) {
      throw new ApiError(
        502,
        ApiCode.REST_API_CURSOR_NOT_FOUND,
        "hasNextPage is true but endCursor is empty.",
        { strategy: "relay", endCursorPath: config.endCursorPath }
      );
    }
    const next = String(endCursor);
    if (seen.has(next)) {
      throw new ApiError(
        502,
        ApiCode.REST_API_PAGINATION_CURSOR_REPEATED,
        "The API returned the same page cursor twice, so pagination would never end.",
        { strategy: "relay", pageNumber }
      );
    }
    seen.add(next);
    cursor = next;
    pageNumber += 1;
  }
}
