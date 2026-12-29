import { openLockConnection } from "../db/client.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "sync-lock" });

/**
 * Namespace for this application's advisory locks (#460).
 *
 * `pg_try_advisory_lock` has a single global keyspace per database, so the
 * two-int form is used with this constant as the first key — otherwise a
 * `hashtext` collision with any other advisory-lock user (an extension, a
 * migration tool, a future feature) would silently block a sync.
 *
 * `0x5359_4e43` is ASCII "SYNC".
 */
export const SYNC_LOCK_NAMESPACE = 0x5359_4e43;

/**
 * Advisory-lock namespace for the dissolve-precompute job (#472), keyed by
 * `portalResultId` so two refreshes of one pin cannot dissolve concurrently.
 * Distinct from `SYNC_LOCK_NAMESPACE` so a pin lock and an instance-sync lock
 * never collide in Postgres's single advisory keyspace. `0x4453_4c56` is ASCII
 * "DSLV".
 */
export const DISSOLVE_LOCK_NAMESPACE = 0x4453_4c56;

/**
 * Advisory-lock namespace for first-login provisioning (#583), keyed by the
 * Auth0 `sub`. Distinct from the sync/dissolve namespaces so a provisioning
 * lock and a sync lock never collide in Postgres's single advisory keyspace.
 * `0x5052_5646` is ASCII "PRVF".
 */
export const PROVISION_LOCK_NAMESPACE = 0x5052_5646;

/**
 * Advisory-lock namespace for org seat mutations (#584), keyed by
 * `organizationId`. Invite/accept run a check-then-write that spans two tables
 * (memberships + pending invitations), so they serialize per org under this
 * lock — no overshoot of the tier seat cap. Distinct from every other
 * namespace. `0x5345_4154` is ASCII "SEAT".
 */
export const SEAT_LOCK_NAMESPACE = 0x5345_4154;

/**
 * Advisory-lock namespace for a whole-DB upgrade (#581), keyed by the constant
 * `"db-upgrade"` (a singleton — there is one upgrade per install at a time).
 * Distinct from the sync/dissolve namespaces so it never collides in Postgres's
 * single advisory keyspace. `0x5550_4752` is ASCII "UPGR".
 *
 * `db:upgrade` (`scripts/db-upgrade.ts`) holds it across migrate + seed so two
 * concurrent passes (a Helm hook racing an operator's `portalops db upgrade`,
 * or a re-delivered task) can never both migrate — the second gets
 * `{ acquired: false }` and does no work.
 */
export const UPGRADE_LOCK_NAMESPACE = 0x5550_4752;

/**
 * Advisory-lock namespace for job re-dispatch (#852), keyed by the constant
 * `"jobs-redispatch"` (a singleton). Two concurrent passes would both see a
 * row absent and both add it; the add is idempotent, but holding the lock
 * keeps the summary an honest account of one pass. `0x5244_5350` is ASCII
 * "RDSP".
 */
export const REDISPATCH_LOCK_NAMESPACE = 0x5244_5350;

/**
 * Advisory-lock namespace for job scope locks (#769), keyed by
 * `lockScopeKey` ("entity:<id>" / "instance:<id>"). Transaction-scoped: a
 * write takes it shared before checking for a running job, and an enqueue
 * takes it exclusive while it checks and inserts the job row, so a write
 * and a job start on the same scope can't interleave. Distinct from every
 * other namespace. `0x4a4f_424c` is ASCII "JOBL".
 */
export const JOB_LOCK_NAMESPACE = 0x4a4f_424c;

/**
 * Advisory-lock namespace for curated-view dependencies (#802), keyed by
 * connector entity id. Transaction-scoped and exclusive: every write that
 * changes what an entity's views depend on — a view's create or edit, a
 * field mapping's delete or key rename, a layout-plan commit reconciling the
 * entity's mappings — takes it, then checks, then writes, so a view can't
 * start using a mapping between another write's check and its delete.
 * Distinct from every other namespace. `0x5644_4550` is ASCII "VDEP".
 */
export const VIEW_DEPS_LOCK_NAMESPACE = 0x5644_4550;

/**
 * Namespace for the per-organization checkout lock (#939). A checkout holds
 * it (transaction-scoped) across reading the customer's Stripe state,
 * expiring open sessions and creating its own, so two checkouts can't both
 * find nothing and both mint a payable session. Distinct from every other
 * namespace. `0x4243_484b` is ASCII "BCHK".
 */
export const BILLING_CHECKOUT_LOCK_NAMESPACE = 0x4243_484b;

/**
 * Namespace for one `bulk_action` job's runner (#1304), keyed on the job id.
 * A BullMQ stall re-delivery starts a second pass of the same job; it waits
 * here for the first, then resumes from the checkpoint the first saved, so
 * the two never apply a batch twice or race the checkpoint. `0x424c_4b41` is
 * ASCII "BLKA".
 */
export const BULK_ACTION_LOCK_NAMESPACE = 0x424c_4b41;

/**
 * Namespace for the per-organization job cap (#1459), keyed by
 * `<organizationId>:<cap key>`. Transaction-scoped and exclusive: a job's
 * activation takes it, counts the organization's running jobs under the
 * key, and starts the job or marks it waiting in the same transaction, so
 * two workers can't both admit the job that goes over the cap.
 * `0x4a4f_4243` is ASCII "JOBC".
 */
export const JOB_ORG_CAP_LOCK_NAMESPACE = 0x4a4f_4243;

export type SyncLockOutcome<T> =
  | { acquired: true; value: T }
  | { acquired: false };

/**
 * Thrown by {@link SyncLockService.withInstanceLockWait} when the wait budget
 * elapses (#461). A distinct class so callers can tell "I never owned the
 * work" apart from "the work failed": a commit pass that times out here must
 * NOT run failure cleanup (e.g. the draft rollback) — the lock holder is
 * still alive and still writing the very rows that cleanup would delete.
 */
export class SyncLockWaitTimeoutError extends Error {
  constructor(
    timeoutMs: number,
    key: string,
    lock = "the sync lock on connector instance"
  ) {
    super(`Timed out after ${timeoutMs}ms waiting for ${lock} ${key}`);
    this.name = "SyncLockWaitTimeoutError";
  }
}

/**
 * Thrown by {@link SyncLockService.withProvisioningLock} when the wait budget
 * elapses (#583) — the holder is provisioning far longer than a handful of
 * inserts should take, so the waiter gives up rather than block a request
 * thread indefinitely. First-login provisioning is fast; a timeout here means
 * something is wedged, and a retried login is the safe recovery.
 */
export class ProvisioningLockWaitTimeoutError extends Error {
  constructor(timeoutMs: number, auth0Sub: string) {
    super(
      `Timed out after ${timeoutMs}ms waiting for the provisioning lock on ${auth0Sub}`
    );
    this.name = "ProvisioningLockWaitTimeoutError";
  }
}

/**
 * Thrown by {@link SyncLockService.withSeatLock} when the wait budget elapses
 * (#584) — seat mutations are a handful of rows, so a timeout means the org's
 * seat lock is wedged; the caller gives up rather than block indefinitely.
 */
export class SeatLockWaitTimeoutError extends Error {
  constructor(timeoutMs: number, organizationId: string) {
    super(
      `Timed out after ${timeoutMs}ms waiting for the seat lock on organization ${organizationId}`
    );
    this.name = "SeatLockWaitTimeoutError";
  }
}

/**
 * Ownership lock for the operations that reap by watermark (#460).
 *
 * **Why this exists.** A connector sync can be re-delivered by BullMQ while
 * its first invocation is still running, so two passes execute over one
 * instance. Each pass ends by soft-deleting "everything older than my
 * watermark", so the later pass deletes the earlier pass's still-in-flight
 * writes. Measured: 34,000 records lost from a 397,960-record layer, on a job
 * reporting `completed` with internally consistent counts.
 *
 * **Why a predicate cannot fix it.** "Rows this pass did not touch" is
 * *correct* from each pass's own point of view — pass B genuinely had not
 * written those rows when it looked. Scoping the reap to a generation does not
 * help either: both passes of one job share a generation key (#439) and write
 * identical `source_id`s; giving them distinct generations inverts the failure
 * into duplication. The premise that one pass is the only writer is what is
 * wrong, so a pass must establish ownership.
 *
 * **Why a Postgres session lock and not a Redis TTL lease.** BullMQ
 * re-delivered the job precisely *because it guessed wrong* about whether the
 * first pass was alive — its lock renewal was starved by a 6.5-minute reap. A
 * TTL lease answers "is the holder alive?" with another timer, starved by the
 * same reap. A session lock lets the database answer: the holder's connection
 * is open, or it is not. If the process dies, the TCP session drops and the
 * lock is gone with no renewal, no TTL, and no operator action. That property
 * is asserted against a real server in `sync-lock.integration.test.ts`.
 */
/**
 * #1429: how many request-path lock sessions (first-login provisioning, seat
 * changes) may be open at once. Each is its own connection outside the pool,
 * and provisioning runs on every request from a user with no membership yet,
 * so a page's burst of parallel requests would otherwise open a connection
 * each. Background locks aren't counted: the jobs worker's concurrency already
 * bounds them, and a sync must never wait behind logins.
 */
export const REQUEST_LOCK_SESSION_LIMIT = 5;

/** A counting semaphore whose waiters give up at a deadline. */
class SessionSlots {
  private inUse = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  /** True once a slot is held; false when `deadline` passes first. */
  acquire(deadline: number): Promise<boolean> {
    if (this.inUse < this.limit) {
      this.inUse += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const grant = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(
        () => {
          const at = this.waiters.indexOf(grant);
          if (at >= 0) this.waiters.splice(at, 1);
          resolve(false);
        },
        Math.max(0, deadline - Date.now())
      );
      this.waiters.push(grant);
    });
  }

  /** Hands the slot straight to the next waiter, if any. */
  release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.inUse -= 1;
  }
}

const requestLockSlots = new SessionSlots(REQUEST_LOCK_SESSION_LIMIT);

/**
 * #1429: every lock here runs on a one-connection client of its own
 * (`openLockConnection`) and ends it however the work ends.
 *
 * Ending the session releases its advisory locks, so no `pg_advisory_unlock`
 * is sent. That matters when an operator, a failover or an idle timeout has
 * terminated the backend while the lock was held: postgres.js throws an
 * unlock on a reserved connection's closed socket outside any promise, which
 * crashed the API, and a released reserved connection carried the killed
 * session's `57P01` into the shared pool, failing an unrelated request later.
 * A dedicated client is discarded instead. It also keeps a long-held lock
 * from occupying one of the pool's connections.
 *
 * Never throws: `fn`'s outcome is what the caller reports.
 */
async function endLockSession(
  conn: ReturnType<typeof openLockConnection>,
  namespace: number,
  key: string
): Promise<void> {
  try {
    await conn.end({ timeout: 5 });
  } catch (err) {
    logger.warn(
      { event: "advisory-lock.session-end-failed", namespace, key, err },
      "Ending an advisory lock's session failed; the server releases the lock when the connection closes"
    );
  }
}

export class SyncLockService {
  /**
   * Run `fn` while holding an exclusive advisory lock on
   * `connectorInstanceId`. Returns `{ acquired: false }` **without running
   * `fn`** when another live session holds it.
   *
   * Keyed by *instance* rather than entity: a sync is already scoped to an
   * instance, and `layout_plan_commit` — the other reaper — carries the same
   * id in its metadata, so one key covers both. It matches the key the
   * job-level entity lock already uses (`apps/api/CLAUDE.md` → "Async Job
   * State").
   *
   * Fail-closed by construction: a caller that cannot prove ownership does no
   * work. A delayed sync costs time; an optimistic reap costs customer data.
   */
  static async withInstanceLock<T>(
    connectorInstanceId: string,
    fn: () => Promise<T>
  ): Promise<SyncLockOutcome<T>> {
    return SyncLockService.withAdvisoryLock(
      SYNC_LOCK_NAMESPACE,
      connectorInstanceId,
      fn,
      { event: "sync-lock", subject: "connectorInstanceId" }
    );
  }

  /**
   * Like {@link withInstanceLock}, but **waits** for the lock instead of
   * aborting, polling the same try-acquire until `timeoutMs` elapses (#461).
   *
   * Exists for `layout_plan_commit` only: unlike a sync, a user is actively
   * blocked in a live wizard, so a delayed commit beats a skipped one — and a
   * pass that reported "superseded" would terminate the shared job row with a
   * false result while the real pass is still writing. The non-blocking
   * contract above stays the right call for syncs; do not migrate them here.
   *
   * Throws on timeout rather than returning an outcome: by then the holder is
   * presumed dead but its session has not dropped, and handing the attempt
   * back to BullMQ (via `statusForFailedAttempt`, #441) is the only honest
   * move left. Always runs `fn` otherwise.
   *
   * The lock's connection is held for the whole wait — a session lock must
   * be taken on the session that runs `fn`.
   */
  static async withInstanceLockWait<T>(
    connectorInstanceId: string,
    fn: () => Promise<T>,
    opts: { timeoutMs: number; pollMs?: number }
  ): Promise<T> {
    return SyncLockService.withAdvisoryLockWait(
      SYNC_LOCK_NAMESPACE,
      connectorInstanceId,
      fn,
      opts
    );
  }

  /**
   * {@link withInstanceLockWait} on any namespace (#1304): wait for the
   * session lock on `(namespace, hashtext(key))`, polling, then run `fn`
   * holding it. Throws `SyncLockWaitTimeoutError` when `timeoutMs` passes
   * first, so the attempt goes back to BullMQ.
   */
  static async withAdvisoryLockWait<T>(
    namespace: number,
    key: string,
    fn: () => Promise<T>,
    opts: { timeoutMs: number; pollMs?: number; lock?: string }
  ): Promise<T> {
    const pollMs = opts.pollMs ?? 5_000;
    const deadline = Date.now() + opts.timeoutMs;
    const conn = openLockConnection();

    try {
      for (;;) {
        const rows = (await conn.unsafe(
          `SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked`,
          [namespace, key]
        )) as unknown as Array<{ locked: boolean }>;
        if (rows[0]?.locked === true) break;

        if (Date.now() + pollMs > deadline) {
          logger.warn(
            { event: "sync-lock.wait-timeout", namespace, key },
            "Advisory lock not released within the wait budget — returning this attempt to the queue"
          );
          throw new SyncLockWaitTimeoutError(opts.timeoutMs, key, opts.lock);
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }

      return await fn();
    } finally {
      await endLockSession(conn, namespace, key);
    }
  }

  /**
   * Run `fn` while holding a session-scoped Postgres advisory lock on
   * `(namespace, hashtext(key))`. Returns `{ acquired: false }` **without
   * running `fn`** when another live session holds it — the same fail-closed,
   * non-blocking contract `withInstanceLock` documents, generalized so other
   * off-request reapers/recomputers (e.g. `dissolve_precompute`, #472) can key
   * on their own subject id without a second implementation.
   */
  static async withAdvisoryLock<T>(
    namespace: number,
    key: string,
    fn: () => Promise<T>,
    log: { event: string; subject: string } = {
      event: "advisory-lock",
      subject: "key",
    }
  ): Promise<SyncLockOutcome<T>> {
    // An advisory lock is session-scoped, so it must not be taken on a pooled
    // connection — the lock would be released back into the pool still held.
    // It isn't taken on a reserved one either (#1429): see endLockSession.
    const conn = openLockConnection();

    try {
      const rows = (await conn.unsafe(
        `SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked`,
        [namespace, key]
      )) as unknown as Array<{ locked: boolean }>;
      if (rows[0]?.locked !== true) {
        logger.warn(
          { event: `${log.event}.refused`, [log.subject]: key },
          "Another live session holds this advisory lock — skipping this pass rather than acting under a foreign owner"
        );
        return { acquired: false };
      }

      // `try`, never the blocking `pg_advisory_lock`: a pass that would block
      // is a pass that should abort. Blocking would hold a worker slot for the
      // duration of someone else's run, for work that is redundant.
      return { acquired: true, value: await fn() };
    } finally {
      await endLockSession(conn, namespace, key);
    }
  }

  /**
   * #1429: the wait-then-hold lock the request-path helpers share. Waits for
   * one of {@link REQUEST_LOCK_SESSION_LIMIT} session slots, then for the
   * lock, both within `timeoutMs`; throws `timeoutError()` when either runs
   * out. Runs `fn` holding the lock on a connection of its own.
   */
  private static async withRequestLock<T>(
    namespace: number,
    key: string,
    fn: () => Promise<T>,
    opts: { timeoutMs?: number; pollMs?: number },
    timeoutError: () => Error
  ): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    const pollMs = opts.pollMs ?? 250;
    const deadline = Date.now() + timeoutMs;
    if (!(await requestLockSlots.acquire(deadline))) throw timeoutError();

    try {
      const conn = openLockConnection();
      try {
        for (;;) {
          const rows = (await conn.unsafe(
            `SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked`,
            [namespace, key]
          )) as unknown as Array<{ locked: boolean }>;
          if (rows[0]?.locked === true) break;

          if (Date.now() + pollMs > deadline) throw timeoutError();
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }

        return await fn();
      } finally {
        await endLockSession(conn, namespace, key);
      }
    } finally {
      requestLockSlots.release();
    }
  }

  /**
   * Wait-then-hold advisory lock for first-login provisioning (#583), keyed by
   * the Auth0 `sub`.
   *
   * Two concurrent first-logins for one identity must not both provision: the
   * winner holds the lock while it find-or-creates the user and (if the user
   * has no live membership) provisions the personal org; the loser waits,
   * acquires after release, re-checks, and finds the membership already there —
   * a true no-op. The unique index on `users.auth0_id` is the hard backstop;
   * this lock is what makes the *decision* (provision vs. no-op) see a
   * committed result instead of racing it.
   *
   * Waiting, not the non-blocking {@link withAdvisoryLock}: the loser genuinely
   * needs the winner's committed org before it can conclude there is nothing to
   * do. Provisioning is a handful of inserts, so the wait budget is short.
   */
  static async withProvisioningLock<T>(
    auth0Sub: string,
    fn: () => Promise<T>,
    opts: { timeoutMs?: number; pollMs?: number } = {}
  ): Promise<T> {
    return SyncLockService.withRequestLock(
      PROVISION_LOCK_NAMESPACE,
      auth0Sub,
      fn,
      opts,
      () => {
        logger.warn(
          { event: "provision-lock.wait-timeout", auth0Sub },
          "Provisioning advisory lock not released within the wait budget"
        );
        return new ProvisioningLockWaitTimeoutError(
          opts.timeoutMs ?? 10_000,
          auth0Sub
        );
      }
    );
  }

  /**
   * Wait-then-hold advisory lock for org seat mutations (#584), keyed by
   * `organizationId`. Invite and accept run a check-then-write spanning
   * memberships + pending invitations; serializing per org here is what makes
   * the tier seat cap impossible to overshoot under concurrent invites. Waiting
   * (not the non-blocking {@link withAdvisoryLock}): a concurrent invite must
   * queue and re-evaluate the count, not be dropped. Same structure as
   * {@link withProvisioningLock}, distinct namespace.
   */
  static async withSeatLock<T>(
    organizationId: string,
    fn: () => Promise<T>,
    opts: { timeoutMs?: number; pollMs?: number } = {}
  ): Promise<T> {
    return SyncLockService.withRequestLock(
      SEAT_LOCK_NAMESPACE,
      organizationId,
      fn,
      opts,
      () => {
        logger.warn(
          { event: "seat-lock.wait-timeout", organizationId },
          "Seat advisory lock not released within the wait budget"
        );
        return new SeatLockWaitTimeoutError(
          opts.timeoutMs ?? 10_000,
          organizationId
        );
      }
    );
  }
}
