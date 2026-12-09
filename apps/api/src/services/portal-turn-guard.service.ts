import { randomUUID } from "node:crypto";

import { DbService } from "./db.service.js";
import { getRedisClient } from "../utils/redis.util.js";
import {
  REDIS_OP_TIMEOUT_MS,
  withRedisTimeout,
} from "../utils/redis-timeout.util.js";
import { createLogger } from "../utils/logger.util.js";
import type { PortalMessageSelect } from "../db/schema/zod.js";

const logger = createLogger({ module: "portal-turn-guard" });

/**
 * Lock lifetime — sized to the longest a turn can run (`stepCountIs(10)` ×
 * `maxRetries: 3` in `PortalService.streamResponse`). It is a *backstop*, not
 * the primary release: the fresh path releases in a `finally` the moment its
 * turn ends. The TTL only matters when a holder dies without releasing (ECS
 * task killed mid-turn), and it caps how long a reconnect will wait.
 */
export const TURN_LOCK_TTL_MS = 180_000;

/**
 * #1244: how often a running turn renews its lock. Well inside the TTL, so a
 * live turn never loses its lock mid-turn (a long turn used to, and the next
 * send then started a second turn alongside it).
 */
export const TURN_LOCK_HEARTBEAT_MS = 60_000;

/** #1244: a turn aborts itself past this, which also bounds its heartbeat. */
export const TURN_MAX_DURATION_MS = 15 * 60_000;

/**
 * #1244: the abort reason of a turn whose lock another connection took (its
 * renewal found it held by someone else). That connection answers the turn,
 * so this one stops and saves nothing.
 */
export const TURN_SUPERSEDED_REASON = "superseded";

/** #1244: the per-portal pub/sub channel a cancel is announced on. */
export const TURN_CANCEL_CHANNEL_PREFIX = "portal-turn-cancel:";

/**
 * #1244: the token a turn holds when Redis was unavailable at claim time
 * (fail-open). Renewing or releasing it touches nothing.
 */
export const FAIL_OPEN_TOKEN = "fail-open";

/**
 * Extend the lock while it is still this token's (1), take it back when the
 * key is gone (2: a Redis restart or failover dropped it), and leave it when
 * another connection now holds it (0).
 */
const RENEW_SCRIPT = `
local held = redis.call("get", KEYS[1])
if held == ARGV[1] then
  redis.call("pexpire", KEYS[1], ARGV[2])
  return 1
end
if not held then
  redis.call("set", KEYS[1], ARGV[1], "PX", ARGV[2])
  return 2
end
return 0`;

/** #1244: what a lock renewal found. */
export type TurnLockRenewal = "renewed" | "lost" | "unknown";

/** Delete the lock only if it is still this token's. */
const RELEASE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

/**
 * #1244: record and announce a cancel, unless Redis runs it after its
 * deadline (ARGV[3], epoch ms). KEYS[1] = flag key; ARGV = userId, TTL ms,
 * deadline ms, channel, message. Returns 1 when applied, 0 when late.
 */
const REQUEST_CANCEL_SCRIPT = `
local now = redis.call("time")
local nowMs = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
if nowMs > tonumber(ARGV[3]) then return 0 end
redis.call("set", KEYS[1], ARGV[1], "PX", ARGV[2])
redis.call("publish", ARGV[4], ARGV[5])
return 1`;

/**
 * #1139: how long a send holds its portal before the reply's turn lock
 * takes over. The stream route releases it as soon as it claims the turn;
 * the TTL only matters when no stream ever opens (the tab closed right
 * after posting), and caps how long that refuses the next send.
 */
export const SEND_CLAIM_TTL_MS = 30_000;

/** Poll cadence + ceiling for {@link PortalTurnGuardService.waitForAnswer}. */
const POLL_INTERVAL_MS = 1_000;
const MAX_POLL_ATTEMPTS = Math.ceil(TURN_MAX_DURATION_MS / POLL_INTERVAL_MS);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Cross-instance idempotency for a single portal turn (#504).
 *
 * The SSE `/stream` endpoint is stateless per connection, and an `EventSource`
 * that drops mid-turn auto-reconnects by design (`SseUtil` even sends
 * `retry: 0`). Before this guard, the reconnect re-invoked `streamResponse`
 * and fired a **duplicate Anthropic call** for the same turn — a silent
 * double-spend outside the #498 send ceiling (which gates the POST, not the
 * reconnect). This guard marks a turn in-flight so the reconnect replays the
 * persisted answer instead of re-generating.
 *
 * FAIL-OPEN by contract: any Redis error/timeout on the lock logs a warn and
 * proceeds to generate — i.e. today's behavior. An un-charged safety guard
 * never blocks a turn on Redis health; the worst degraded case is the
 * pre-existing duplicate, never a dropped turn. Mirrors
 * {@link AgentTurnCeilingService}'s posture.
 */
export class PortalTurnGuardService {
  /** Redis key for the turn identified by its pending (unanswered) user row. */
  static turnLockKey(portalId: string, pendingUserMessageId: string): string {
    return `portal-turn:${portalId}:${pendingUserMessageId}`;
  }

  /** #1244: the Redis key a cancel of this turn is recorded under. */
  static turnCancelKey(portalId: string, pendingUserMessageId: string): string {
    return `portal-turn-cancel:${portalId}:${pendingUserMessageId}`;
  }

  /**
   * Try to claim the turn. Returns this caller's owner token (proceed to
   * generate), or `null` if another connection already holds it (the caller
   * should wait + replay instead). Fails **open** on any Redis trouble,
   * returning {@link FAIL_OPEN_TOKEN}: the guard degrades to the pre-#504
   * behavior, never blocks.
   */
  static async acquireTurnLock(key: string): Promise<string | null> {
    const token = randomUUID();
    try {
      const res = await withRedisTimeout(
        getRedisClient().set(key, token, "PX", TURN_LOCK_TTL_MS, "NX"),
        "SET portal-turn NX"
      );
      return res === "OK" ? token : null;
    } catch (err) {
      logger.warn(
        { err, key },
        "portal-turn lock unavailable; failing open (proceeding to generate)"
      );
      return FAIL_OPEN_TOKEN;
    }
  }

  /**
   * #1244: extend a running turn's lock by another TTL. `renewed` when it is
   * still `token`'s, or its key was gone and is now `token`'s again; `lost`
   * when another connection holds it, so this turn must stop; `unknown` when
   * Redis couldn't say (or the turn failed open), so it runs on. Never throws.
   */
  static async renewTurnLock(
    key: string,
    token: string
  ): Promise<TurnLockRenewal> {
    if (token === FAIL_OPEN_TOKEN) return "unknown";
    try {
      const res = await withRedisTimeout(
        getRedisClient().eval(RENEW_SCRIPT, 1, key, token, TURN_LOCK_TTL_MS),
        "EVAL portal-turn renew"
      );
      if (res === 2) {
        logger.warn({ key }, "portal-turn lock was gone; taken back");
      }
      return res === 0 ? "lost" : "renewed";
    } catch (err) {
      logger.warn({ err, key }, "portal-turn lock renewal failed");
      return "unknown";
    }
  }

  /**
   * #1139: whether a turn is being generated for the portal's newest user
   * row, i.e. its turn lock is held. The send route refuses a new message
   * then, so two turns can't interleave (a second tab, or the dashboard's
   * start box sending into a portal that's still answering). An answered
   * newest row, or none, means no turn. Fails **open** (false) on Redis
   * trouble, like {@link acquireTurnLock}: the guard never blocks a send on
   * Redis health. The TTL caps how long a crashed turn's lock can refuse.
   */
  static async isTurnInProgress(portalId: string): Promise<boolean> {
    const newest =
      await DbService.repository.portalMessages.findNewest(portalId);
    if (newest?.role !== "user") return false;
    const key = PortalTurnGuardService.turnLockKey(portalId, newest.id);
    try {
      const held = await withRedisTimeout(
        getRedisClient().exists(key),
        "EXISTS portal-turn"
      );
      return held === 1;
    } catch (err) {
      logger.warn(
        { err, key },
        "portal-turn lock unreadable; failing open (accepting the send)"
      );
      return false;
    }
  }

  /**
   * #1244: whether anything holds the portal's next turn: a send's claim
   * (the gap between POST /messages and the stream taking the turn) or the
   * turn lock of the newest user row. Reset and Cancel ask this. **Fails
   * closed** (true) on Redis trouble: a reset that clears while a turn may be
   * about to run leaves its answer in the cleared conversation, and a cancel
   * then reports its own Redis failure.
   */
  static async isTurnClaimed(portalId: string): Promise<boolean> {
    const newest =
      await DbService.repository.portalMessages.findNewest(portalId);
    const keys = [PortalTurnGuardService.sendClaimKey(portalId)];
    if (newest?.role === "user") {
      keys.push(PortalTurnGuardService.turnLockKey(portalId, newest.id));
    }
    try {
      const held = await withRedisTimeout(
        getRedisClient().exists(...keys),
        "EXISTS portal-turn claim"
      );
      return Number(held) > 0;
    } catch (err) {
      logger.warn(
        { err, portalId },
        "portal-turn claim unreadable; failing closed (treating as running)"
      );
      return true;
    }
  }

  /** #1139: the Redis key a send holds its portal by. */
  static sendClaimKey(portalId: string): string {
    return `portal-send:${portalId}`;
  }

  /**
   * #1139: claim the portal for one send, atomically (SET NX). The turn lock
   * is only taken when the reply starts streaming, after the message is
   * saved, so two sends in that gap would both pass `isTurnInProgress`. A
   * send that can't claim is refused; the stream route hands the claim over
   * to the turn lock (`releaseSendClaim`), and a send that fails before its
   * message is written releases it. Fails **open** (true) on Redis trouble.
   */
  static async claimSend(portalId: string): Promise<boolean> {
    const key = PortalTurnGuardService.sendClaimKey(portalId);
    try {
      const res = await withRedisTimeout(
        getRedisClient().set(key, "1", "PX", SEND_CLAIM_TTL_MS, "NX"),
        "SET portal-send NX"
      );
      return res === "OK";
    } catch (err) {
      logger.warn(
        { err, key },
        "portal-send claim unavailable; failing open (accepting the send)"
      );
      return true;
    }
  }

  /** #1139: release a send's claim. Best-effort: the TTL reaps it. */
  static async releaseSendClaim(portalId: string): Promise<void> {
    const key = PortalTurnGuardService.sendClaimKey(portalId);
    try {
      await withRedisTimeout(getRedisClient().del(key), "DEL portal-send");
    } catch (err) {
      logger.warn({ err, key }, "portal-send release failed; TTL will reap it");
    }
  }

  /**
   * Release a turn lock, only if it is still `token`'s (#1244), so a late
   * release can't free a lock someone else now holds. Best-effort: a failure
   * is fine — the TTL reaps the key. Never throws.
   */
  static async releaseTurnLock(key: string, token: string): Promise<void> {
    if (token === FAIL_OPEN_TOKEN) return;
    try {
      await withRedisTimeout(
        getRedisClient().eval(RELEASE_SCRIPT, 1, key, token),
        "EVAL portal-turn release"
      );
    } catch (err) {
      logger.warn(
        { err, key },
        "portal-turn lock release failed; TTL will reap it"
      );
    }
  }

  /**
   * #1244: record a cancel of the turn answering `pendingUserMessageId`, and
   * announce it to whichever instance runs that turn. The flag lets the turn
   * see a cancel it missed (it checks before each step); it lives as long as
   * a turn lock. **Fail-closed**: throws on Redis trouble, so an unrecorded
   * cancel is never reported as done.
   *
   * The flag and the announcement are one script with a deadline: the moment
   * this call gives up. The shared client queues commands while Redis is
   * down, so a cancel that already answered 503 used to be replayed on
   * reconnect and could stop the turn after the user was told it couldn't.
   * Run past its deadline, the script does nothing, and an answer of 0 is the
   * same refusal as a timeout. The deadline is compared with Redis's clock,
   * so skew between the two only widens or narrows that window.
   */
  static async requestCancel(
    portalId: string,
    pendingUserMessageId: string,
    userId: string
  ): Promise<void> {
    const deadlineMs = Date.now() + REDIS_OP_TIMEOUT_MS;
    const applied = await withRedisTimeout(
      getRedisClient().eval(
        REQUEST_CANCEL_SCRIPT,
        1,
        PortalTurnGuardService.turnCancelKey(portalId, pendingUserMessageId),
        userId,
        TURN_LOCK_TTL_MS,
        deadlineMs,
        `${TURN_CANCEL_CHANNEL_PREFIX}${portalId}`,
        JSON.stringify({ messageId: pendingUserMessageId, cancelledBy: userId })
      ),
      "EVAL portal-turn-cancel"
    );
    if (applied !== 1) {
      throw new Error("portal-turn cancel reached Redis after its deadline");
    }
  }

  /**
   * #1244: drop a turn's cancel flag once the turn has ended, so a later run
   * of the same pending row (one that ended without saving an answer) isn't
   * cancelled by it. Best-effort: the TTL reaps it. Never throws.
   */
  static async clearCancel(
    portalId: string,
    pendingUserMessageId: string
  ): Promise<void> {
    const key = PortalTurnGuardService.turnCancelKey(
      portalId,
      pendingUserMessageId
    );
    try {
      await withRedisTimeout(
        getRedisClient().del(key),
        "DEL portal-turn-cancel"
      );
    } catch (err) {
      logger.warn({ err, key }, "portal-turn cancel flag not cleared");
    }
  }

  /**
   * #1244: who cancelled the turn answering `pendingUserMessageId`, or null.
   * Fails open (null): a turn is never stopped on a Redis error.
   */
  static async cancelRequestedBy(
    portalId: string,
    pendingUserMessageId: string
  ): Promise<string | null> {
    const key = PortalTurnGuardService.turnCancelKey(
      portalId,
      pendingUserMessageId
    );
    try {
      const value = await withRedisTimeout(
        getRedisClient().get(key),
        "GET portal-turn-cancel"
      );
      return typeof value === "string" ? value : null;
    } catch (err) {
      logger.warn({ err, key }, "portal-turn cancel flag unreadable");
      return null;
    }
  }

  /**
   * Whether the pending turn is still claimed: its turn lock, or the send
   * claim that precedes it (a reader can arrive before the author's stream
   * has claimed the turn). Reads as held on Redis trouble, so a waiter keeps
   * to its ceiling as before.
   */
  private static async pendingTurnHeld(
    portalId: string,
    pendingUserMessageId: string
  ): Promise<boolean> {
    try {
      const held = await withRedisTimeout(
        getRedisClient().exists(
          PortalTurnGuardService.turnLockKey(portalId, pendingUserMessageId),
          PortalTurnGuardService.sendClaimKey(portalId)
        ),
        "EXISTS portal-turn"
      );
      return Number(held) > 0;
    } catch {
      return true;
    }
  }

  /**
   * Wait for the in-flight turn to persist its assistant answer, and return
   * it. Polls the portal's messages until the newest row is an `assistant`
   * message. Since #1244 a running turn renews its lock, so this waits as
   * long as the turn is claimed (up to {@link TURN_MAX_DURATION_MS}) and
   * returns `null` early when the claim is gone with no answer (the holder
   * died), which the caller surfaces as a "still answering" notice.
   *
   * `opts` is injectable so tests drive it deterministically without real
   * timers.
   */
  static async waitForAnswer(
    portalId: string,
    opts: { intervalMs?: number; maxAttempts?: number } = {}
  ): Promise<PortalMessageSelect | null> {
    const intervalMs = opts.intervalMs ?? POLL_INTERVAL_MS;
    const maxAttempts = opts.maxAttempts ?? MAX_POLL_ATTEMPTS;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const messages =
        await DbService.repository.portalMessages.findByPortal(portalId);
      const last = messages[messages.length - 1];
      if (last?.role === "assistant") return last;
      if (
        last &&
        !(await PortalTurnGuardService.pendingTurnHeld(portalId, last.id))
      ) {
        // The turn may have saved its answer and released between the read
        // above and this check: read once more before giving up.
        const newest =
          await DbService.repository.portalMessages.findNewest(portalId);
        return newest?.role === "assistant" ? newest : null;
      }
      await sleep(intervalMs);
    }
    return null;
  }
}
