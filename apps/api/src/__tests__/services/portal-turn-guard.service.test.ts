/**
 * PortalTurnGuardService (#504) — the cross-instance turn lock + bounded wait
 * that stops an EventSource reconnect from firing a duplicate Anthropic call.
 *
 * The Redis client factory is mocked; `withRedisTimeout` runs for real so the
 * fail-open path is exercised through the actual wrapper.
 */

import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ── Mocks (before dynamic import) ────────────────────────────────────

const mockSet = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockDel = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockExists = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockEval = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGet = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockPublish = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../utils/redis.util.js", () => ({
  getRedisClient: () => ({
    set: mockSet,
    del: mockDel,
    exists: mockExists,
    eval: mockEval,
    get: mockGet,
    publish: mockPublish,
  }),
}));

const mockFindByPortal = jest.fn<(portalId: string) => Promise<unknown[]>>();
const mockFindNewest = jest.fn<(portalId: string) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      portalMessages: {
        findByPortal: mockFindByPortal,
        findNewest: mockFindNewest,
      },
    },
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

const {
  PortalTurnGuardService,
  TURN_LOCK_TTL_MS,
  SEND_CLAIM_TTL_MS,
  FAIL_OPEN_TOKEN,
  TURN_CANCEL_CHANNEL_PREFIX,
} = await import("../../services/portal-turn-guard.service.js");
const { REDIS_OP_TIMEOUT_MS } =
  await import("../../utils/redis-timeout.util.js");

// ── Fixtures ─────────────────────────────────────────────────────────

const userRow = { id: "msg-user-1", role: "user", blocks: [] };
const assistantRow = { id: "msg-asst-1", role: "assistant", blocks: [] };

beforeEach(() => {
  mockSet.mockReset();
  mockDel.mockReset();
  mockFindByPortal.mockReset();
  mockExists.mockReset();
  mockFindNewest.mockReset();
  mockEval.mockReset();
  mockGet.mockReset();
  mockPublish.mockReset();
});

// ── turnLockKey ──────────────────────────────────────────────────────

describe("turnLockKey", () => {
  it("namespaces the key by portal and pending user-message id", () => {
    expect(PortalTurnGuardService.turnLockKey("portal-1", "msg-user-1")).toBe(
      "portal-turn:portal-1:msg-user-1"
    );
  });
});

// ── acquireTurnLock ──────────────────────────────────────────────────

describe("acquireTurnLock", () => {
  it("claims the turn (SET NX PX) with a fresh owner token and returns it", async () => {
    mockSet.mockResolvedValue("OK");

    const token = await PortalTurnGuardService.acquireTurnLock("k");

    expect(typeof token).toBe("string");
    expect(token).not.toBe(FAIL_OPEN_TOKEN);
    expect(mockSet).toHaveBeenCalledWith(
      "k",
      token,
      "PX",
      TURN_LOCK_TTL_MS,
      "NX"
    );
    mockSet.mockResolvedValue("OK");
    expect(await PortalTurnGuardService.acquireTurnLock("k2")).not.toBe(token);
  });

  it("returns null when the key already exists (Redis replies null)", async () => {
    mockSet.mockResolvedValue(null);

    expect(await PortalTurnGuardService.acquireTurnLock("k")).toBeNull();
  });

  it("fails OPEN (the fail-open token) when Redis errors — never blocks a turn", async () => {
    mockSet.mockRejectedValue(new Error("redis down"));

    expect(await PortalTurnGuardService.acquireTurnLock("k")).toBe(
      FAIL_OPEN_TOKEN
    );
  });
});

// ── renewTurnLock (#1244) ────────────────────────────────────────────

describe("renewTurnLock", () => {
  it("extends the lock while it is still this token's (compare-and-PEXPIRE)", async () => {
    mockEval.mockResolvedValue(1);

    expect(await PortalTurnGuardService.renewTurnLock("k", "tok")).toBe(
      "renewed"
    );
    const [script, numKeys, key, token, ttl] = mockEval.mock.calls[0];
    expect(script).toMatch(/pexpire/i);
    expect([numKeys, key, token, Number(ttl)]).toEqual([
      1,
      "k",
      "tok",
      TURN_LOCK_TTL_MS,
    ]);
  });

  it("takes the lock back when its key is gone (a Redis restart dropped it)", async () => {
    mockEval.mockResolvedValue(2);

    expect(await PortalTurnGuardService.renewTurnLock("k", "tok")).toBe(
      "renewed"
    );
    const [script] = mockEval.mock.calls[0];
    expect(script).toMatch(/"set", KEYS\[1\], ARGV\[1\], "PX"/);
  });

  it("reports lost when another connection holds the lock", async () => {
    mockEval.mockResolvedValue(0);

    expect(await PortalTurnGuardService.renewTurnLock("k", "tok")).toBe("lost");
  });

  it("reports unknown, never throwing, on a Redis error, and skips Redis for the fail-open token", async () => {
    mockEval.mockRejectedValue(new Error("redis down"));
    expect(await PortalTurnGuardService.renewTurnLock("k", "tok")).toBe(
      "unknown"
    );

    mockEval.mockReset();
    expect(
      await PortalTurnGuardService.renewTurnLock("k", FAIL_OPEN_TOKEN)
    ).toBe("unknown");
    expect(mockEval).not.toHaveBeenCalled();
  });
});

// ── isTurnClaimed (#1244 code review) ────────────────────────────────

describe("isTurnClaimed", () => {
  it("checks the send claim and the newest user row's turn lock", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockResolvedValue(1);

    expect(await PortalTurnGuardService.isTurnClaimed("portal-1")).toBe(true);
    expect(mockExists).toHaveBeenCalledWith(
      "portal-send:portal-1",
      "portal-turn:portal-1:msg-user-1"
    );
  });

  it("counts a send claim alone: a message posted whose stream hasn't taken the turn", async () => {
    mockFindNewest.mockResolvedValue(assistantRow);
    mockExists.mockResolvedValue(1);

    expect(await PortalTurnGuardService.isTurnClaimed("portal-1")).toBe(true);
    expect(mockExists).toHaveBeenCalledWith("portal-send:portal-1");
  });

  it("is false when nothing holds the turn", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockResolvedValue(0);

    expect(await PortalTurnGuardService.isTurnClaimed("portal-1")).toBe(false);
  });

  it("fails closed (true) when Redis errors", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockRejectedValue(new Error("ECONNREFUSED"));

    expect(await PortalTurnGuardService.isTurnClaimed("portal-1")).toBe(true);
  });
});

// ── clearCancel (#1244 code review) ──────────────────────────────────

describe("clearCancel", () => {
  it("deletes the turn's cancel flag", async () => {
    mockDel.mockResolvedValue(1);

    await PortalTurnGuardService.clearCancel("portal-1", "msg-user-1");

    expect(mockDel).toHaveBeenCalledWith(
      "portal-turn-cancel:portal-1:msg-user-1"
    );
  });

  it("never throws on a Redis error (the TTL reaps it)", async () => {
    mockDel.mockRejectedValue(new Error("redis down"));

    await expect(
      PortalTurnGuardService.clearCancel("portal-1", "msg-user-1")
    ).resolves.toBeUndefined();
  });
});

// ── releaseTurnLock ──────────────────────────────────────────────────

describe("releaseTurnLock", () => {
  it("deletes the key only if this token still owns it (compare-and-DEL)", async () => {
    mockEval.mockResolvedValue(1);

    await PortalTurnGuardService.releaseTurnLock("k", "tok");

    const [script, numKeys, key, token] = mockEval.mock.calls[0];
    expect(script).toMatch(/del/i);
    expect(script).toMatch(/get/i);
    expect([numKeys, key, token]).toEqual([1, "k", "tok"]);
    expect(mockDel).not.toHaveBeenCalled();
  });

  it("swallows a Redis error (TTL is the backstop), and skips Redis for the fail-open token", async () => {
    mockEval.mockRejectedValue(new Error("redis down"));
    await expect(
      PortalTurnGuardService.releaseTurnLock("k", "tok")
    ).resolves.toBeUndefined();

    mockEval.mockReset();
    await PortalTurnGuardService.releaseTurnLock("k", FAIL_OPEN_TOKEN);
    expect(mockEval).not.toHaveBeenCalled();
  });
});

// ── requestCancel / cancelRequestedBy (#1244) ────────────────────────

describe("requestCancel", () => {
  it("sets the cancel flag and publishes on the portal's channel in one script, with a deadline", async () => {
    mockEval.mockResolvedValue(1);
    const before = Date.now();

    await PortalTurnGuardService.requestCancel("portal-1", "msg-user-1", "u-9");

    expect(mockEval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key, userId, ttl, deadline, channel, message] =
      mockEval.mock.calls[0];
    expect(script).toEqual(expect.stringContaining('redis.call("time")'));
    expect(numKeys).toBe(1);
    expect(key).toBe("portal-turn-cancel:portal-1:msg-user-1");
    expect(userId).toBe("u-9");
    expect(ttl).toBe(TURN_LOCK_TTL_MS);
    // The deadline is the moment the call gives up.
    expect(deadline).toBeGreaterThanOrEqual(before + REDIS_OP_TIMEOUT_MS);
    expect(deadline).toBeLessThanOrEqual(Date.now() + REDIS_OP_TIMEOUT_MS);
    expect(channel).toBe(`${TURN_CANCEL_CHANNEL_PREFIX}portal-1`);
    expect(message).toBe(
      JSON.stringify({ messageId: "msg-user-1", cancelledBy: "u-9" })
    );
    expect(mockSet).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it("throws when Redis fails, so an unrecorded cancel never looks done", async () => {
    mockEval.mockRejectedValue(new Error("redis down"));

    await expect(
      PortalTurnGuardService.requestCancel("portal-1", "msg-user-1", "u-9")
    ).rejects.toThrow();
  });

  it("throws when the script ran past its deadline and wrote nothing", async () => {
    mockEval.mockResolvedValue(0);

    await expect(
      PortalTurnGuardService.requestCancel("portal-1", "msg-user-1", "u-9")
    ).rejects.toThrow(/deadline/);
  });
});

describe("cancelRequestedBy", () => {
  it("returns who cancelled the turn, or null when nobody did", async () => {
    mockGet.mockResolvedValueOnce("u-9").mockResolvedValueOnce(null);

    expect(
      await PortalTurnGuardService.cancelRequestedBy("portal-1", "msg-user-1")
    ).toBe("u-9");
    expect(mockGet).toHaveBeenCalledWith(
      "portal-turn-cancel:portal-1:msg-user-1"
    );
    expect(
      await PortalTurnGuardService.cancelRequestedBy("portal-1", "msg-user-1")
    ).toBeNull();
  });

  it("reads null on a Redis error (the turn runs on, as today)", async () => {
    mockGet.mockRejectedValue(new Error("redis down"));

    expect(
      await PortalTurnGuardService.cancelRequestedBy("portal-1", "msg-user-1")
    ).toBeNull();
  });
});

// ── waitForAnswer ────────────────────────────────────────────────────

describe("waitForAnswer", () => {
  it("returns the assistant message once the newest row is an answer", async () => {
    mockFindByPortal.mockResolvedValue([userRow, assistantRow]);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 3,
    });

    expect(answer).toEqual(assistantRow);
    expect(mockFindByPortal).toHaveBeenCalledTimes(1);
  });

  it("polls until the answer lands, then returns it", async () => {
    mockExists.mockResolvedValue(1);
    mockFindByPortal
      .mockResolvedValueOnce([userRow]) // still pending
      .mockResolvedValueOnce([userRow]) // still pending
      .mockResolvedValueOnce([userRow, assistantRow]); // answered

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 5,
    });

    expect(answer).toEqual(assistantRow);
    expect(mockFindByPortal).toHaveBeenCalledTimes(3);
  });

  it("returns null after the poll ceiling when no answer ever lands", async () => {
    mockExists.mockResolvedValue(1);
    mockFindByPortal.mockResolvedValue([userRow]);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 4,
    });

    expect(answer).toBeNull();
    expect(mockFindByPortal).toHaveBeenCalledTimes(4);
  });
});

describe("waitForAnswer while the turn's lock is held (#1244)", () => {
  it("keeps waiting while the pending turn's lock is held, however long", async () => {
    mockExists.mockResolvedValue(1);
    mockFindByPortal
      .mockResolvedValueOnce([userRow])
      .mockResolvedValueOnce([userRow])
      .mockResolvedValueOnce([userRow, assistantRow]);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 10,
    });

    expect(answer).toEqual(assistantRow);
    // The send claim counts too: a reader can arrive before the author's
    // stream has claimed the turn.
    expect(mockExists).toHaveBeenCalledWith(
      "portal-turn:portal-1:msg-user-1",
      "portal-send:portal-1"
    );
  });

  it("stops early when the lock is gone and no answer landed (the holder died)", async () => {
    mockExists.mockResolvedValue(0);
    mockFindByPortal.mockResolvedValue([userRow]);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 10,
    });

    expect(answer).toBeNull();
    expect(mockFindByPortal).toHaveBeenCalledTimes(1);
  });

  it("returns the answer saved between its read and the lock check", async () => {
    // The turn saved and released after this poll read the user row.
    mockExists.mockResolvedValue(0);
    mockFindByPortal.mockResolvedValue([userRow]);
    mockFindNewest.mockResolvedValue(assistantRow);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 10,
    });

    expect(answer).toEqual(assistantRow);
  });
});

// ── isTurnInProgress (#1139) ─────────────────────────────────────────

describe("isTurnInProgress", () => {
  it("is true while the newest user row's turn lock is held", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockResolvedValue(1);

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      true
    );
    expect(mockExists).toHaveBeenCalledWith("portal-turn:portal-1:msg-user-1");
  });

  it("is false when no lock is held for the newest user row", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockResolvedValue(0);

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      false
    );
  });

  it("is false when the newest row is an answer, without asking Redis", async () => {
    mockFindNewest.mockResolvedValue(assistantRow);

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      false
    );
    expect(mockExists).not.toHaveBeenCalled();
  });

  it("checks only the newest user row's key, not an older one", async () => {
    mockFindNewest.mockResolvedValue({ ...userRow, id: "msg-user-2" });
    mockExists.mockImplementation(async (key) =>
      key === "portal-turn:portal-1:msg-user-1" ? 1 : 0
    );

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      false
    );
  });

  it("is false for a portal with no messages", async () => {
    mockFindNewest.mockResolvedValue(null);

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      false
    );
    expect(mockExists).not.toHaveBeenCalled();
  });

  it("fails open (false) when Redis errors", async () => {
    mockFindNewest.mockResolvedValue(userRow);
    mockExists.mockRejectedValue(new Error("ECONNREFUSED"));

    expect(await PortalTurnGuardService.isTurnInProgress("portal-1")).toBe(
      false
    );
  });
});

// ── send claim (#1139) ───────────────────────────────────────────────

describe("claimSend / releaseSendClaim", () => {
  it("claims the portal for one send at a time (SET NX PX)", async () => {
    mockSet.mockResolvedValue("OK");

    expect(await PortalTurnGuardService.claimSend("portal-1")).toBe(true);
    expect(mockSet).toHaveBeenCalledWith(
      "portal-send:portal-1",
      "1",
      "PX",
      SEND_CLAIM_TTL_MS,
      "NX"
    );
    expect(SEND_CLAIM_TTL_MS).toBe(30_000);
  });

  it("refuses a second send while the claim is held", async () => {
    mockSet.mockResolvedValue(null);

    expect(await PortalTurnGuardService.claimSend("portal-1")).toBe(false);
  });

  it("fails open (claims) when Redis errors", async () => {
    mockSet.mockRejectedValue(new Error("ECONNREFUSED"));

    expect(await PortalTurnGuardService.claimSend("portal-1")).toBe(true);
  });

  it("releases the claim, never throwing", async () => {
    mockDel.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(
      PortalTurnGuardService.releaseSendClaim("portal-1")
    ).resolves.toBeUndefined();
    expect(mockDel).toHaveBeenCalledWith("portal-send:portal-1");
  });
});
