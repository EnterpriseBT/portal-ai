/**
 * GET /api/sse/portals/:portalId/stream — the #504 reconnect guard at the
 * route level.
 *
 * The bug: an EventSource that drops mid-turn auto-reconnects and re-invokes
 * this route, firing a duplicate Anthropic call for the same turn. These tests
 * pin the router's branching — already-answered / in-flight / fresh — so a
 * reconnect can never reach `streamResponse` (the sole path to the model) for
 * a turn that is already being answered or already answered.
 *
 * PortalService and PortalTurnGuardService are mocked so the branches are
 * driven deterministically; the guard's own Redis NX correctness is covered by
 * its unit test.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import express, { Request, Response, NextFunction } from "express";

// ── Mocks ────────────────────────────────────────────────────────────

const mockGetPortal = jest.fn<() => Promise<unknown>>();
const mockStreamResponse =
  jest.fn<(opts: Record<string, unknown>) => Promise<void>>();
const mockReplayTurn =
  jest.fn<(sse: unknown, msg: unknown, portalId: string) => void>();
const mockBuildStationContext = jest.fn<() => Promise<unknown>>();

jest.unstable_mockModule("../../services/portal.service.js", () => ({
  PortalService: {
    getPortal: mockGetPortal,
    streamResponse: mockStreamResponse,
    replayTurn: mockReplayTurn,
  },
  buildStationContext: mockBuildStationContext,
}));

const mockTurnLockKey = jest.fn<(p: string, m: string) => string>(
  (p, m) => `portal-turn:${p}:${m}`
);
const mockAcquire = jest.fn<() => Promise<string | null>>();
const mockRelease = jest.fn<(key: string, token: string) => Promise<void>>();
const mockWaitForAnswer = jest.fn<() => Promise<unknown>>();
const mockReleaseSend = jest.fn<(portalId: string) => Promise<void>>();
const mockRenew =
  jest.fn<
    (key: string, token: string) => Promise<"renewed" | "lost" | "unknown">
  >();
const mockClearCancel =
  jest.fn<(portalId: string, messageId: string) => Promise<void>>();
const HEARTBEAT_MS = 60_000;
const MAX_DURATION_MS = 15 * 60_000;

jest.unstable_mockModule("../../services/portal-turn-guard.service.js", () => ({
  PortalTurnGuardService: {
    turnLockKey: mockTurnLockKey,
    acquireTurnLock: mockAcquire,
    releaseTurnLock: mockRelease,
    waitForAnswer: mockWaitForAnswer,
    releaseSendClaim: mockReleaseSend,
    renewTurnLock: mockRenew,
    clearCancel: mockClearCancel,
  },
  TURN_LOCK_HEARTBEAT_MS: HEARTBEAT_MS,
  TURN_MAX_DURATION_MS: MAX_DURATION_MS,
  TURN_CANCEL_CHANNEL_PREFIX: "portal-turn-cancel:",
  TURN_SUPERSEDED_REASON: "superseded",
}));

// #1244: the turn's cancel subscriber, a duplicate of the shared client.
type MessageHandler = (channel: string, message: string) => void;
let onCancelMessage: MessageHandler | undefined;
const mockSubscriber = {
  on: jest.fn((event: string, fn: MessageHandler) => {
    if (event === "message") onCancelMessage = fn;
    return mockSubscriber;
  }),
  subscribe: jest.fn<(channel: string) => Promise<unknown>>(),
  unsubscribe: jest.fn<(channel: string) => Promise<unknown>>(),
  quit: jest.fn<() => Promise<unknown>>(),
  disconnect: jest.fn(),
};
jest.unstable_mockModule("../../utils/redis.util.js", () => ({
  getRedisClient: () => ({ duplicate: () => mockSubscriber }),
}));

const mockStationFindById = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      stations: { findById: mockStationFindById },
      portals: { findById: jest.fn() },
      // #699: the author's roles, to load their set when they aren't the caller.
      userRole: { findEffectiveRoleNames: async () => [] },
    },
  },
}));

// #699: the turn author's permission set (the author isn't the caller here).
const mockAuthorCan = jest.fn(() => true);
jest.unstable_mockModule("../../services/permission.service.js", () => ({
  PermissionService: {
    loadSet: async () => ({ can: mockAuthorCan, check: jest.fn() }),
  },
}));

jest.unstable_mockModule("../../middleware/sse-auth.middleware.js", () => ({
  sseAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

// #685: the caller is resolved like REST, and the portal must be accessible.
const CALLER = { userId: "caller-1", organizationId: "org-1", roles: [] };
jest.unstable_mockModule("../../middleware/metadata.middleware.js", () => ({
  getApplicationMetadata: (
    req: Request,
    _res: Response,
    next: NextFunction
  ) => {
    (req as unknown as { application: unknown }).application = {
      metadata: CALLER,
    };
    next();
  },
}));
const mockWriteCheck = jest.fn<(action: string, object: unknown) => void>();
const mockAccessLoad = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/portal-access.service.js", () => ({
  PortalAccessService: {
    load: mockAccessLoad,
    object: (p: { id: string; createdBy: string }) => ({
      type: "portal",
      id: p.id,
      createdBy: p.createdBy,
    }),
  },
}));

jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { portalEventsRouter } =
  await import("../../routes/portal-events.router.js");
const { ApiError } = await import("../../services/http.service.js");

// ── App setup ────────────────────────────────────────────────────────

const app = express();
app.use("/api/sse/portals", portalEventsRouter);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.status ?? 500).json({
    success: false,
    code: err.code ?? "UNKNOWN",
    message: err.message,
  });
});

// ── Fixtures ─────────────────────────────────────────────────────────

const PORTAL_ID = "portal-1";
const STREAM_URL = `/api/sse/portals/${PORTAL_ID}/stream?token=t`;

const PORTAL = {
  id: PORTAL_ID,
  stationId: "station-1",
  organizationId: "org-1",
  createdBy: "user-1",
};
// The pending user message's author (who posted it via POST /messages).
const USER_ROW = { id: "u1", role: "user", blocks: [], createdBy: "author-1" };
const ASSISTANT_ROW = {
  id: "a1",
  role: "assistant",
  blocks: [{ type: "text", content: "hi" }],
};

const pendingTurn = {
  portal: PORTAL,
  messages: [USER_ROW],
  coreMessages: [{ role: "user", content: "hi" }],
  settledMessageCount: 0,
};
const answeredTurn = {
  portal: PORTAL,
  messages: [USER_ROW, ASSISTANT_ROW],
  coreMessages: [],
  settledMessageCount: 0,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockStationFindById.mockResolvedValue({
    id: "station-1",
    name: "Station",
    organizationId: "org-1",
    createdBy: "user-1",
  });
  mockAuthorCan.mockReturnValue(true);
  mockBuildStationContext.mockResolvedValue({ stationId: "station-1" });
  mockStreamResponse.mockResolvedValue();
  mockRelease.mockResolvedValue();
  mockRenew.mockResolvedValue("renewed");
  mockClearCancel.mockResolvedValue();
  onCancelMessage = undefined;
  mockSubscriber.subscribe.mockResolvedValue(1);
  mockSubscriber.unsubscribe.mockResolvedValue(1);
  mockSubscriber.quit.mockResolvedValue("OK");
  mockAccessLoad.mockResolvedValue({
    portal: PORTAL,
    set: { check: mockWriteCheck, can: () => true },
  });
});

// ── Already answered — replay, no model ──────────────────────────────

describe("reconnect after the turn is answered", () => {
  it("replays the persisted assistant message and never calls the model or the lock", async () => {
    mockGetPortal.mockResolvedValue(answeredTurn);

    const res = await request(app).get(STREAM_URL);

    expect(res.status).toBe(200);
    expect(mockReplayTurn).toHaveBeenCalledTimes(1);
    // The replayed message is the persisted assistant row.
    expect(mockReplayTurn.mock.calls[0][1]).toEqual(ASSISTANT_ROW);
    expect(mockStreamResponse).not.toHaveBeenCalled();
    expect(mockAcquire).not.toHaveBeenCalled();
  });
});

// ── Fresh turn — generate once, release the lock ─────────────────────

describe("fresh pending turn", () => {
  it("acquires the lock, streams the response, and releases the lock", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockAcquire).toHaveBeenCalledTimes(1);
    expect(mockStreamResponse).toHaveBeenCalledTimes(1);
    expect(mockReplayTurn).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
    // #1244: released with the owner token it was acquired with.
    expect(mockRelease).toHaveBeenCalledWith(expect.any(String), "tok");
  });

  // #1226: the settled history count reaches the agent stream.
  it("passes the portal's settled message count to the stream", async () => {
    mockGetPortal.mockResolvedValue({ ...pendingTurn, settledMessageCount: 3 });
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockStreamResponse.mock.calls[0]).toEqual([
      expect.objectContaining({ settledMessageCount: 3 }),
    ]);
  });

  // #1139: the turn lock now covers the portal, so the send's short claim
  // (taken when the message was posted) is handed over.
  it("releases the send's claim once it holds the turn", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockReleaseSend).toHaveBeenCalledTimes(1);
    expect(mockReleaseSend.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockAcquire.mock.invocationCallOrder[0]
    );
  });

  // #687: once the stream is open, an error goes out as a stream_error
  // event. A 500's message is the caught error's text, so it stays in the
  // log; an ApiError with any other status carries copy for the user.
  it("sends a generic stream_error for a 500, never its message", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");
    mockStreamResponse.mockRejectedValue(
      new ApiError(
        500,
        "PORTAL_STREAM_FAILED" as never,
        'Failed query: insert into "portal_messages" params: secret'
      )
    );

    const res = await request(app).get(STREAM_URL);

    expect(res.text).toContain("stream_error");
    expect(res.text).toContain("Failed to stream portal response");
    expect(res.text).not.toMatch(/failed query|secret/i);
  });

  it("sends a non-500 ApiError's own message as the stream_error", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");
    mockStreamResponse.mockRejectedValue(
      new ApiError(429, "TOOL_USAGE_RATE_LIMITED" as never, "Slow down a bit")
    );

    const res = await request(app).get(STREAM_URL);

    expect(res.text).toContain("Slow down a bit");
  });
});

// ── #685: identity + access ──────────────────────────────────────────

describe("authorization (#685)", () => {
  // #699: POST /messages refuses a sender who can't read the station, but a
  // turn posted before a revoke is still pending. Its author must still read
  // the station when the stream runs it, else it re-ran on every GET.
  it("refuses a pending turn whose author can no longer read the station (404), without calling the model", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");
    mockAuthorCan.mockReturnValue(false);

    const res = await request(app).get(STREAM_URL);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("STATION_NOT_FOUND");
    expect(mockStreamResponse).not.toHaveBeenCalled();
    expect(mockAuthorCan).toHaveBeenCalledWith("resource.read", {
      type: "station",
      id: "station-1",
      createdBy: "user-1",
    });
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("a fresh turn runs as the pending message's author, not the stream caller or the portal's creator", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockAccessLoad).toHaveBeenCalledWith(CALLER, PORTAL_ID);
    expect(mockWriteCheck).toHaveBeenCalledWith("resource.write", {
      type: "portal",
      id: PORTAL_ID,
      createdBy: "user-1",
    });
    // The caller (an owner/admin can open any portal's stream) only claims
    // the turn; its data access is the author's, so a reply never carries
    // rows the author can't see into the author's portal.
    expect(mockBuildStationContext.mock.calls[0]).toEqual([
      expect.objectContaining({ userId: "author-1" }),
    ]);
    expect(mockStreamResponse.mock.calls[0]).toEqual([
      expect.objectContaining({ userId: "author-1" }),
    ]);
  });

  // #1407: the turn states the author's times in the zone they sent from,
  // whoever's connection runs it.
  it("runs the turn in the zone stored on the pending message", async () => {
    mockGetPortal.mockResolvedValue({
      ...pendingTurn,
      messages: [{ ...USER_ROW, timeZone: "Asia/Tokyo" }],
    });
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockBuildStationContext.mock.calls[0]).toEqual([
      expect.objectContaining({ viewerTimeZone: "Asia/Tokyo" }),
    ]);
  });

  it("runs a turn whose message carried no zone in the organization's", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");

    await request(app).get(STREAM_URL);

    expect(mockBuildStationContext.mock.calls[0]).toEqual([
      expect.objectContaining({ viewerTimeZone: undefined }),
    ]);
  });

  it("an inaccessible portal is refused before anything is read or streamed", async () => {
    mockAccessLoad.mockRejectedValue(
      new ApiError(404, "PORTAL_NOT_FOUND" as never, "Portal not found")
    );

    const res = await request(app).get(STREAM_URL);

    expect(res.status).toBe(404);
    expect(mockGetPortal).not.toHaveBeenCalled();
    expect(mockStreamResponse).not.toHaveBeenCalled();
  });

  it("a caller who can read but not write the portal can't run a turn (403)", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");
    mockWriteCheck.mockImplementationOnce(() => {
      throw new ApiError(403, "PERMISSION_DENIED" as never, "Forbidden");
    });

    const res = await request(app).get(STREAM_URL);

    expect(res.status).toBe(403);
    expect(mockStreamResponse).not.toHaveBeenCalled();
    // The turn lock is still released.
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});

describe("a caller who may only read someone else's portal (#1127)", () => {
  it("never takes the turn lock: it waits and replays the author's answer", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAccessLoad.mockResolvedValue({
      portal: PORTAL,
      set: { check: mockWriteCheck, can: () => false },
    });
    mockWaitForAnswer.mockResolvedValue(ASSISTANT_ROW);

    await request(app).get(STREAM_URL);

    expect(mockAcquire).not.toHaveBeenCalled();
    expect(mockRelease).not.toHaveBeenCalled();
    expect(mockStreamResponse).not.toHaveBeenCalled();
    expect(mockReplayTurn).toHaveBeenCalledTimes(1);
    expect(mockReplayTurn.mock.calls[0][1]).toEqual(ASSISTANT_ROW);
  });
});

// ── The idempotency guarantee ────────────────────────────────────────

describe("concurrent reconnect for the same in-flight turn", () => {
  it("fires exactly one model call across two GETs — the second replays", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    // First GET wins the lock; the reconnect finds it held.
    mockAcquire.mockResolvedValueOnce("tok").mockResolvedValueOnce(null);
    mockWaitForAnswer.mockResolvedValue(ASSISTANT_ROW);

    await request(app).get(STREAM_URL);
    await request(app).get(STREAM_URL);

    // The bug was two model calls; the guard makes it exactly one.
    expect(mockStreamResponse).toHaveBeenCalledTimes(1);
    // The reconnect replayed the in-flight turn's persisted answer instead.
    expect(mockWaitForAnswer).toHaveBeenCalledTimes(1);
    expect(mockReplayTurn).toHaveBeenCalledTimes(1);
    expect(mockReplayTurn.mock.calls[0][1]).toEqual(ASSISTANT_ROW);
  });

  it("surfaces a 'still answering' notice when the in-flight turn does not land in time", async () => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue(null);
    mockWaitForAnswer.mockResolvedValue(null); // timed out waiting

    const res = await request(app).get(STREAM_URL);

    expect(mockStreamResponse).not.toHaveBeenCalled();
    expect(mockReplayTurn).not.toHaveBeenCalled();
    // sendError writes a stream_error event over the SSE body.
    expect(res.text).toContain("stream_error");
    expect(res.text).toContain("still being answered");
  });
});

// ── #1244: cancelling the running turn ───────────────────────────────

describe("a portal with no messages (#1244 code review)", () => {
  it("ends the stream without claiming or running a turn", async () => {
    mockGetPortal.mockResolvedValue({
      portal: PORTAL,
      messages: [],
      coreMessages: [],
      settledMessageCount: 0,
    });

    const res = await request(app).get(STREAM_URL);

    expect(res.text).toContain("stream_error");
    expect(res.text).toContain("no message to answer");
    expect(mockAcquire).not.toHaveBeenCalled();
    expect(mockStreamResponse).not.toHaveBeenCalled();
  });
});

describe("a running turn's cancel controls (#1244)", () => {
  type TurnOpts = {
    abortSignal: AbortSignal;
    cancelledBy: () => string | undefined;
  };
  const turnOpts = () => mockStreamResponse.mock.calls[0][0] as TurnOpts;

  beforeEach(() => {
    mockGetPortal.mockResolvedValue(pendingTurn);
    mockAcquire.mockResolvedValue("tok");
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("subscribes to the portal's cancel channel before the turn runs", async () => {
    await request(app).get(STREAM_URL);

    expect(mockSubscriber.subscribe).toHaveBeenCalledWith(
      "portal-turn-cancel:portal-1"
    );
    expect(mockSubscriber.subscribe.mock.invocationCallOrder[0]).toBeLessThan(
      mockStreamResponse.mock.invocationCallOrder[0]
    );
  });

  it("aborts the turn on a cancel for its message, recording who cancelled", async () => {
    let seen: { aborted: boolean; reason: unknown; by: unknown } | undefined;
    mockStreamResponse.mockImplementation(async (opts) => {
      const { abortSignal, cancelledBy } = opts as unknown as TurnOpts;
      onCancelMessage!(
        "portal-turn-cancel:portal-1",
        JSON.stringify({ messageId: "u1", cancelledBy: "u-9" })
      );
      seen = {
        aborted: abortSignal.aborted,
        reason: abortSignal.reason,
        by: cancelledBy(),
      };
    });

    await request(app).get(STREAM_URL);

    expect(seen).toEqual({ aborted: true, reason: "cancelled", by: "u-9" });
  });

  it("ignores a cancel for another message, and a malformed one", async () => {
    let aborted: boolean | undefined;
    mockStreamResponse.mockImplementation(async (opts) => {
      const { abortSignal } = opts as unknown as TurnOpts;
      onCancelMessage!(
        "portal-turn-cancel:portal-1",
        JSON.stringify({ messageId: "u-other", cancelledBy: "u-9" })
      );
      onCancelMessage!("portal-turn-cancel:portal-1", "not json");
      aborted = abortSignal.aborted;
    });

    await request(app).get(STREAM_URL);

    expect(aborted).toBe(false);
  });

  it("doesn't abort when the client disconnects", async () => {
    let release: () => void = () => {};
    const ended = new Promise<void>((r) => (release = r));
    mockStreamResponse.mockImplementation(async () => {
      await ended;
    });

    const req = request(app).get(STREAM_URL);
    const pending = req.then(
      () => undefined,
      () => undefined
    );
    await new Promise((r) => setTimeout(r, 50));
    req.abort();
    await new Promise((r) => setTimeout(r, 50));

    expect(turnOpts().abortSignal.aborted).toBe(false);
    release();
    await pending;
  });

  it("renews the lock with its token on every heartbeat", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    mockStreamResponse.mockImplementation(async () => {
      jest.advanceTimersByTime(HEARTBEAT_MS * 2);
    });

    await request(app).get(STREAM_URL);

    expect(mockRenew).toHaveBeenCalledTimes(2);
    expect(mockRenew).toHaveBeenCalledWith("portal-turn:portal-1:u1", "tok");
  });

  it("aborts a turn that runs past its time limit as a timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    let reason: unknown;
    mockStreamResponse.mockImplementation(async (opts) => {
      jest.advanceTimersByTime(MAX_DURATION_MS);
      reason = (opts as unknown as TurnOpts).abortSignal.reason;
    });

    await request(app).get(STREAM_URL);

    expect(reason).toMatchObject({ name: "TimeoutError" });
  });

  it("cleans up when the turn ends, then releases with its token", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    mockStreamResponse.mockRejectedValue(new Error("boom"));

    await request(app).get(STREAM_URL);

    expect(mockSubscriber.unsubscribe).toHaveBeenCalledWith(
      "portal-turn-cancel:portal-1"
    );
    expect(mockSubscriber.quit).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("portal-turn:portal-1:u1", "tok");
    expect(mockSubscriber.quit.mock.invocationCallOrder[0]).toBeLessThan(
      mockRelease.mock.invocationCallOrder[0]
    );
    // Both timers are gone: nothing renews or aborts afterwards.
    jest.advanceTimersByTime(MAX_DURATION_MS * 2);
    expect(mockRenew).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("still runs the turn when the cancel subscription fails", async () => {
    mockSubscriber.subscribe.mockRejectedValue(new Error("redis down"));

    await request(app).get(STREAM_URL);

    expect(mockStreamResponse).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("portal-turn:portal-1:u1", "tok");
  });

  // #1244 code review: the client queues commands while Redis is down, so
  // an unbounded subscribe never returned and the turn never started.
  it("still runs the turn when the subscription never answers", async () => {
    mockSubscriber.subscribe.mockReturnValue(new Promise(() => {}));

    await request(app).get(STREAM_URL);

    expect(mockStreamResponse).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("portal-turn:portal-1:u1", "tok");
  });

  it("releases the lock when unsubscribing never answers, dropping the subscriber", async () => {
    mockSubscriber.unsubscribe.mockReturnValue(new Promise(() => {}));

    await request(app).get(STREAM_URL);
    // The response ends before the cleanup; it gives up after its timeout.
    const deadline = Date.now() + 3_000;
    while (mockRelease.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("portal-turn:portal-1:u1", "tok");
  });

  it("stops the turn as superseded when another connection holds its lock", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    mockRenew.mockResolvedValue("lost");
    let reason: unknown;
    mockStreamResponse.mockImplementation(async (opts) => {
      await jest.advanceTimersByTimeAsync(HEARTBEAT_MS);
      reason = (opts as unknown as TurnOpts).abortSignal.reason;
    });

    await request(app).get(STREAM_URL);

    expect(reason).toBe("superseded");
  });

  it("runs on when Redis can't say who holds the lock", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    mockRenew.mockResolvedValue("unknown");
    let aborted: boolean | undefined;
    mockStreamResponse.mockImplementation(async (opts) => {
      await jest.advanceTimersByTimeAsync(HEARTBEAT_MS);
      aborted = (opts as unknown as TurnOpts).abortSignal.aborted;
    });

    await request(app).get(STREAM_URL);

    expect(aborted).toBe(false);
  });

  it("clears the turn's cancel flag after releasing its lock", async () => {
    await request(app).get(STREAM_URL);

    expect(mockClearCancel).toHaveBeenCalledWith("portal-1", "u1");
    expect(mockRelease.mock.invocationCallOrder[0]).toBeLessThan(
      mockClearCancel.mock.invocationCallOrder[0]
    );
  });
});
