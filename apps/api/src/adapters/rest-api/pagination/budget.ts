/**
 * Per-endpoint page and record budget for one sync (#1164).
 *
 * The one place the user's `maxPages` / `maxRecords` and the platform
 * page ceiling are enforced, for every strategy and for the streaming
 * path. The sync loop asks `admitPage()` before each fetch and passes
 * each page's records through `take()`; the streaming loop asks
 * `admitRecord()` per record.
 *
 * - A user limit stops the sync as a success. It's recorded as a
 *   truncation only when the upstream had more: another page was
 *   offered, a page was cut, or a streamed record arrived past the limit.
 *   An upstream that ends exactly at the limit isn't truncated.
 * - A user `maxPages` is never above the ceiling (core validates it), so
 *   it always stops first. A user `maxRecords` can need more pages than the
 *   ceiling allows: the user asked for part of the data, so the ceiling
 *   stops that sync as a truncation too (`platformPages`, #1309).
 * - With no user limit, the ceiling fails the sync
 *   (REST_API_PAGINATION_EXCEEDED), naming the per-endpoint limits, so an
 *   upstream that pages forever still reads as a misconfiguration.
 * - The ceiling is an input, so a future tier can clamp it.
 */
import type { PaginationConfig, SyncTruncation } from "@portalai/core/models";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import { ApiError } from "../../../services/http.service.js";
import { MAX_PAGES } from "./types.js";

export interface PageBudgetOptions {
  maxPages?: number;
  maxRecords?: number;
  /** Defaults to the platform ceiling, `MAX_PAGES`. */
  ceilingPages?: number;
  strategy: PaginationConfig["strategy"];
}

type Limit = SyncTruncation["limit"];

export class PageBudget {
  private readonly maxPages?: number;
  private readonly maxRecords?: number;
  private readonly ceilingPages: number;
  private readonly strategy: PaginationConfig["strategy"];
  private pages = 0;
  private records = 0;
  private stoppedBy: Limit | null = null;
  /** The stop came from a page refused at a limit, not a page cut short. */
  private stoppedAtPage = false;

  constructor(opts: PageBudgetOptions) {
    this.maxPages = opts.maxPages;
    this.maxRecords = opts.maxRecords;
    this.ceilingPages = opts.ceilingPages ?? MAX_PAGES;
    this.strategy = opts.strategy;
  }

  get pagesFetched(): number {
    return this.pages;
  }

  get recordsImported(): number {
    return this.records;
  }

  /** A user limit has stopped this endpoint (a page cut, or a page refused). */
  get stopped(): boolean {
    return this.stoppedBy !== null;
  }

  /**
   * The stop is a page refused at a limit, so whether the upstream had more
   * is still open: a strategy that learns its end from the next page
   * (page/offset) offers one even when the upstream ended exactly at the
   * limit. The caller peeks that page and calls `reachedEnd` if it's empty.
   */
  get stoppedAtLimitBoundary(): boolean {
    return this.stoppedBy !== null && this.stoppedAtPage;
  }

  /** The page past the limit was empty: the upstream ended there. */
  reachedEnd(): void {
    if (this.stoppedAtPage) this.stoppedBy = null;
  }

  /**
   * Before each page. `false` stops the sync at a user limit, or at the
   * ceiling when `maxRecords` is set (recorded as a truncation); throws at
   * the ceiling when no user limit applies.
   */
  admitPage(): boolean {
    if (this.stoppedBy) return false;
    if (this.maxRecords !== undefined && this.records >= this.maxRecords) {
      this.stoppedBy = "maxRecords";
      this.stoppedAtPage = true;
      return false;
    }
    if (this.maxPages !== undefined && this.pages >= this.maxPages) {
      this.stoppedBy = "maxPages";
      this.stoppedAtPage = true;
      return false;
    }
    if (this.pages >= this.ceilingPages) {
      if (this.maxRecords !== undefined) {
        this.stoppedBy = "platformPages";
        this.stoppedAtPage = true;
        return false;
      }
      throw new ApiError(
        502,
        ApiCode.REST_API_PAGINATION_EXCEEDED,
        `Pagination reached the platform limit of ${this.ceilingPages.toLocaleString("en-US")} pages without finding the end. Set Max pages or Max records on this endpoint to import part of the data.`,
        { strategy: this.strategy, maxPages: this.ceilingPages }
      );
    }
    this.pages += 1;
    return true;
  }

  /** A fetched page's records, cut so no more than `maxRecords` are imported. */
  take<T>(records: T[]): T[] {
    if (this.maxRecords === undefined) {
      this.records += records.length;
      return records;
    }
    const room = Math.max(this.maxRecords - this.records, 0);
    if (records.length > room) {
      this.records += room;
      this.stoppedBy = "maxRecords";
      return records.slice(0, room);
    }
    this.records += records.length;
    return records;
  }

  /** Streaming path: one record. `false` once `maxRecords` were admitted. */
  admitRecord(): boolean {
    if (this.maxRecords !== undefined && this.records >= this.maxRecords) {
      this.stoppedBy = "maxRecords";
      return false;
    }
    this.records += 1;
    return true;
  }

  /** The truncation to record for this endpoint, or null when it reached the end. */
  truncation(entity: { id: string; label: string }): SyncTruncation | null {
    if (!this.stoppedBy) return null;
    const value =
      this.stoppedBy === "maxPages"
        ? this.maxPages!
        : this.stoppedBy === "platformPages"
          ? this.ceilingPages
          : this.maxRecords!;
    return {
      connectorEntityId: entity.id,
      entityLabel: entity.label,
      limit: this.stoppedBy,
      value,
      pagesFetched: this.pages,
      recordsImported: this.records,
    };
  }
}
