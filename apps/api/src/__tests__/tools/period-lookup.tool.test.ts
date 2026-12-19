/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockResolveDate = jest
  .fn<(orgId: string, date: string) => Promise<unknown[]>>()
  .mockResolvedValue([]);
const mockLookup = jest
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue({});

jest.unstable_mockModule("../../services/period-set.service.js", () => ({
  PeriodSetService: { resolveDate: mockResolveDate, lookup: mockLookup },
}));
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizations: {
        findById: async () => ({
          id: "org-1",
          timezone: "America/Los_Angeles",
        }),
      },
    },
  },
}));

const { PeriodLookupTool, PeriodLookupInputSchema } =
  await import("../../tools/period-lookup.tool.js");

const exec = async (input: Record<string, unknown>) =>
  new PeriodLookupTool().build("org-1").execute!(input as never, {
    toolCallId: "t",
    messages: [],
    abortSignal: new AbortController().signal,
  });

describe("PeriodLookupTool (#1350)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("resolves a date in every set", async () => {
    const periods = [{ set: "fy", period: { name: "FY2026" } }];
    mockResolveDate.mockResolvedValueOnce(periods);
    expect(await exec({ date: "2025-06-01" })).toEqual({
      date: "2025-06-01",
      periods,
    });
    expect(mockResolveDate).toHaveBeenCalledWith("org-1", "2025-06-01");
  });

  it("looks a named period up against the org's local today", async () => {
    jest.useFakeTimers({ now: new Date("2025-03-01T05:00:00Z") });
    try {
      const found = {
        set: "quarters",
        setName: "Quarters",
        period: { name: "FY2026 Q1", start: "2025-02-01", end: "2025-04-30" },
      };
      mockLookup.mockResolvedValueOnce(found);
      expect(await exec({ set: "quarters", period: "FY2026 Q1" })).toBe(found);
      expect(mockLookup).toHaveBeenCalledWith(
        "org-1",
        "quarters",
        "FY2026 Q1",
        "2025-02-28"
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("returns a miss with the names to retry with", async () => {
    const miss = {
      error: "PERIOD_SET_NOT_FOUND",
      known: ["calendar_year"],
      inSets: ["calendar_quarter"],
    };
    mockLookup.mockResolvedValueOnce(miss);
    expect(await exec({ set: "nope", period: "Q1" })).toBe(miss);
  });

  it.each([
    [{}],
    [{ set: "quarters" }],
    [{ period: "Q1" }],
    [{ date: "June 1" }],
    [{ date: "2025-06-01", extra: true }],
  ])("refuses the input %j", (input) => {
    expect(PeriodLookupInputSchema.safeParse(input).success).toBe(false);
  });

  it("names its modes and the fiscal_year key", () => {
    const { description } = new PeriodLookupTool();
    expect(description).toContain("`fiscal_year`");
    expect(description).toContain("`known`");
    expect(description).toContain("`inSets`");
  });
});
