import { describe, it, expect } from "@jest/globals";

import { ApiCode } from "../../../../constants/api-codes.constants.js";
import { PageBudget } from "../../../../adapters/rest-api/pagination/budget.js";
import { MAX_PAGES } from "../../../../adapters/rest-api/pagination/types.js";

const E1 = { id: "e1", label: "Issues" };

const records = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: offset + i }));

/** Admit and take `pages` pages of `size` records; returns pages admitted. */
function run(budget: PageBudget, pages: number, size: number): number {
  let admitted = 0;
  for (let p = 0; p < pages; p++) {
    if (!budget.admitPage()) break;
    admitted++;
    budget.take(records(size, p * size));
  }
  return admitted;
}

describe("PageBudget (#1164)", () => {
  it("stops at maxPages and records the truncation when another page is offered", () => {
    const budget = new PageBudget({ maxPages: 3, strategy: "cursor" });
    expect(run(budget, 10, 100)).toBe(3);
    expect(budget.truncation(E1)).toEqual({
      connectorEntityId: "e1",
      entityLabel: "Issues",
      limit: "maxPages",
      value: 3,
      pagesFetched: 3,
      recordsImported: 300,
    });
  });

  it("isn't truncated when the upstream ends exactly at maxPages", () => {
    const budget = new PageBudget({ maxPages: 3, strategy: "cursor" });
    expect(run(budget, 3, 100)).toBe(3);
    expect(budget.truncation(E1)).toBeNull();
  });

  it("cuts the last page so exactly maxRecords are imported", () => {
    const budget = new PageBudget({ maxRecords: 250, strategy: "pageOffset" });
    const kept: unknown[] = [];
    for (let p = 0; p < 10 && budget.admitPage(); p++) {
      kept.push(...budget.take(records(100, p * 100)));
    }
    expect(kept).toHaveLength(250);
    expect(kept[249]).toEqual({ id: 249 });
    expect(budget.truncation(E1)).toMatchObject({
      limit: "maxRecords",
      value: 250,
      pagesFetched: 3,
      recordsImported: 250,
    });
  });

  it("marks a maxRecords limit reached on a page boundary only when another page is offered", () => {
    const exact = new PageBudget({ maxRecords: 200, strategy: "cursor" });
    expect(run(exact, 2, 100)).toBe(2);
    expect(exact.truncation(E1)).toBeNull();

    const more = new PageBudget({ maxRecords: 200, strategy: "cursor" });
    expect(run(more, 5, 100)).toBe(2);
    expect(more.truncation(E1)).toMatchObject({
      limit: "maxRecords",
      recordsImported: 200,
    });
  });

  it("admits streamed records up to maxRecords, then refuses and truncates", () => {
    const budget = new PageBudget({ maxRecords: 3, strategy: "none" });
    expect(budget.admitPage()).toBe(true);
    const admitted = [1, 2, 3, 4, 5].filter(() => budget.admitRecord());
    expect(admitted).toHaveLength(3);
    expect(budget.truncation(E1)).toMatchObject({
      limit: "maxRecords",
      value: 3,
      pagesFetched: 1,
      recordsImported: 3,
    });
  });

  it("streams without a limit, counting records", () => {
    const budget = new PageBudget({ strategy: "none" });
    budget.admitPage();
    for (let i = 0; i < 5; i++) expect(budget.admitRecord()).toBe(true);
    expect(budget.recordsImported).toBe(5);
    expect(budget.truncation(E1)).toBeNull();
  });

  it("throws at the platform ceiling with no user limit, naming the per-endpoint limits", () => {
    const budget = new PageBudget({ strategy: "linkHeader" });
    let thrown: unknown;
    try {
      run(budget, MAX_PAGES + 1, 1);
    } catch (err) {
      thrown = err;
    }
    expect(budget.pagesFetched).toBe(MAX_PAGES);
    expect(thrown).toMatchObject({
      status: 502,
      code: ApiCode.REST_API_PAGINATION_EXCEEDED,
      message:
        "Pagination reached the platform limit of 1,000 pages without finding the end. Set Max pages or Max records on this endpoint to import part of the data.",
      details: { strategy: "linkHeader", maxPages: MAX_PAGES },
    });
  });

  it("a user maxPages equal to the ceiling truncates instead of throwing", () => {
    const budget = new PageBudget({ maxPages: MAX_PAGES, strategy: "cursor" });
    expect(run(budget, MAX_PAGES + 1, 1)).toBe(MAX_PAGES);
    expect(budget.truncation(E1)).toMatchObject({ limit: "maxPages" });
  });

  it("stops as a truncation at the ceiling when maxRecords would need more pages (#1309)", () => {
    const budget = new PageBudget({
      maxRecords: 50_000,
      ceilingPages: 3,
      strategy: "linkBody",
    });
    expect(run(budget, 10, 38)).toBe(3);
    expect(budget.stoppedAtLimitBoundary).toBe(true);
    expect(budget.truncation(E1)).toEqual({
      connectorEntityId: "e1",
      entityLabel: "Issues",
      limit: "platformPages",
      value: 3,
      pagesFetched: 3,
      recordsImported: 114,
    });
  });

  it("an empty page past the ceiling means a maxRecords sync reached the end (#1309)", () => {
    const budget = new PageBudget({
      maxRecords: 50_000,
      ceilingPages: 3,
      strategy: "pageOffset",
    });
    expect(run(budget, 4, 38)).toBe(3);
    budget.reachedEnd();
    expect(budget.truncation(E1)).toBeNull();
  });

  it("maxRecords reached on the ceiling's last page is a maxRecords stop (#1309)", () => {
    const budget = new PageBudget({
      maxRecords: 100,
      ceilingPages: 3,
      strategy: "cursor",
    });
    expect(run(budget, 10, 40)).toBe(3);
    expect(budget.truncation(E1)).toMatchObject({
      limit: "maxRecords",
      value: 100,
      recordsImported: 100,
    });
  });

  it("honours the ceiling it's given", () => {
    const budget = new PageBudget({ ceilingPages: 2, strategy: "cursor" });
    expect(budget.admitPage()).toBe(true);
    expect(budget.admitPage()).toBe(true);
    expect(() => budget.admitPage()).toThrow(
      expect.objectContaining({ details: { strategy: "cursor", maxPages: 2 } })
    );
  });

  it("refuses further pages once take has cut a page", () => {
    const budget = new PageBudget({ maxRecords: 5, strategy: "cursor" });
    budget.admitPage();
    expect(budget.take(records(8))).toHaveLength(5);
    expect(budget.admitPage()).toBe(false);
    expect(budget.truncation(E1)).toMatchObject({
      limit: "maxRecords",
      pagesFetched: 1,
    });
  });

  it("leaves a refused page's stop open, and an empty peek clears it (code review)", () => {
    const budget = new PageBudget({ maxPages: 2, strategy: "pageOffset" });
    expect(run(budget, 3, 10)).toBe(2);
    expect(budget.stoppedAtLimitBoundary).toBe(true);
    budget.reachedEnd();
    expect(budget.truncation(E1)).toBeNull();
  });

  it("a page cut at maxRecords is truncated for certain: no peek, and reachedEnd can't clear it", () => {
    const budget = new PageBudget({ maxRecords: 5, strategy: "pageOffset" });
    budget.admitPage();
    budget.take(records(8));
    expect(budget.stoppedAtLimitBoundary).toBe(false);
    budget.reachedEnd();
    expect(budget.truncation(E1)).toMatchObject({ limit: "maxRecords" });
  });
});
