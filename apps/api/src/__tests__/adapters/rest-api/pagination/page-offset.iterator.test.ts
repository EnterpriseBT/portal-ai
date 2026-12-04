import { describe, it, expect } from "@jest/globals";
import type { PaginationPageOffset } from "@portalai/core/models";

import { ApiCode } from "../../../../constants/api-codes.constants.js";
import { pageOffsetIterator } from "../../../../adapters/rest-api/pagination/page-offset.iterator.js";
import {
  MAX_PAGES,
  type FetchedPage,
} from "../../../../adapters/rest-api/pagination/types.js";

/**
 * Page-style fixture: forgiving defaults, every field optional in
 * the schema (param has no default but the test always supplies one).
 */
function fixtureConfig(
  overrides: Partial<Extract<PaginationPageOffset, { style: "page" }>> = {}
): PaginationPageOffset {
  return {
    strategy: "pageOffset",
    style: "page",
    param: "page",
    pageSize: 50,
    startPage: 1,
    stopOnShortPage: true,
    ...overrides,
  };
}

/**
 * Offset-style fixture: every field required per schema, so callers
 * must spell out the offset/size param names + pageSize. Defaults
 * here match a typical ArcGIS-style endpoint.
 */
function offsetFixtureConfig(
  overrides: Partial<Extract<PaginationPageOffset, { style: "offset" }>> = {}
): PaginationPageOffset {
  return {
    strategy: "pageOffset",
    style: "offset",
    param: "resultOffset",
    pageSize: 1000,
    pageSizeParam: "resultRecordCount",
    startPage: 0,
    stopOnShortPage: true,
    ...overrides,
  };
}

function page(records: unknown[]): FetchedPage {
  return { body: records, headers: {}, status: 200, records };
}

/** `n` distinct records, ids from `offset`. */
function rows(n: number, offset: number): unknown[] {
  return Array.from({ length: n }, (_, i) => ({ id: offset + i }));
}

describe("pageOffsetIterator", () => {
  it("yields pageNumber=1, 2, 3 and terminates on an empty array", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 2 })
    );
    const yielded: number[] = [];

    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      if (yielded.length === 1)
        r = await iter.next(page([{ id: "a" }, { id: "b" }]));
      else if (yielded.length === 2)
        r = await iter.next(page([{ id: "c" }, { id: "d" }]));
      else r = await iter.next(page([])); // empty terminates
    }

    expect(yielded).toEqual([1, 2, 3]);
  });

  it("terminates early on a short page when stopOnShortPage is true", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: true, pageSize: 50 })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      // 30 < pageSize → terminate after page 1
      r = await iter.next(page(new Array(30).fill({})));
    }
    expect(yielded).toEqual([1]);
  });

  it("continues past a short page when stopOnShortPage is false", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 50 })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      if (yielded.length === 1)
        r = await iter.next(page(new Array(30).fill({})));
      else r = await iter.next(page([]));
    }
    expect(yielded).toEqual([1, 2]);
  });

  it("honors startPage (e.g. 0-indexed)", async () => {
    const iter = pageOffsetIterator(fixtureConfig({ startPage: 0 }));
    const first = await iter.next();
    expect(first.value!.pageNumber).toBe(0);
  });

  it("isFirstPage is true on the first yield only", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 2 })
    );
    const flags: boolean[] = [];
    let r = await iter.next();
    while (!r.done) {
      flags.push(r.value.isFirstPage);
      if (flags.length === 1) r = await iter.next(page([{}, {}]));
      else r = await iter.next(page([]));
    }
    expect(flags).toEqual([true, false]);
  });

  // #1164: the ceiling moved to PageBudget (budget.test.ts), which the
  // sync loop consults before every page; the iterator has no bound of its
  // own, so a user limit and the ceiling are enforced in one place.
  it("has no page ceiling of its own: it keeps yielding past MAX_PAGES", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 1 })
    );

    let r = await iter.next();
    let pages = 0;
    while (!r.done && pages <= MAX_PAGES) {
      pages++;
      r = await iter.next(page([{ id: pages }]));
    }
    expect(r.done).toBe(false);
    expect(pages).toBe(MAX_PAGES + 1);
  });

  it("doesn't compare pages when told not to: keyless rows can repeat (code review)", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 2 }),
      { detectRepeatedPages: false }
    );
    const same = [{ value: 0 }, { value: 0 }];
    await iter.next();
    await iter.next(page([...same]));
    const r = await iter.next(page([...same]));
    expect(r.done).toBe(false);
  });

  it("fails with REST_API_PAGINATION_PAGE_REPEATED when a page repeats the previous one (#1164)", async () => {
    const iter = pageOffsetIterator(
      fixtureConfig({ stopOnShortPage: false, pageSize: 2 })
    );
    const same = [{ id: "a" }, { id: "b" }];
    await iter.next();
    await iter.next(page([...same]));
    await expect(iter.next(page([...same]))).rejects.toMatchObject({
      status: 502,
      code: ApiCode.REST_API_PAGINATION_PAGE_REPEATED,
      details: { strategy: "pageOffset", pageNumber: 2 },
    });
  });
});

describe("pageOffsetIterator — offset-style", () => {
  // Offset-style increments by `pageSize` (the row count per page) so
  // the URL sequence matches what row-offset APIs expect:
  //   resultOffset=0, resultOffset=1000, resultOffset=2000, …
  // The page-style branch above unchanged: pageNumber increments by 1.

  it("yields offsets 0, 1000, 2000 with pageSize=1000 + startPage=0", async () => {
    const iter = pageOffsetIterator(
      offsetFixtureConfig({
        stopOnShortPage: false,
        pageSize: 1000,
        startPage: 0,
      })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      // Distinct records per page: identical pages are a repeat (#1164).
      if (yielded.length === 1) r = await iter.next(page(rows(1000, 0)));
      else if (yielded.length === 2)
        r = await iter.next(page(rows(1000, 1000)));
      else r = await iter.next(page([]));
    }
    expect(yielded).toEqual([0, 1000, 2000]);
  });

  it("yields offsets 0, 100, 200 with pageSize=100 + startPage=0", async () => {
    const iter = pageOffsetIterator(
      offsetFixtureConfig({
        stopOnShortPage: false,
        pageSize: 100,
        startPage: 0,
      })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      // Distinct records per page: identical pages are a repeat (#1164).
      if (yielded.length === 1) r = await iter.next(page(rows(100, 0)));
      else if (yielded.length === 2) r = await iter.next(page(rows(100, 100)));
      else r = await iter.next(page([]));
    }
    expect(yielded).toEqual([0, 100, 200]);
  });

  it("honors a non-zero startPage (e.g. 1-indexed row offset)", async () => {
    const iter = pageOffsetIterator(
      offsetFixtureConfig({ pageSize: 50, startPage: 1 })
    );
    const first = await iter.next();
    expect(first.value!.pageNumber).toBe(1);
    const second = await iter.next(page(new Array(50).fill({})));
    expect(second.value!.pageNumber).toBe(51);
  });

  it("terminates on empty page", async () => {
    const iter = pageOffsetIterator(
      offsetFixtureConfig({
        stopOnShortPage: false,
        pageSize: 100,
        startPage: 0,
      })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      r = await iter.next(page([]));
    }
    expect(yielded).toEqual([0]);
  });

  it("terminates early on short page with stopOnShortPage=true", async () => {
    const iter = pageOffsetIterator(
      offsetFixtureConfig({
        stopOnShortPage: true,
        pageSize: 1000,
        startPage: 0,
      })
    );
    const yielded: number[] = [];
    let r = await iter.next();
    while (!r.done) {
      yielded.push(r.value.pageNumber);
      // 250 < pageSize → terminate after this page
      r = await iter.next(page(new Array(250).fill({})));
    }
    expect(yielded).toEqual([0]);
  });
});
