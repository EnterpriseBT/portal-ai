/**
 * Pagination factory + barrel.
 *
 * `resolveIterator(config)` returns the per-strategy iterator for a
 * `PaginationConfig`. The adapter's per-endpoint loop is identical
 * across strategies — the iterator owns the strategy-specific math
 * (page counter, cursor extraction, Link header parsing).
 */
import {
  PaginationConfigSchema,
  type PaginationConfig,
} from "@portalai/core/models";
import { z } from "zod";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import { ApiError } from "../../../services/http.service.js";
import { noneIterator } from "./none.iterator.js";
import { pageOffsetIterator } from "./page-offset.iterator.js";
import { cursorIterator } from "./cursor.iterator.js";
import { linkHeaderIterator } from "./link-header.iterator.js";
import { linkBodyIterator } from "./link-body.iterator.js";
import { relayIterator } from "./relay.iterator.js";
import { type PageIterator } from "./types.js";

export {
  MAX_PAGES,
  type PageContext,
  type FetchedPage,
  type PageIterator,
} from "./types.js";
export { noneIterator } from "./none.iterator.js";
export { pageOffsetIterator } from "./page-offset.iterator.js";
export { cursorIterator } from "./cursor.iterator.js";
export { linkHeaderIterator, parseLinkHeader } from "./link-header.iterator.js";
export { linkBodyIterator } from "./link-body.iterator.js";
export { relayIterator } from "./relay.iterator.js";
export { PageBudget, type PageBudgetOptions } from "./budget.js";

export function resolveIterator(
  config: PaginationConfig,
  opts: {
    /** #1164: fail a page/offset page that repeats the previous one. Only
     *  certain when records carry an id; a sync sets it from `idField`. */
    detectRepeatedPages?: boolean;
  } = {}
): PageIterator {
  switch (config.strategy) {
    case "none":
      return noneIterator();
    case "pageOffset":
      return pageOffsetIterator(config, {
        detectRepeatedPages: opts.detectRepeatedPages ?? false,
      });
    case "cursor":
      return cursorIterator(config);
    case "linkHeader":
      return linkHeaderIterator();
    case "linkBody":
      return linkBodyIterator(config);
    case "relay":
      return relayIterator(config);
  }
}

/**
 * Reconstruct the structured `PaginationConfig` from the flattened
 * table shape (`pagination` text column + `pagination_config` jsonb).
 * Throws `REST_API_PAGINATION_INVALID` when the merged blob fails Zod
 * validation — typically the per-strategy config is missing a
 * required field.
 */
export function reconstructPagination(
  paginationStrategy: string,
  paginationConfig: Record<string, unknown> | null
): PaginationConfig {
  const parsed = PaginationConfigSchema.safeParse({
    strategy: paginationStrategy,
    ...(paginationConfig ?? {}),
  });
  if (!parsed.success) {
    throw new ApiError(
      400,
      ApiCode.REST_API_PAGINATION_INVALID,
      `Pagination config malformed for strategy "${paginationStrategy}"`,
      {
        strategy: paginationStrategy,
        issues: (parsed.error as z.ZodError).issues.map((i) => ({
          path: i.path,
          message: i.message,
        })),
      }
    );
  }
  return parsed.data;
}
