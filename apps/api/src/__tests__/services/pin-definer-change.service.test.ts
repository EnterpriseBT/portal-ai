/**
 * #1248: the exposure count's time bound. The rest of
 * `PinDefinerChangeService` is covered end to end by the definer and
 * exposure integration suites; a timeout can't be forced there.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError } from "../../services/http.service.js";

const mockFindPin = jest.fn<(id: string) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: { portalResults: { findById: mockFindPin } },
    transaction: jest.fn(),
  },
}));

const set = { can: () => true, check: () => undefined };
class GroupNotFoundForPrincipalError extends Error {}
jest.unstable_mockModule("../../services/permission.service.js", () => ({
  GroupNotFoundForPrincipalError,
  PermissionService: { loadSet: async () => set },
}));

const mockResolveExecution = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/pin-definer.service.js", () => ({
  PinDefinerService: {
    resolveExecution: mockResolveExecution,
    isUnavailable: () => false,
    unavailableError: jest.fn(),
  },
}));

const mockViews = jest.fn<() => Promise<unknown>>();
const mockRun = jest.fn<(p: { sql: string }) => Promise<unknown>>();
jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  stationScope: (stationId: string) => ({ kind: "station", stationId }),
  SOURCE_VIEW_KEY: "source",
  userPrincipal: (userId: string) => ({ type: "user", userId }),
  sessionExecutionKey: () => "k",
  PortalSqlService: {
    resolveGrantedViewColumns: mockViews,
    runSqlQuery: mockRun,
    explainSqlQuery: jest.fn(),
  },
}));

const { PinDefinerChangeService } =
  await import("../../services/pin-definer-change.service.js");

const ctx = { userId: "u-1", organizationId: "org-1", roles: [] } as never;

describe("PinDefinerChangeService.exposure (#1248)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindPin.mockResolvedValue({
      id: "pin-1",
      organizationId: "org-1",
      createdBy: "u-1",
      type: "data-table",
      definerPrincipalType: "user",
      definerPrincipalId: "u-1",
      content: {
        pipeline: {
          sql: "SELECT 1 FROM slow, fast",
          stationId: "st-1",
          organizationId: "org-1",
        },
      },
    });
    mockResolveExecution.mockResolvedValue({
      principal: { type: "user", userId: "u-1" },
      key: "user:u-1",
    });
    mockViews.mockResolvedValue({
      views: [
        { view: { id: "v-s", key: "slow", label: "Slow" }, columns: [{}, {}] },
        { view: { id: "v-f", key: "fast", label: "Fast" }, columns: [{}] },
        // Readable with the pin's access, but its query never names it.
        { view: { id: "v-u", key: "unused", label: "Unused" }, columns: [{}] },
      ],
    });
  });

  it("reports a count that ran out of time as null, and the rest as counted", async () => {
    mockRun.mockImplementation(async ({ sql }) => {
      if (sql.includes('"slow"')) {
        throw new ApiError(400, ApiCode.PORTAL_SQL_TIMEOUT, "timed out");
      }
      return { rows: [{ n: "7" }] };
    });
    await expect(
      PinDefinerChangeService.exposure(ctx, "pin-1")
    ).resolves.toEqual({
      mode: "user",
      sources: [
        { key: "fast", label: "Fast", rowCount: 7, columnCount: 1 },
        { key: "slow", label: "Slow", rowCount: null, columnCount: 2 },
      ],
    });
  });

  it("runs its counts one at a time", async () => {
    let inFlight = 0;
    let most = 0;
    mockRun.mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { rows: [{ n: "1" }] };
    });
    await PinDefinerChangeService.exposure(ctx, "pin-1");
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });

  it("lists nothing for a query it can't parse", async () => {
    mockFindPin.mockResolvedValueOnce({
      id: "pin-1",
      organizationId: "org-1",
      createdBy: "u-1",
      type: "data-table",
      definerPrincipalType: "user",
      definerPrincipalId: "u-1",
      content: {
        pipeline: {
          sql: "not sql",
          stationId: "st-1",
          organizationId: "org-1",
        },
      },
    });
    await expect(
      PinDefinerChangeService.exposure(ctx, "pin-1")
    ).resolves.toEqual({ mode: "user", sources: [] });
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("lets any other failure through", async () => {
    mockRun.mockRejectedValue(new Error("boom"));
    await expect(
      PinDefinerChangeService.exposure(ctx, "pin-1")
    ).rejects.toThrow("boom");
  });
});
