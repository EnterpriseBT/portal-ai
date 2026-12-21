/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockFindById = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ id: "org-1", timezone: "America/Los_Angeles" });

const mockWarn = jest.fn();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizations: { findById: mockFindById },
    },
  },
}));

const mockResolveDate = jest
  .fn<(orgId: string, date: string) => Promise<unknown[]>>()
  .mockResolvedValue([]);

jest.unstable_mockModule("../../services/period-set.service.js", () => ({
  PeriodSetService: { resolveDate: mockResolveDate },
}));

jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    warn: mockWarn,
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { CurrentTimeTool } = await import("../../tools/current-time.tool.js");

beforeEach(() => {
  jest.clearAllMocks();
  mockFindById.mockResolvedValue({
    id: "org-1",
    timezone: "America/Los_Angeles",
  });
});

type Response = {
  now: string;
  viewer: {
    timeZone: string;
    localTime: string;
    source: "browser" | "organization";
  };
  organization: {
    timeZone: string;
    localTime: string;
    fallback: boolean;
    periods: unknown[];
  };
};

const exec = async (
  organizationId = "org-1",
  viewerTimeZone?: string
): Promise<Response> => {
  const result = await new CurrentTimeTool().build(organizationId, {
    viewerTimeZone,
  }).execute!(
    {},
    {
      toolCallId: "t",
      messages: [],
      abortSignal: new AbortController().signal,
    }
  );
  return result as Response;
};

const OFFSET_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

describe("CurrentTimeTool", () => {
  it("returns now and the organization's local time", async () => {
    const r = await exec();
    expect(r.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(r.organization).toMatchObject({
      timeZone: "America/Los_Angeles",
      fallback: false,
    });
    expect(r.organization.localTime).toMatch(OFFSET_ISO);
  });

  it("now is a valid ISO 8601 UTC instant within 1s of Date.now()", async () => {
    const r = await exec();
    const drift = Math.abs(Date.parse(r.now) - Date.now());
    expect(drift).toBeLessThan(1000);
  });

  it("both local times are the same instant as now", async () => {
    const r = await exec("org-1", "Asia/Tokyo");
    // Local times drop sub-second precision; compare at the second.
    const nowSec = Math.floor(Date.parse(r.now) / 1000);
    expect(Math.floor(Date.parse(r.viewer.localTime) / 1000)).toBe(nowSec);
    expect(Math.floor(Date.parse(r.organization.localTime) / 1000)).toBe(
      nowSec
    );
  });

  // #1407: the person asking has a zone of their own.
  it("gives the viewer's local time in the zone their turn carried", async () => {
    const r = await exec("org-1", "Asia/Tokyo");
    expect(r.viewer).toMatchObject({
      timeZone: "Asia/Tokyo",
      source: "browser",
    });
    expect(r.viewer.localTime.endsWith("+09:00")).toBe(true);
  });

  it("uses the organization's zone for the viewer when the turn carried none", async () => {
    const r = await exec();
    expect(r.viewer).toMatchObject({
      timeZone: "America/Los_Angeles",
      source: "organization",
    });
    expect(r.viewer.localTime).toBe(r.organization.localTime);
  });

  it("ignores a viewer zone that isn't one", async () => {
    const r = await exec("org-1", "Mars/Olympus");
    expect(r.viewer).toMatchObject({
      timeZone: "America/Los_Angeles",
      source: "organization",
    });
  });

  it("flags the UTC fallback when the org's timezone is not a valid IANA name", async () => {
    mockFindById.mockResolvedValueOnce({
      id: "org-1",
      timezone: "Mars/Olympus",
    });
    const r = await exec();
    expect(r.organization).toMatchObject({ timeZone: "UTC", fallback: true });
    expect(r.organization.localTime.endsWith("+00:00")).toBe(true);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    const [meta, msg] = mockWarn.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(meta).toMatchObject({
      organizationId: "org-1",
      badValue: "Mars/Olympus",
    });
    expect(msg).toMatch(/UTC/i);
  });

  it("resolves periods on the org's date, not the viewer's (#1350, #1407)", async () => {
    jest.useFakeTimers({ now: new Date("2025-03-01T04:00:00Z") });
    try {
      mockFindById.mockResolvedValueOnce({
        id: "org-1",
        timezone: "America/New_York",
      });
      const periods = [{ set: "calendar_year", period: { name: "2025" } }];
      mockResolveDate.mockResolvedValueOnce(periods);
      const r = await exec("org-1", "Asia/Tokyo");
      // 04:00 UTC on 1 Mar is 13:00 on 1 Mar in Tokyo, but still 28 Feb
      // in New York: the org's day decides the period.
      expect(r.viewer.localTime.startsWith("2025-03-01T13:00:00")).toBe(true);
      expect(r.organization.localTime.startsWith("2025-02-28T23:00:00")).toBe(
        true
      );
      expect(mockResolveDate).toHaveBeenCalledWith("org-1", "2025-02-28");
      expect(r.organization.periods).toBe(periods);
    } finally {
      jest.useRealTimers();
    }
  });

  it("says which time to state and which to resolve periods on", () => {
    const { description } = new CurrentTimeTool();
    expect(description).toContain("`viewer.localTime`");
    expect(description).toContain("`organization.localTime`");
    expect(description).toContain(
      "`fiscalYear: true` marks the organization's fiscal year"
    );
  });

  it("falls back to UTC when the org row is missing entirely", async () => {
    mockFindById.mockResolvedValueOnce(undefined);
    const r = await exec();
    expect(r.organization).toMatchObject({ timeZone: "UTC", fallback: true });
    expect(r.organization.localTime.endsWith("+00:00")).toBe(true);
  });
});
