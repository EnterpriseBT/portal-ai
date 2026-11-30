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
jest.unstable_mockModule("../../utils/redis.util.js", () => ({
  getRedisClient: () => ({ set: mockSet, del: mockDel, exists: mockExists }),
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

const { PortalTurnGuardService, TURN_LOCK_TTL_MS, SEND_CLAIM_TTL_MS } =
  await import("../../services/portal-turn-guard.service.js");

// ── Fixtures ─────────────────────────────────────────────────────────

const userRow = { id: "msg-user-1", role: "user", blocks: [] };
const assistantRow = { id: "msg-asst-1", role: "assistant", blocks: [] };

beforeEach(() => {
  mockSet.mockReset();
  mockDel.mockReset();
  mockFindByPortal.mockReset();
  mockExists.mockReset();
  mockFindNewest.mockReset();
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
  it("claims the turn (SET NX PX) and returns true when Redis replies OK", async () => {
    mockSet.mockResolvedValue("OK");

    const acquired = await PortalTurnGuardService.acquireTurnLock("k");

    expect(acquired).toBe(true);
    expect(mockSet).toHaveBeenCalledWith(
      "k",
      "1",
      "PX",
      TURN_LOCK_TTL_MS,
      "NX"
    );
  });

  it("returns false when the key already exists (Redis replies null)", async () => {
    mockSet.mockResolvedValue(null);

    expect(await PortalTurnGuardService.acquireTurnLock("k")).toBe(false);
  });

  it("fails OPEN (true) when Redis errors — never blocks a turn", async () => {
    mockSet.mockRejectedValue(new Error("redis down"));

    expect(await PortalTurnGuardService.acquireTurnLock("k")).toBe(true);
  });
});

// ── releaseTurnLock ──────────────────────────────────────────────────

describe("releaseTurnLock", () => {
  it("deletes the key", async () => {
    mockDel.mockResolvedValue(1);

    await PortalTurnGuardService.releaseTurnLock("k");

    expect(mockDel).toHaveBeenCalledWith("k");
  });

  it("swallows a Redis error (TTL is the backstop)", async () => {
    mockDel.mockRejectedValue(new Error("redis down"));

    await expect(
      PortalTurnGuardService.releaseTurnLock("k")
    ).resolves.toBeUndefined();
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
    mockFindByPortal.mockResolvedValue([userRow]);

    const answer = await PortalTurnGuardService.waitForAnswer("portal-1", {
      intervalMs: 1,
      maxAttempts: 4,
    });

    expect(answer).toBeNull();
    expect(mockFindByPortal).toHaveBeenCalledTimes(4);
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
