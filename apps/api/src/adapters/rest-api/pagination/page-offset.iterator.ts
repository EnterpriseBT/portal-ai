/**
 * Pagination strategy `pageOffset` — emit `{{pageNumber}}` per page,
 * incrementing by 1 for page-style (`?page=1, 2, 3, …`) and by
 * `pageSize` for offset-style (`?resultOffset=0, 1000, 2000, …`).
 *
 * Termination policies:
 *   1. Records array is empty → done.
 *   2. `stopOnShortPage` is on and `records.length < pageSize` → done
 *      (saves the no-op last fetch).
 *   3. The same records as the previous page → `REST_API_PAGINATION_PAGE_REPEATED` (#1164). The ceiling is `PageBudget`'s.
 *
 * The iterator doesn't touch the request itself — it just publishes
 * `pageNumber` (the caller substitutes it into headers / queryParams /
 * bodyTemplate via the templating util).
 */
import { createHash } from "node:crypto";

import type { PaginationPageOffset } from "@portalai/core/models";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import { ApiError } from "../../../services/http.service.js";
import type { PageIterator } from "./types.js";

export async function* pageOffsetIterator(
  config: PaginationPageOffset,
  opts: { detectRepeatedPages?: boolean } = { detectRepeatedPages: true }
): PageIterator {
  let pageNumber = config.startPage;
  // page-style → +1 per page; offset-style → +pageSize per page (the
  // URL parameter counts rows, not page numbers). See #81.
  const step = config.style === "offset" ? config.pageSize : 1;
  let previous: string | null = null;
  // #1164: no page bound here; PageBudget enforces the ceiling.
  for (let count = 0; ; count++) {
    const page = yield {
      pageNumber,
      cursor: "",
      isFirstPage: count === 0,
      isLastPage: false,
    };
    if (page.records.length === 0) return;
    if (config.stopOnShortPage && page.records.length < config.pageSize) return;
    // #1164: an upstream that ignores the page parameter returns the same
    // records every time; stop it here rather than at the ceiling. Only
    // when records carry an id: keyless rows can legitimately repeat.
    if (!opts.detectRepeatedPages) {
      pageNumber += step;
      continue;
    }
    const digest = createHash("sha256")
      .update(JSON.stringify(page.records))
      .digest("hex");
    if (digest === previous) {
      throw new ApiError(
        502,
        ApiCode.REST_API_PAGINATION_PAGE_REPEATED,
        "The API returned the same page of records twice; check the page parameter.",
        { strategy: "pageOffset", pageNumber }
      );
    }
    previous = digest;
    pageNumber += step;
  }
}
