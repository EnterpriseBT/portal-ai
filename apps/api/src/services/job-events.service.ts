/**
 * Job Events Service — manages job state transitions and real-time event distribution.
 *
 * Persists state changes to PostgreSQL and broadcasts events via Redis Pub/Sub
 * so that SSE clients can receive real-time updates.
 *
 * Uses a single shared Redis subscriber connection for all job event
 * subscriptions, with per-channel listener tracking. Channels are
 * automatically subscribed/unsubscribed as listeners are added/removed.
 */

import type { JobStatus } from "@portalai/core/models";
import { JOB_CAP_KEY, TERMINAL_JOB_STATUSES } from "@portalai/core/models";
import { and, eq, notInArray, sql } from "drizzle-orm";
import type { JobUpdateEvent } from "@portalai/core/contracts";

import type { Redis } from "ioredis";

import type { SyncProgressUpdate } from "../adapters/adapter.interface.js";
import { jobs } from "../db/schema/index.js";
import type { JobSelect } from "../db/schema/zod.js";
import { getRedisClient } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";
import { SystemUtilities } from "../utils/system.util.js";
import { orgJobCap } from "../config/job-scheduling.config.js";
import { DbService } from "./db.service.js";
import { JOB_ORG_CAP_LOCK_NAMESPACE } from "./sync-lock.service.js";

const logger = createLogger({ module: "job-events" });

const JOB_CHANNEL_PREFIX = "job:events:";

/** Every job type counted under `type`'s cap key (#1459). */
function typesUnderCapKey(type: JobSelect["type"]): JobSelect["type"][] {
  return (Object.keys(JOB_CAP_KEY) as JobSelect["type"][]).filter(
    (t) => JOB_CAP_KEY[t] === JOB_CAP_KEY[type]
  );
}

// ---------------------------------------------------------------------------
// Shared subscriber — one Redis connection for all job event subscriptions
// ---------------------------------------------------------------------------

type EventCallback = (event: JobUpdateEvent) => void;

/**
 * #1459: an event carries the attempt count when its transition sets one,
 * so a job page opened before the job started shows the attempt it ran.
 */
const attemptsOf = (patch: { attempts?: number }): { attempts?: number } =>
  patch.attempts === undefined ? {} : { attempts: patch.attempts };

let sharedSubscriber: Redis | null = null;
const channelListeners = new Map<string, Set<EventCallback>>();
// #886: each channel's SUBSCRIBE acknowledgement. A listener is only live once
// Redis has acknowledged it, including a second listener on a channel whose
// first SUBSCRIBE is still in flight.
const channelReady = new Map<string, Promise<unknown>>();
const SUBSCRIBE_READY_TIMEOUT_MS = 5_000;

function getSharedSubscriber(): Redis {
  if (!sharedSubscriber) {
    sharedSubscriber = getRedisClient().duplicate();
    sharedSubscriber.on("error", (err) => {
      logger.warn({ err }, "Shared Redis subscriber error");
    });
    sharedSubscriber.on("message", (channel: string, message: string) => {
      const listeners = channelListeners.get(channel);
      if (!listeners || listeners.size === 0) return;
      try {
        const event: JobUpdateEvent = JSON.parse(message);
        for (const cb of listeners) {
          cb(event);
        }
      } catch (err) {
        logger.error({ err, channel }, "Failed to parse job event");
      }
    });
  }
  return sharedSubscriber;
}

/**
 * What {@link JobEventsService.activateWithinOrgCap} did with a job (#1459):
 * `started` it, held it `waiting` for its organization's limit, or found it
 * `ended` (cancelled or otherwise terminal), so there is nothing to run.
 */
export type JobAdmission = "started" | "waiting" | "ended";

export class JobEventsService {
  /**
   * Update job row in PostgreSQL AND publish event to Redis.
   */
  static async transition(
    jobId: string,
    status: JobStatus,
    patch: Partial<{
      progress: number;
      /**
       * `null` **clears** a stale error; omitting the key leaves the column
       * untouched. The distinction is load-bearing (#441): Drizzle drops
       * `undefined` from a `SET`, so a retry that meant to clear the previous
       * attempt's message silently kept it — which is how a row came to read
       * `status=active, progress=88, error="Fetch failed: fetch failed"`
       * while attempt 2 was running fine.
       */
      error: string | null;
      /**
       * #1458: the structured details of the error, e.g. the files a parse
       * refused. `null` clears a previous attempt's, like `error`.
       */
      errorDetails: Record<string, unknown> | null;
      result: Record<string, unknown>;
      /** `null` clears the previous attempt's stored count (#1444). */
      progressDetail: null;
      /**
       * Which attempt this is, 1-based (#441). Nothing could write this
       * before, so `jobs.attempts` sat at 0 through every retry and the DB
       * held no record that a job had been retried at all.
       */
      attempts: number;
      /**
       * Count of executions lost to process death and re-delivered by BullMQ
       * (#464). Set by the worker on the opening `active` transition when it
       * detects it is resuming a row that was already `active` — the one path
       * where a lost execution is knowable, since a stall re-delivery neither
       * increments `attempts` nor fires a `failed` event.
       */
      lostExecutions: number;
    }> = {}
  ): Promise<void> {
    const now = SystemUtilities.utc.now().getTime();
    const dbPatch: Record<string, unknown> = {
      status,
      updated: now,
      ...patch,
    };
    if (status === "active") dbPatch.startedAt = now;
    if (status === "completed" || status === "failed")
      dbPatch.completedAt = now;

    await DbService.repository.jobs.update(jobId, dbPatch);

    const event: JobUpdateEvent = {
      jobId,
      status,
      progress: patch.progress ?? 0,
      error: patch.error ?? null,
      errorDetails: patch.errorDetails ?? null,
      result: patch.result ?? null,
      timestamp: now,
      ...attemptsOf(patch),
    };
    const redis = getRedisClient();
    await redis.publish(`${JOB_CHANNEL_PREFIX}${jobId}`, JSON.stringify(event));
    logger.debug({ jobId, status }, "Job event published");
  }

  /**
   * Whether `jobId` would wait for a slot under `type`'s cap key: the
   * organization's running jobs and its older waiting ones fill its cap
   * (#1459). The agent's bulk tools read it after enqueueing, to say a job
   * will wait rather than that it started. Unlocked and advisory:
   * {@link activateWithinOrgCap} is what admits or holds a job.
   */
  static async atOrgCap(
    organizationId: string,
    type: JobSelect["type"],
    jobId: string
  ): Promise<boolean> {
    const ahead = await DbService.repository.jobs.countAheadForOrg(
      organizationId,
      typesUnderCapKey(type),
      jobId
    );
    return ahead >= orgJobCap(JOB_CAP_KEY[type]);
  }

  /**
   * Start a job, unless its organization already runs its cap of jobs under
   * the job's cap key (#1459). This is the worker's opening `active`
   * transition, with `patch` as for {@link transition}.
   *
   * One transaction takes a per-organization, per-key advisory lock, then
   * locks the row and re-reads its status, so a user's cancel (or any
   * terminal write) between the worker's read and this check is never
   * written back to `active`. A terminal row ends the job: the worker drops
   * it without running it. Otherwise it counts the jobs ahead of this one
   * under the key (the organization's `active` jobs, and its waiting ones
   * created before this one, so slots go out in creation order), and either
   * applies the `active` patch, clearing any waiting reason, or marks the
   * row `org_limit`. The advisory lock is what keeps two workers, in any
   * process, from both admitting the job that goes over the cap.
   *
   * A row already `active` is a re-delivery after a lost execution: it
   * already holds its slot, so it resumes without a check. Counting it
   * against the others would hold back every re-delivered job of an
   * organization over its cap (a lowered cap, rows started before the cap)
   * while their rows stayed active.
   *
   * Events are published after commit: `active` on admission, and `pending`
   * with the waiting reason the first time a job is held back. A row that
   * can't be found is started, leaving the worker's existing handling of it
   * unchanged. A database error propagates: the check fails closed, and the
   * attempt is retried rather than started unchecked.
   */
  static async activateWithinOrgCap(
    jobId: string,
    patch: Parameters<typeof JobEventsService.transition>[2] = {}
  ): Promise<JobAdmission> {
    const row = await DbService.repository.jobs.findById(jobId);
    if (!row) {
      await this.transition(jobId, "active", patch);
      return "started";
    }
    if (row.status === "active") {
      const resumed = await this.transitionIfNonTerminal(
        jobId,
        "active",
        patch
      );
      return resumed ? "started" : "ended";
    }
    const capKey = JOB_CAP_KEY[row.type];
    const capTypes = typesUnderCapKey(row.type);
    const cap = orgJobCap(capKey);

    const now = SystemUtilities.utc.now().getTime();
    const outcome = await DbService.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${JOB_ORG_CAP_LOCK_NAMESPACE}::int, hashtext(${`${row.organizationId}:${capKey}`}))`
      );
      const current = await DbService.repository.jobs.findByIdForUpdate(
        jobId,
        tx
      );
      if (!current || TERMINAL_JOB_STATUSES.includes(current.status)) {
        return { admission: "ended", marked: false } as const;
      }
      const ahead = await DbService.repository.jobs.countAheadForOrg(
        row.organizationId,
        capTypes,
        jobId,
        tx
      );
      if (ahead >= cap) {
        const marked = await DbService.repository.jobs.markWaiting(
          jobId,
          "org_limit",
          tx
        );
        return { admission: "waiting", marked } as const;
      }
      await DbService.repository.jobs.update(
        jobId,
        {
          ...patch,
          status: "active",
          startedAt: now,
          updated: now,
          waitingReason: null,
        } as never,
        tx
      );
      return { admission: "started", marked: false } as const;
    });

    if (outcome.admission === "started") {
      await this.publish({
        jobId,
        status: "active",
        progress: patch.progress ?? 0,
        error: patch.error ?? null,
        result: patch.result ?? null,
        timestamp: now,
        ...attemptsOf(patch),
      });
    } else if (outcome.marked) {
      // Best-effort: the row already says why the job waits.
      try {
        await this.publish({
          jobId,
          status: row.status,
          progress: row.progress,
          error: null,
          result: null,
          timestamp: now,
          waitingReason: "org_limit",
        });
      } catch (err) {
        logger.warn(
          { jobId, err },
          "Waiting reason stored but the event publish failed — the row is authoritative"
        );
      }
    }
    return outcome.admission;
  }

  private static async publish(event: JobUpdateEvent): Promise<void> {
    await getRedisClient().publish(
      `${JOB_CHANNEL_PREFIX}${event.jobId}`,
      JSON.stringify(event)
    );
  }

  /**
   * Like {@link transition}, but applies ONLY while the row is still
   * non-terminal (#391). Returns `true` when this call performed the
   * transition, `false` when a terminal status already stood — in which
   * case nothing is written and no event is published, so a losing writer
   * never broadcasts a status the row never took. First terminal writer
   * wins: concurrent reconciliation sweeps, a zombie execution finishing
   * late, and a user cancel all converge under this guard.
   *
   * The SSE publish on the true path is BEST-EFFORT: Redis may be the very
   * dependency whose failure the caller (the stranded-job sweep) exists to
   * repair, and the row is the record of truth.
   */
  static async transitionIfNonTerminal(
    jobId: string,
    status: JobStatus,
    patch: Parameters<typeof JobEventsService.transition>[2] = {}
  ): Promise<boolean> {
    return this.transitionUnlessStatus(
      jobId,
      status,
      patch,
      TERMINAL_JOB_STATUSES as unknown as JobSelect["status"][]
    );
  }

  /**
   * #1417: like {@link transitionIfNonTerminal}, but refuses only a
   * `cancelled` row. A user's cancel is kept; a job that finished after the
   * reaper failed it records its real outcome, since a job that wrote its
   * data has not failed. When the cancel is kept, a `result` in the patch is
   * still stored on the cancelled row, so its counts and failures (records
   * written before the job saw the cancel) aren't lost, and (#1422) published
   * as a `cancelled` update carrying it, for a stream still waiting on it.
   */
  static async transitionUnlessCancelled(
    jobId: string,
    status: JobStatus,
    patch: Parameters<typeof JobEventsService.transition>[2] = {}
  ): Promise<boolean> {
    const wrote = await this.transitionUnlessStatus(jobId, status, patch, [
      "cancelled",
    ]);
    if (!wrote && patch.result !== undefined) {
      const now = SystemUtilities.utc.now().getTime();
      const stored = await DbService.repository.jobs.updateWhere(
        and(eq(jobs.id, jobId), eq(jobs.status, "cancelled"))!,
        { result: patch.result, updated: now } as never
      );
      // #1422: the cancel's own event carried no result, so an open stream
      // learns what the job wrote only from this one. Best-effort: the row
      // holds the result either way.
      const row = stored[0] as { progress?: number } | undefined;
      if (row) {
        const event: JobUpdateEvent = {
          jobId,
          status: "cancelled",
          progress: row.progress ?? 0,
          error: null,
          result: patch.result ?? null,
          timestamp: now,
        };
        try {
          await getRedisClient().publish(
            `${JOB_CHANNEL_PREFIX}${jobId}`,
            JSON.stringify(event)
          );
        } catch (err) {
          logger.warn(
            { jobId, err },
            "Cancelled job's result stored but the event publish failed — the row is authoritative"
          );
        }
      }
    }
    return wrote;
  }

  private static async transitionUnlessStatus(
    jobId: string,
    status: JobStatus,
    patch: NonNullable<Parameters<typeof JobEventsService.transition>[2]>,
    refused: JobSelect["status"][]
  ): Promise<boolean> {
    const now = SystemUtilities.utc.now().getTime();
    const dbPatch: Record<string, unknown> = {
      status,
      updated: now,
      ...patch,
    };
    if (status === "active") dbPatch.startedAt = now;
    if (status === "completed" || status === "failed")
      dbPatch.completedAt = now;

    const updated = await DbService.repository.jobs.updateWhere(
      and(eq(jobs.id, jobId), notInArray(jobs.status, refused))!,
      dbPatch
    );
    if (updated.length === 0) return false;

    const event: JobUpdateEvent = {
      jobId,
      status,
      progress: patch.progress ?? 0,
      error: patch.error ?? null,
      errorDetails: patch.errorDetails ?? null,
      result: patch.result ?? null,
      timestamp: now,
      ...attemptsOf(patch),
    };
    try {
      const redis = getRedisClient();
      await redis.publish(
        `${JOB_CHANNEL_PREFIX}${jobId}`,
        JSON.stringify(event)
      );
    } catch (err) {
      logger.warn(
        { jobId, status, err },
        "Guarded transition applied but the event publish failed — the row is authoritative"
      );
    }
    return true;
  }

  /**
   * Publish a custom event (e.g. "recommendations") on the job channel.
   * Does NOT update job status or persist to DB — the payload is broadcast only.
   */
  static async publishCustomEvent(
    jobId: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    const event: JobUpdateEvent = {
      jobId,
      status: "active",
      progress: 0,
      timestamp: SystemUtilities.utc.now().getTime(),
      ...payload,
      _eventType: eventType,
    } as JobUpdateEvent & { _eventType: string };

    const redis = getRedisClient();
    await redis.publish(`${JOB_CHANNEL_PREFIX}${jobId}`, JSON.stringify(event));
    logger.debug({ jobId, eventType }, "Custom job event published");
  }

  /**
   * Update progress without a status transition (#458).
   *
   * The percent column is written only when one is known: asserted directly
   * (`percent`) or derived from `processed / total` — capped at 99, because
   * records-done still precedes finalization (reap / mirror cascade); only an
   * asserted terminal `{ percent: 100 }` reads 100. A detail-only update
   * (unknown total) leaves the percent column at its last milestone rather
   * than fabricating one — the detail is the honest channel there.
   *
   * Publishes from the post-UPDATE row (`Repository.update` returns it via
   * RETURNING), so a detail-only update broadcasts the row's real percent,
   * not a stale or zero value.
   */
  static async updateProgress(
    jobId: string,
    update: SyncProgressUpdate
  ): Promise<void> {
    const derived =
      update.percent ??
      (update.processed != null && update.total != null && update.total > 0
        ? Math.min(99, Math.round((update.processed / update.total) * 100))
        : undefined);
    const detail =
      update.processed != null
        ? {
            processed: update.processed,
            total: update.total ?? null,
            ...(update.phase !== undefined ? { phase: update.phase } : {}),
          }
        : undefined;
    if (derived == null && detail == null) return;

    const now = SystemUtilities.utc.now().getTime();
    const row = await DbService.repository.jobs.update(jobId, {
      ...(derived != null ? { progress: derived } : {}),
      ...(detail != null ? { progressDetail: detail } : {}),
      updated: now,
    });

    const progressDetail = row?.progressDetail ?? detail ?? null;
    const event: JobUpdateEvent = {
      jobId,
      status: "active",
      progress: row?.progress ?? derived ?? 0,
      ...(progressDetail != null ? { progressDetail } : {}),
      timestamp: now,
    };
    const redis = getRedisClient();
    await redis.publish(`${JOB_CHANNEL_PREFIX}${jobId}`, JSON.stringify(event));
  }

  /**
   * Subscribe to events for a specific job.
   * Returns a cleanup function.
   */
  static subscribe(
    jobId: string,
    onEvent: (event: JobUpdateEvent) => void
  ): () => void {
    return JobEventsService.listen(jobId, onEvent).unsubscribe;
  }

  /**
   * Like `subscribe`, but resolves once Redis has acknowledged the
   * subscription (#886). State read from Postgres *after* this resolves can't
   * miss a transition: `transition` persists before it publishes, so a change
   * either is already in that read or arrives as an event.
   *
   * It never rejects and never waits longer than `timeoutMs`: with Redis down
   * the ack may not come, and a caller holding a request open must not hang
   * on it. Either way the listener stays registered, so events arrive once
   * the subscription is live.
   */
  static async subscribeReady(
    jobId: string,
    onEvent: (event: JobUpdateEvent) => void,
    opts: { timeoutMs?: number } = {}
  ): Promise<() => void> {
    const { ready, unsubscribe } = JobEventsService.listen(jobId, onEvent);
    const timeoutMs = opts.timeoutMs ?? SUBSCRIBE_READY_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      ready.then(
        () => "ready" as const,
        () => "failed" as const
      ),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (outcome !== "ready") {
      logger.warn(
        { jobId, outcome },
        "Job event subscription not acknowledged"
      );
    }
    return unsubscribe;
  }

  private static listen(
    jobId: string,
    onEvent: (event: JobUpdateEvent) => void
  ): { ready: Promise<unknown>; unsubscribe: () => void } {
    const channel = `${JOB_CHANNEL_PREFIX}${jobId}`;
    const sub = getSharedSubscriber();

    let listeners = channelListeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      channelListeners.set(channel, listeners);
    }
    // Subscribe when the channel has no live or in-flight SUBSCRIBE. A failed
    // one is forgotten, so the next listener retries instead of inheriting it.
    let ready = channelReady.get(channel);
    if (!ready) {
      const ack = sub.subscribe(channel);
      ready = ack;
      channelReady.set(channel, ack);
      ack.catch(() => {
        if (channelReady.get(channel) === ack) channelReady.delete(channel);
      });
    }
    listeners.add(onEvent);

    return {
      ready,
      unsubscribe: () => {
        listeners!.delete(onEvent);
        if (listeners!.size === 0) {
          channelListeners.delete(channel);
          channelReady.delete(channel);
          sub.unsubscribe(channel);
        }
      },
    };
  }
}
