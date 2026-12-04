import { describe, it, expect } from "@jest/globals";
import type { PaginationRelay } from "@portalai/core/models";

import { ApiCode } from "../../../../constants/api-codes.constants.js";
import { relayIterator } from "../../../../adapters/rest-api/pagination/relay.iterator.js";
import type { FetchedPage } from "../../../../adapters/rest-api/pagination/types.js";

const CONFIG: PaginationRelay = {
  strategy: "relay",
  hasNextPagePath: "data.issues.pageInfo.hasNextPage",
  endCursorPath: "data.issues.pageInfo.endCursor",
  cursorVariable: "after",
};

function page(
  pageInfo: Record<string, unknown> | undefined,
  records: unknown[] = [{ id: 1 }]
): FetchedPage {
  const issues = pageInfo === undefined ? {} : { pageInfo };
  return {
    body: { data: { issues } },
    headers: {},
    status: 200,
    records,
  };
}

describe("relayIterator (#1164)", () => {
  it("starts with an empty cursor and follows endCursor until hasNextPage is false", async () => {
    const iter = relayIterator(CONFIG);
    const contexts: Array<{ pageNumber: number; cursor: string }> = [];
    let r = await iter.next();
    const pages = [
      page({ hasNextPage: true, endCursor: "c2" }),
      page({ hasNextPage: true, endCursor: "c3" }),
      page({ hasNextPage: false, endCursor: "c3" }),
    ];
    for (const p of pages) {
      if (r.done) break;
      contexts.push({ pageNumber: r.value.pageNumber, cursor: r.value.cursor });
      r = await iter.next(p);
    }
    expect(r.done).toBe(true);
    expect(contexts).toEqual([
      { pageNumber: 1, cursor: "" },
      { pageNumber: 2, cursor: "c2" },
      { pageNumber: 3, cursor: "c3" },
    ]);
  });

  it("throws REST_API_CURSOR_NOT_FOUND when hasNextPage is missing on the first page, naming the path", async () => {
    const iter = relayIterator(CONFIG);
    await iter.next();
    await expect(iter.next(page(undefined))).rejects.toMatchObject({
      status: 502,
      code: ApiCode.REST_API_CURSOR_NOT_FOUND,
      message: expect.stringContaining("data.issues.pageInfo.hasNextPage"),
    });
  });

  it("ends when hasNextPage is missing after the first page", async () => {
    const iter = relayIterator(CONFIG);
    await iter.next();
    await iter.next(page({ hasNextPage: true, endCursor: "c2" }));
    expect((await iter.next(page(undefined))).done).toBe(true);
  });

  it("throws REST_API_CURSOR_NOT_FOUND when hasNextPage is true but endCursor is empty", async () => {
    for (const endCursor of [null, ""]) {
      const iter = relayIterator(CONFIG);
      await iter.next();
      await expect(
        iter.next(page({ hasNextPage: true, endCursor }))
      ).rejects.toMatchObject({
        code: ApiCode.REST_API_CURSOR_NOT_FOUND,
        message: "hasNextPage is true but endCursor is empty.",
      });
    }
  });

  it("fails with REST_API_PAGINATION_CURSOR_REPEATED when an endCursor comes back twice", async () => {
    const iter = relayIterator(CONFIG);
    await iter.next();
    await iter.next(page({ hasNextPage: true, endCursor: "c2" }));
    await expect(
      iter.next(page({ hasNextPage: true, endCursor: "c2" }))
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_PAGINATION_CURSOR_REPEATED,
      details: { strategy: "relay", pageNumber: 2 },
    });
  });

  it("ends on an empty page even when hasNextPage is true", async () => {
    const iter = relayIterator(CONFIG);
    await iter.next();
    const r = await iter.next(page({ hasNextPage: true, endCursor: "c2" }, []));
    expect(r.done).toBe(true);
  });

  it('reads a hasNextPage of the string "true" as false: only the boolean continues', async () => {
    const iter = relayIterator(CONFIG);
    await iter.next();
    const r = await iter.next(page({ hasNextPage: "true", endCursor: "c2" }));
    expect(r.done).toBe(true);
  });
});
