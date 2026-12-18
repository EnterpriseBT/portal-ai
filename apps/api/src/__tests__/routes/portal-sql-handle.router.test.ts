import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import request from "supertest";
import express, { Request, Response, NextFunction } from "express";

// ── Mocks ────────────────────────────────────────────────────────────

// The page read (#1267: getPage, which reads the snapshot and continues past it).
const mockGetSnapshot = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGetMeta = jest.fn<() => Promise<unknown>>();
const mockAuthorizeCallerRead = jest.fn<() => Promise<void>>();
const mockPageRerunsQuery = jest
  .fn<(...args: unknown[]) => boolean>()
  .mockReturnValue(false);
// #1305: with no view, the parent itself; a view runs `beforeBuild` once and
// serves the derived handle.
type ResolveView = (
  id: string,
  meta: unknown,
  view: unknown,
  hooks?: { beforeBuild?: () => Promise<void> }
) => Promise<{ handleId: string; meta: unknown }>;
const passThrough: ResolveView = async (id, meta, view, hooks) => {
  if (!view) return { handleId: id, meta };
  await hooks?.beforeBuild?.();
  return {
    handleId: "qh-derived",
    meta: { ...(meta as object), derived: true },
  };
};
const mockResolveView = jest.fn<ResolveView>(passThrough);
jest.unstable_mockModule("../../services/portal-sql-handle.service.js", () => ({
  PortalSqlHandleService: {
    getPage: mockGetSnapshot,
    getMeta: mockGetMeta,
    authorizeCallerRead: mockAuthorizeCallerRead,
    pageRerunsQuery: mockPageRerunsQuery,
    resolveView: mockResolveView,
  },
}));

// #1267: the per-user window the handle-pages bucket counts in.
const mockIncrementRateWindow = jest
  .fn<(...args: unknown[]) => Promise<number>>()
  .mockResolvedValue(1);
jest.unstable_mockModule("../../utils/rate-limit.util.js", () => ({
  RATE_WINDOW_MS: 60_000,
  REDIS_OP_TIMEOUT_MS: 500,
  incrementRateWindow: mockIncrementRateWindow,
  secondsUntilWindowEnd: () => 30,
  incrementFixedWindow: jest.fn(),
}));

const mockAuthorizePinHandle = jest.fn<() => Promise<void>>();
jest.unstable_mockModule("../../services/pin-definer.service.js", () => ({
  PinDefinerService: { authorizeHandleRead: mockAuthorizePinHandle },
  DefinerAccessLostError: class DefinerAccessLostError extends Error {},
}));

jest.unstable_mockModule("../../middleware/metadata.middleware.js", () => ({
  getApplicationMetadata: (
    req: Request,
    _res: Response,
    next: NextFunction
  ) => {
    req.application = {
      metadata: { organizationId: "org-001", userId: "user-001" },
    } as never;
    req.auth = { payload: { sub: "auth0|user-001" } } as never;
    next();
  },
}));

const { portalSqlHandleRouter } =
  await import("../../routes/portal-sql-handle.router.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");
const { ApiError } = await import("../../services/http.service.js");

// ── App setup ────────────────────────────────────────────────────────

const app = express();
app.use("/api/portal-sql", portalSqlHandleRouter);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.status ?? 500).json({
    success: false,
    code: err.code ?? "UNKNOWN",
    message: err.message,
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPageRerunsQuery.mockReturnValue(false);
  mockIncrementRateWindow.mockResolvedValue(1);
  mockResolveView.mockImplementation(passThrough);
  // The caller's own handle (same org and user) unless a test says otherwise.
  mockGetMeta.mockResolvedValue({
    _organizationId: "org-001",
    _userId: "user-001",
  });
});

describe("GET /api/portal-sql/handle/:handleId — snapshot", () => {
  it("returns a paged window from PortalSqlHandleService.getSnapshot", async () => {
    mockGetSnapshot.mockResolvedValueOnce({
      rows: [{ x: 1 }, { x: 2 }],
      total: 2,
      offset: 0,
      limit: 100,
    });

    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?offset=0&limit=100"
    );

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.payload).toEqual({
      rows: [{ x: 1 }, { x: 2 }],
      total: 2,
      offset: 0,
      limit: 100,
    });
    expect(mockGetSnapshot).toHaveBeenCalledWith(
      "qh-abc",
      expect.objectContaining({ _organizationId: "org-001" }),
      { offset: 0, limit: 100 }
    );
  });

  it("defaults the limit to 1000 when query params are omitted", async () => {
    mockGetSnapshot.mockResolvedValueOnce({
      rows: [],
      total: 0,
      offset: 0,
      limit: 1_000,
    });
    await request(app).get("/api/portal-sql/handle/qh-abc");
    expect(mockGetSnapshot).toHaveBeenCalledWith("qh-abc", expect.anything(), {
      limit: 1_000,
    });
  });

  it("returns the service's typed error when the handle has expired", async () => {
    const err = Object.assign(new Error("expired"), {
      status: 404,
      code: ApiCode.READ_HANDLE_EXPIRED,
    });
    mockGetSnapshot.mockRejectedValueOnce(err);

    const res = await request(app).get("/api/portal-sql/handle/qh-missing");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
  });

  it.each([
    ["a negative offset", "offset=-5"],
    ["a limit over 5,000", "limit=5001"],
    ["a zero limit", "limit=0"],
    ["offset with a cursor", "offset=0&cursor=abc"],
  ])("refuses %s as an invalid query (#1267)", async (_label, query) => {
    const res = await request(app).get(
      `/api/portal-sql/handle/qh-abc?${query}`
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.PORTAL_SQL_INVALID_QUERY);
    expect(mockGetMeta).not.toHaveBeenCalled();
  });

  it("passes a cursor through to the page read (#1267)", async () => {
    mockGetSnapshot.mockResolvedValueOnce({ rows: [] });
    await request(app).get(
      "/api/portal-sql/handle/qh-abc?cursor=abc&limit=100"
    );
    expect(mockGetSnapshot).toHaveBeenCalledWith("qh-abc", expect.anything(), {
      cursor: "abc",
      limit: 100,
    });
  });
});

// #1267: a page that re-runs the query counts in its own per-user bucket,
// after the read is authorized; a page of saved rows counts in none.
describe("GET /api/portal-sql/handle/:handleId — page rate limit (#1267)", () => {
  it("doesn't count a page of saved rows", async () => {
    mockGetSnapshot.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?offset=0"
    );
    expect(res.status).toBe(200);
    expect(mockIncrementRateWindow).not.toHaveBeenCalled();
  });

  it("counts a page that re-runs the query in the handle-pages bucket", async () => {
    mockPageRerunsQuery.mockReturnValue(true);
    mockGetSnapshot.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?cursor=abc"
    );
    expect(res.status).toBe(200);
    expect(mockIncrementRateWindow).toHaveBeenCalledWith(
      "authed-handle-pages:auth0|user-001",
      expect.any(Number)
    );
  });

  it("refuses a page over the limit with 429, without re-running the query", async () => {
    mockPageRerunsQuery.mockReturnValue(true);
    mockIncrementRateWindow.mockResolvedValue(1_000_000);
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?cursor=abc"
    );
    expect(res.status).toBe(429);
    expect(res.body.code).toBe(ApiCode.PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  it("checks access before counting the page", async () => {
    mockPageRerunsQuery.mockReturnValue(true);
    mockGetMeta.mockResolvedValueOnce({
      _organizationId: "org-002",
      _userId: "user-001",
    });
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?cursor=abc"
    );
    expect(res.status).toBe(404);
    expect(mockIncrementRateWindow).not.toHaveBeenCalled();
  });
});

// #685: a handle is readable only by its own org, and by its own user when
// the handle records one. Anything else is the same 404 as an expired
// handle, so the check reveals nothing.
describe("GET /api/portal-sql/handle/:handleId — authorization (#685)", () => {
  const ok = { rows: [], total: 0, offset: 0, limit: 1_000 };

  it("serves the caller's own handle", async () => {
    mockGetSnapshot.mockResolvedValueOnce(ok);
    const res = await request(app).get("/api/portal-sql/handle/qh-own");
    expect(res.status).toBe(200);
    expect(mockGetMeta).toHaveBeenCalledWith("qh-own");
  });

  // #1038: and only while the caller can still read what its query reads.
  it("re-checks the caller's access to the handle's query before serving it", async () => {
    mockGetSnapshot.mockResolvedValueOnce(ok);
    await request(app).get("/api/portal-sql/handle/qh-own").expect(200);
    expect(mockAuthorizeCallerRead).toHaveBeenCalledWith(
      { _organizationId: "org-001", _userId: "user-001" },
      { organizationId: "org-001", userId: "user-001" }
    );
  });

  it("answers the re-check's refusal without reading the rows (#1038)", async () => {
    mockAuthorizeCallerRead.mockRejectedValueOnce(
      new ApiError(404, ApiCode.READ_HANDLE_EXPIRED, "gone")
    );
    const res = await request(app).get("/api/portal-sql/handle/qh-own");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  it("refuses another org's handle as expired, without reading its rows", async () => {
    mockGetMeta.mockResolvedValueOnce({
      _organizationId: "org-other",
      _userId: "user-001",
    });
    const res = await request(app).get("/api/portal-sql/handle/qh-other");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  // #796 adversarial F5: a foreign handle's 404 said "not found or expired"
  // while a missing one said "has expired or does not exist", which told the
  // two apart. Every handle 404 now reads the same.
  it("words a foreign handle's 404 exactly like a missing one", async () => {
    const { HANDLE_EXPIRED_MESSAGE } =
      await import("../../constants/query-handle.constants.js");
    for (const meta of [
      { _organizationId: "org-other", _userId: "user-001" },
      { _organizationId: "org-001", _userId: "user-other" },
    ]) {
      mockGetMeta.mockResolvedValueOnce(meta);
      const res = await request(app).get("/api/portal-sql/handle/qh-x");
      expect(res.body.message).toBe(HANDLE_EXPIRED_MESSAGE);
    }
  });

  it("refuses another user's handle in the same org", async () => {
    mockGetMeta.mockResolvedValueOnce({
      _organizationId: "org-001",
      _userId: "user-other",
    });
    const res = await request(app).get("/api/portal-sql/handle/qh-theirs");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  it("serves a same-org handle that records no user", async () => {
    mockGetMeta.mockResolvedValueOnce({ _organizationId: "org-001" });
    mockGetSnapshot.mockResolvedValueOnce(ok);
    const res = await request(app).get("/api/portal-sql/handle/qh-rows");
    expect(res.status).toBe(200);
  });

  // #640: a pin's handle holds its definer's data, so its readers are the
  // pin's readers — not the handle's `_userId`.
  it("authorizes a pin-owned handle through the pin, not the handle's user", async () => {
    mockGetMeta.mockResolvedValue({
      _organizationId: "org-001",
      _userId: "the-definer",
      _portalResultId: "pin-1",
    });
    mockAuthorizePinHandle.mockResolvedValue(undefined);
    mockGetSnapshot.mockResolvedValueOnce({ rows: [], total: 0 });

    const res = await request(app).get("/api/portal-sql/handle/qh-pin");

    expect(res.status).toBe(200);
    expect(mockAuthorizePinHandle).toHaveBeenCalledWith(
      { portalResultId: "pin-1", executionKey: "user:the-definer" },
      expect.objectContaining({ organizationId: "org-001", userId: "user-001" })
    );
  });

  // #1248: the check compares the execution the handle was produced under.
  it("passes a pin handle's stored execution key to the pin check", async () => {
    mockGetMeta.mockResolvedValue({
      _organizationId: "org-001",
      _userId: "user-001",
      _portalResultId: "pin-1",
      _executionKey: "group:grp-1",
    });
    mockAuthorizePinHandle.mockResolvedValue(undefined);
    mockGetSnapshot.mockResolvedValueOnce({ rows: [], total: 0 });

    const res = await request(app).get("/api/portal-sql/handle/qh-pin");

    expect(res.status).toBe(200);
    expect(mockAuthorizePinHandle).toHaveBeenCalledWith(
      { portalResultId: "pin-1", executionKey: "group:grp-1" },
      expect.anything()
    );
  });

  it("serves no rows when the pin refuses the read", async () => {
    mockGetMeta.mockResolvedValue({
      _organizationId: "org-001",
      _userId: "the-definer",
      _portalResultId: "pin-1",
    });
    mockAuthorizePinHandle.mockRejectedValue(
      Object.assign(new Error("gone"), {
        status: 422,
        code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
      })
    );

    const res = await request(app).get("/api/portal-sql/handle/qh-pin");

    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  it("refuses another org's pin-owned handle before asking the pin", async () => {
    mockGetMeta.mockResolvedValue({
      _organizationId: "org-other",
      _userId: "the-definer",
      _portalResultId: "pin-1",
    });

    const res = await request(app).get("/api/portal-sql/handle/qh-pin");

    expect(res.status).toBe(404);
    expect(mockAuthorizePinHandle).not.toHaveBeenCalled();
  });

  it("no longer exports an SSE stream router", async () => {
    const mod = await import("../../routes/portal-sql-handle.router.js");
    expect("portalSqlHandleSseRouter" in mod).toBe(false);
  });
});

describe("GET /api/portal-sql/handle/:handleId — search and sort (#1305)", () => {
  const PAGE = {
    rows: [],
    total: 0,
    offset: 0,
    limit: 100,
    range: null,
    truncated: false,
    continuable: false,
    nextCursor: null,
  };

  it("serves the derived handle's page for a search and sort", async () => {
    mockGetSnapshot.mockResolvedValueOnce(PAGE);
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?offset=0&limit=100&search=acme&sortBy=name&sortDir=desc"
    );
    expect(res.status).toBe(200);
    expect(mockResolveView).toHaveBeenCalledWith(
      "qh-abc",
      expect.objectContaining({ _userId: "user-001" }),
      { search: "acme", sort: { column: "name", direction: "desc" } },
      expect.any(Object)
    );
    expect(mockGetSnapshot).toHaveBeenCalledWith(
      "qh-derived",
      expect.objectContaining({ derived: true }),
      expect.objectContaining({ offset: 0, limit: 100 })
    );
  });

  it("authorizes the parent before building anything", async () => {
    mockGetSnapshot.mockResolvedValueOnce(PAGE);
    const order: string[] = [];
    mockAuthorizeCallerRead.mockImplementationOnce(async () => {
      order.push("authorize");
    });
    mockResolveView.mockImplementationOnce(async (id, meta) => {
      order.push("resolve");
      return { handleId: id, meta };
    });
    await request(app).get("/api/portal-sql/handle/qh-abc?search=acme");
    expect(order).toEqual(["authorize", "resolve"]);
  });

  it("reads a pin's view as the pin, after the pin check", async () => {
    mockGetSnapshot.mockResolvedValueOnce(PAGE);
    mockAuthorizePinHandle.mockResolvedValueOnce(undefined);
    mockGetMeta.mockResolvedValueOnce({
      _organizationId: "org-001",
      _userId: "definer-9",
      _portalResultId: "pin-1",
    });
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-pin?sortBy=name"
    );
    expect(res.status).toBe(200);
    expect(mockAuthorizePinHandle).toHaveBeenCalledWith(
      { portalResultId: "pin-1", executionKey: "user:definer-9" },
      expect.anything()
    );
    expect(mockResolveView).toHaveBeenCalledWith(
      "qh-pin",
      expect.objectContaining({ _portalResultId: "pin-1" }),
      { sort: { column: "name", direction: "asc" } },
      expect.any(Object)
    );
  });

  it("refuses another user's handle with a search, without building", async () => {
    mockGetMeta.mockResolvedValueOnce({
      _organizationId: "org-001",
      _userId: "someone-else",
    });
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?search=acme"
    );
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
    expect(mockResolveView).not.toHaveBeenCalled();
  });

  it.each([
    ["sortDir without sortBy", "sortDir=asc"],
    ["a search over 200 characters", `search=${"a".repeat(201)}`],
  ])("refuses %s with 400, without building", async (_label, query) => {
    const res = await request(app).get(
      `/api/portal-sql/handle/qh-abc?${query}`
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.PORTAL_SQL_INVALID_QUERY);
    expect(mockResolveView).not.toHaveBeenCalled();
  });

  it("passes an unknown sort column's refusal through", async () => {
    mockResolveView.mockRejectedValueOnce(
      new ApiError(
        400,
        ApiCode.PORTAL_SQL_INVALID_QUERY,
        "Can't sort by nope: it isn't a column of this result."
      )
    );
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?sortBy=nope"
    );
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Can't sort by nope");
    expect(mockGetSnapshot).not.toHaveBeenCalled();
    // Refused before any build: the bucket isn't charged.
    expect(mockIncrementRateWindow).not.toHaveBeenCalled();
  });

  it("charges the bucket once for a build", async () => {
    mockGetSnapshot.mockResolvedValueOnce(PAGE);
    await request(app).get("/api/portal-sql/handle/qh-abc?search=acme");
    expect(mockIncrementRateWindow).toHaveBeenCalledTimes(1);
    expect(mockIncrementRateWindow.mock.calls[0]?.[0]).toContain(
      "handle-pages"
    );
  });

  it("refuses a build over the limit with 429, without serving a page", async () => {
    mockIncrementRateWindow.mockResolvedValueOnce(10_000);
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?search=acme"
    );
    expect(res.status).toBe(429);
    expect(res.body.code).toBe(ApiCode.PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED);
    expect(mockGetSnapshot).not.toHaveBeenCalled();
  });

  it("never returns the derived handle's id", async () => {
    mockGetSnapshot.mockResolvedValueOnce(PAGE);
    const res = await request(app).get(
      "/api/portal-sql/handle/qh-abc?search=acme"
    );
    expect(JSON.stringify(res.body)).not.toContain("qh-derived");
  });
});
