/**
 * The sync ownership lock (#460 slice 1).
 *
 * A connector sync can be re-delivered by BullMQ while its first invocation is
 * still running, so two passes execute over one instance. Each ends by reaping
 * "everything older than my watermark", so the later pass deletes the earlier
 * pass's still-in-flight writes — measured at 34,000 records lost from a
 * 397,960-record layer, on a job reporting `completed`.
 *
 * No reap predicate fixes that: "rows this pass did not touch" is *correct*
 * from each pass's own point of view. What is wrong is the premise that one
 * pass is the only writer. So a pass has to prove ownership first.
 *
 * These cases pin the primitive's contract. The property that justifies
 * choosing a Postgres session lock over a Redis TTL lease — that the lock dies
 * with the holding session — cannot be mocked and is asserted against a real
 * server in `sync-lock.integration.test.ts`.
 *
 * The session-end paths carry most of the risk here (#1429): each lock runs on
 * a one-connection client of its own, and ending it is what releases the lock.
 * A client that isn't ended holds its lock until the process exits, so every
 * early-return and throw path has its own case. No unlock is sent: on a
 * terminated backend it crashed the API.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

type Row = Record<string, unknown>;

const mockUnsafe =
  jest.fn<(sql: string, params?: unknown[]) => Promise<Row[]>>();
const mockEnd = jest.fn<(opts?: { timeout?: number }) => Promise<void>>();

const session = {
  unsafe: mockUnsafe,
  end: mockEnd,
};

const mockOpenLockConnection = jest.fn<() => typeof session>();

jest.unstable_mockModule("../../db/client.js", () => ({
  openLockConnection: mockOpenLockConnection,
  db: {},
}));

jest.unstable_mockModule("../../environment.js", () => ({
  environment: { LOG_LEVEL: "silent" },
}));

const {
  SyncLockService,
  SYNC_LOCK_NAMESPACE,
  REQUEST_LOCK_SESSION_LIMIT,
  SeatLockWaitTimeoutError,
} = await import("../../services/sync-lock.service.js");

/** Make the next `pg_try_advisory_lock` return `granted`. */
const lockReturns = (granted: boolean) => {
  mockUnsafe.mockImplementation(async (sql: string) => {
    if (sql.includes("pg_try_advisory_lock")) return [{ locked: granted }];
    return [{}];
  });
};

const INSTANCE = "inst-7d028f9a";

describe("SyncLockService.withInstanceLock (#460)", () => {
  beforeEach(() => {
    mockUnsafe.mockReset();
    mockEnd.mockReset().mockResolvedValue(undefined);
    mockOpenLockConnection.mockReset().mockReturnValue(session);
  });

  it("runs fn and returns its value when the lock is granted", async () => {
    lockReturns(true);

    const out = await SyncLockService.withInstanceLock(
      INSTANCE,
      async () => 42
    );

    expect(out).toEqual({ acquired: true, value: 42 });
  });

  it("does NOT run fn when the lock is refused", async () => {
    lockReturns(false);
    const fn = jest.fn<() => Promise<number>>(async () => 1);

    const out = await SyncLockService.withInstanceLock(INSTANCE, fn);

    // The entire point: a pass that cannot prove ownership does no work.
    // Running fn here would reap under a foreign owner.
    expect(fn).not.toHaveBeenCalled();
    expect(out).toEqual({ acquired: false });
  });

  it("ends the session on the refused path", async () => {
    lockReturns(false);

    await SyncLockService.withInstanceLock(INSTANCE, async () => 1);

    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it("ends the session on the success path, sending no unlock (#1429)", async () => {
    lockReturns(true);

    await SyncLockService.withInstanceLock(INSTANCE, async () => 1);

    // Ending the session releases the lock. An unlock on a terminated
    // backend's closed socket crashed the API.
    const sqls = mockUnsafe.mock.calls.map((c) => c[0]);
    expect(sqls.some((s) => s.includes("pg_advisory_unlock"))).toBe(false);
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it("ends the session and rethrows when fn throws", async () => {
    lockReturns(true);
    const boom = new Error("sync blew up");

    await expect(
      SyncLockService.withInstanceLock(INSTANCE, async () => {
        throw boom;
      })
    ).rejects.toThrow(boom);

    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it("returns fn's value when ending the session fails", async () => {
    // The server releases the lock when the connection closes either way.
    lockReturns(true);
    mockEnd.mockRejectedValue(new Error("connection reset during end"));

    const out = await SyncLockService.withInstanceLock(INSTANCE, async () => 7);

    expect(out).toEqual({ acquired: true, value: 7 });
  });

  it("rethrows fn's error when fn throws AND ending the session fails", async () => {
    lockReturns(true);
    mockEnd.mockRejectedValue(new Error("connection reset during end"));
    const boom = new Error("sync blew up");

    await expect(
      SyncLockService.withInstanceLock(INSTANCE, async () => {
        throw boom;
      })
    ).rejects.toThrow(boom); // fn's error wins, not the end's
  });

  it("uses the namespaced two-int form, keyed by the instance id", async () => {
    lockReturns(true);

    await SyncLockService.withInstanceLock(INSTANCE, async () => 1);

    const [sql, params] = mockUnsafe.mock.calls[0];
    // Two-int form: a bare `pg_try_advisory_lock(bigint)` shares one keyspace
    // with every other advisory-lock user in the database.
    expect(sql).toMatch(
      /pg_try_advisory_lock\(\s*\$1\s*,\s*hashtext\(\s*\$2\s*\)\s*\)/
    );
    expect(params).toEqual([SYNC_LOCK_NAMESPACE, INSTANCE]);
  });

  it("never blocks — uses try, not the blocking pg_advisory_lock", async () => {
    lockReturns(false);

    await SyncLockService.withInstanceLock(INSTANCE, async () => 1);

    const sqls = mockUnsafe.mock.calls.map((c) => c[0]).join(" ");
    // A pass that would block is a pass that should abort: blocking holds a
    // worker slot for the duration of someone else's sync.
    expect(sqls).not.toMatch(/\bpg_advisory_lock\(/);
  });
});

describe("SyncLockService.withInstanceLockWait (#461)", () => {
  beforeEach(() => {
    mockUnsafe.mockReset();
    mockEnd.mockReset().mockResolvedValue(undefined);
    mockOpenLockConnection.mockReset().mockReturnValue(session);
  });

  /** Queue try-lock responses; unlock and anything past the queue succeed. */
  const lockSequence = (grants: boolean[]) => {
    const queue = [...grants];
    mockUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock"))
        return [{ locked: queue.shift() ?? false }];
      return [{}];
    });
  };

  it("runs fn immediately when the lock is free", async () => {
    lockSequence([true]);

    const value = await SyncLockService.withInstanceLockWait(
      INSTANCE,
      async () => 42,
      { timeoutMs: 50, pollMs: 1 }
    );

    expect(value).toBe(42);
    const tries = mockUnsafe.mock.calls.filter(([sql]) =>
      sql.includes("pg_try_advisory_lock")
    );
    expect(tries).toHaveLength(1);
  });

  it("polls until the holder releases, then runs fn", async () => {
    lockSequence([false, false, true]);

    const value = await SyncLockService.withInstanceLockWait(
      INSTANCE,
      async () => "committed",
      { timeoutMs: 5_000, pollMs: 1 }
    );

    expect(value).toBe("committed");
    const tries = mockUnsafe.mock.calls.filter(([sql]) =>
      sql.includes("pg_try_advisory_lock")
    );
    expect(tries).toHaveLength(3);
  });

  it("throws after timeoutMs without running fn, and still ends the session", async () => {
    lockSequence([]); // never granted
    const fn = jest.fn<() => Promise<number>>(async () => 1);

    await expect(
      SyncLockService.withInstanceLockWait(INSTANCE, fn, {
        timeoutMs: 10,
        pollMs: 2,
      })
    ).rejects.toThrow(/Timed out after 10ms/);

    // The whole point of the wait design: a pass that never proved ownership
    // did no work — BullMQ gets the attempt back via the throw (#441).
    expect(fn).not.toHaveBeenCalled();
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it("ends the session and rethrows when fn throws after a waited acquire", async () => {
    lockSequence([false, true]);
    const boom = new Error("commit blew up");

    await expect(
      SyncLockService.withInstanceLockWait(
        INSTANCE,
        async () => {
          throw boom;
        },
        { timeoutMs: 5_000, pollMs: 1 }
      )
    ).rejects.toThrow(boom);

    const sqls = mockUnsafe.mock.calls.map((c) => c[0]);
    expect(sqls.some((s) => s.includes("pg_advisory_unlock"))).toBe(false);
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it("keeps the whole wait on one session", async () => {
    // A session lock is only as good as the session that took it: acquiring
    // on a different connection than the one that runs fn would hand the lock
    // back to the pool mid-commit.
    lockSequence([false, false, true]);

    await SyncLockService.withInstanceLockWait(INSTANCE, async () => 1, {
      timeoutMs: 5_000,
      pollMs: 1,
    });

    expect(mockOpenLockConnection).toHaveBeenCalledTimes(1);
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });
});

// #1429: each request-path lock (first-login provisioning, seat changes) is a
// connection of its own, and provisioning runs on every request from a user
// with no membership yet, so their number is capped; the rest wait for a slot
// within the lock's own time limit.
describe("SyncLockService request-path lock sessions (#1429)", () => {
  beforeEach(() => {
    mockUnsafe.mockReset().mockResolvedValue([{ locked: true }]);
    mockEnd.mockReset().mockResolvedValue(undefined);
    mockOpenLockConnection.mockReset().mockReturnValue(session);
  });

  /** fn that holds its lock until `release()` is called. */
  const held = () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    return { fn: async () => gate, release: () => release() };
  };

  it("opens at most the limit at once; the next one opens as one ends", async () => {
    const holders = Array.from({ length: REQUEST_LOCK_SESSION_LIMIT + 1 }, () =>
      held()
    );
    const runs = holders.map((h, i) =>
      SyncLockService.withSeatLock(`org-${i}`, h.fn, { timeoutMs: 5_000 })
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(mockOpenLockConnection).toHaveBeenCalledTimes(
      REQUEST_LOCK_SESSION_LIMIT
    );

    holders[0]!.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockOpenLockConnection).toHaveBeenCalledTimes(
      REQUEST_LOCK_SESSION_LIMIT + 1
    );

    holders.forEach((h) => h.release());
    await Promise.all(runs);
  });

  it("times out waiting for a slot without opening a connection", async () => {
    const holders = Array.from({ length: REQUEST_LOCK_SESSION_LIMIT }, () =>
      held()
    );
    const runs = holders.map((h, i) =>
      SyncLockService.withProvisioningLock(`sub-${i}`, h.fn, {
        timeoutMs: 5_000,
      })
    );
    await new Promise((r) => setTimeout(r, 20));
    const fn = jest.fn<() => Promise<number>>(async () => 1);

    await expect(
      SyncLockService.withSeatLock("org-late", fn, { timeoutMs: 30 })
    ).rejects.toBeInstanceOf(SeatLockWaitTimeoutError);
    expect(fn).not.toHaveBeenCalled();
    expect(mockOpenLockConnection).toHaveBeenCalledTimes(
      REQUEST_LOCK_SESSION_LIMIT
    );

    holders.forEach((h) => h.release());
    await Promise.all(runs);
  });

  it("frees the slot when fn throws, and ends the session", async () => {
    for (let i = 0; i < REQUEST_LOCK_SESSION_LIMIT + 1; i += 1) {
      await expect(
        SyncLockService.withSeatLock("org-1", async () => {
          throw new Error("invite blew up");
        })
      ).rejects.toThrow("invite blew up");
    }
    // Every call got a slot: none leaked.
    expect(mockOpenLockConnection).toHaveBeenCalledTimes(
      REQUEST_LOCK_SESSION_LIMIT + 1
    );
    expect(mockEnd).toHaveBeenCalledTimes(REQUEST_LOCK_SESSION_LIMIT + 1);
  });

  it("doesn't count background locks against the limit", async () => {
    const holders = Array.from({ length: REQUEST_LOCK_SESSION_LIMIT }, () =>
      held()
    );
    const runs = holders.map((h, i) =>
      SyncLockService.withSeatLock(`org-${i}`, h.fn, { timeoutMs: 5_000 })
    );
    await new Promise((r) => setTimeout(r, 20));

    // A sync never waits behind logins and invites.
    await expect(
      SyncLockService.withInstanceLock(INSTANCE, async () => "synced")
    ).resolves.toEqual({ acquired: true, value: "synced" });

    holders.forEach((h) => h.release());
    await Promise.all(runs);
  });
});
