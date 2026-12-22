/* global AbortController */
import { describe, it, expect } from "@jest/globals";

const { FunctionLookupTool, FunctionLookupInputSchema, FUNCTION_LOOKUP_LIMIT } =
  await import("../../tools/function-lookup.tool.js");

type Result = {
  matches: Array<Record<string, unknown>>;
  total: number;
  families?: string[];
};

const exec = async (input: Record<string, unknown>) =>
  (await new FunctionLookupTool().build().execute!(input as never, {
    toolCallId: "t",
    messages: [],
    abortSignal: new AbortController().signal,
  })) as Result;

describe("FunctionLookupTool (#1370)", () => {
  it("finds PMT by purpose, with its signature, example and NULL rule", async () => {
    const r = await exec({ query: "loan payment" });
    expect(r.matches[0]).toMatchObject({
      name: "PMT",
      family: "financial",
      signature: "PMT(rate, nper, pv, [fv], [type])",
      example: expect.stringContaining("PMT("),
      nullWhen: expect.any(String),
      volatile: false,
    });
    expect(r.matches.length).toBeLessThanOrEqual(FUNCTION_LOOKUP_LIMIT);
    expect(r.total).toBeGreaterThanOrEqual(r.matches.length);
  });

  it("names a dual-form function's other form", async () => {
    const r = await exec({ query: "IRR" });
    expect(r.matches[0]).toMatchObject({
      name: "IRR",
      example: "IRR(amount ORDER BY period)",
      alsoCallableAs: expect.stringContaining("ARRAY["),
    });
  });

  it("returns a PostgreSQL function without a signature", async () => {
    const r = await exec({ query: "date_trunc" });
    expect(r.matches[0]).toMatchObject({
      name: "DATE_TRUNC",
      family: "sql",
      signature: null,
      example: null,
    });
  });

  it("filters by family", async () => {
    const r = await exec({ query: "rate", family: "ratio" });
    expect(r.matches.length).toBeGreaterThan(0);
    expect(r.matches.every((m) => m.family === "ratio")).toBe(true);
  });

  it("on a miss, lists the families to browse", async () => {
    const r = await exec({ query: "football scores tonight" });
    expect(r.matches).toEqual([]);
    expect(r.families).toEqual(
      expect.arrayContaining(["financial", "ratio", "sql"])
    );
  });

  it("refuses an empty query, an unknown family and extra keys", () => {
    expect(FunctionLookupInputSchema.safeParse({ query: "" }).success).toBe(
      false
    );
    expect(
      FunctionLookupInputSchema.safeParse({ query: "pmt", family: "nope" })
        .success
    ).toBe(false);
    expect(
      FunctionLookupInputSchema.safeParse({ query: "pmt", limit: 3 }).success
    ).toBe(false);
  });
});
