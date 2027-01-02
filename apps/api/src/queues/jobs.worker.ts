import {
  DelayedError,
  Worker,
  Job as BullJob,
  UnrecoverableError,
} from "bullmq";

import type { JobType, JobTypeMap, JobStatus } from "@portalai/core/models";
import {
  classifyBatchOutcome,
  TERMINAL_JOB_STATUSES,
} from "@portalai/core/models";

import type { SyncProgressUpdate } from "../adapters/adapter.interface.js";
import { redisConnection } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";
import { JOBS_QUEUE_NAME } from "./jobs.queue.js";
import { syncRetryBackoff } from "./sync-retry-backoff.util.js";
import { jobErrorDetails, jobErrorText } from "../utils/job-error-text.util.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { environment } from "../environment.js";

const logger = createLogger({ module: "jobs-worker" });

/** Untyped processor — accepts any BullMQ job. Used by the registry map. */
export type JobProcessor = (job: BullJob) => Promise<unknown>;

/** BullMQ job data shape for a given job type (jobId + type + typed metadata). */
export type JobData<T extends JobType = JobType> = {
  jobId: string;
  type: T;
  /** Attempts spent on an earlier queue, set by a #852 re-dispatch. */
  attemptOffset?: number;
} & JobTypeMap[T]["metadata"];

/** Typed processor — constrains both input data and return type per job type. */
export type TypedJobProcessor<T extends JobType> = (
  job: BullJob<JobData<T>, JobTypeMap[T]["result"]>
) => Promise<JobTypeMap[T]["result"]>;

/**
 * Lazily import JobEventsService to avoid circular dependency
 * and allow the service to be created in a separate step.
 */
const getJobEventsService = async () => {
  const { JobEventsService } =
    await import("../services/job-events.service.js");
  return JobEventsService;
};

/** Same lazy-import rationale as above — the DB service pulls the repository
 *  graph, which the worker must not drag in at module load. */
const getDbService = async () => {
  const { DbService } = await import("../services/db.service.js");
  return DbService;
};

/**
 * Best-effort terminal-status hook for `bulk_transform` jobs (#85
 * Phase 2 slice 3). Persists the synthetic assistant message + emits
 * the portal-events SSE. Failures are logged but do not bubble — the
 * job's primary result is already persisted.
 */
/**
 * The `error` message for a batch job classified as failed (#410).
 *
 * Nothing threw — every item failed inside its own try/catch — so there is no
 * exception to format. Without a message the job row reads `failed` with an
 * empty reason, which is its own debugging dead end. Points at
 * `partialFailures`, which carries the per-row cause.
 */
/**
 * #1304: how a job's terminal status is written. A `bulk_action` can be
 * cancelled while it runs and stops at its next batch: the guarded write
 * keeps the user's `cancelled` instead of overwriting it with `completed`.
 * #1417: a `bulk_transform` keeps only a `cancelled` (its loops stop at the
 * next page and its compute is stopped mid-statement), and still stores its
 * result there; a transform finishing after the reaper failed it records its
 * real outcome, since a job that wrote its data has not failed. Every other
 * type keeps the unconditional write it has always had. Resolves false when
 * the guard kept the row's status.
 */
type JobEvents = Awaited<ReturnType<typeof getJobEventsService>>;
function terminalTransition(
  events: JobEvents,
  type: JobType
): (...args: Parameters<JobEvents["transition"]>) => Promise<boolean> {
  if (type === "bulk_action") {
    return (...args) => events.transitionIfNonTerminal(...args);
  }
  if (type === "bulk_transform") {
    return (...args) => events.transitionUnlessCancelled(...args);
  }
  return async (...args) => {
    await events.transition(...args);
    return true;
  };
}

/** #1417: the status a guarded terminal write kept, for the portal hook.
 *  Falls back to `fallback` when the row can't be read or isn't terminal. */
async function keptTerminalStatus(
  jobId: string,
  fallback: "completed" | "failed"
): Promise<"completed" | "failed" | "cancelled"> {
  try {
    const DbService = await getDbService();
    const row = await DbService.repository.jobs.findById(jobId);
    const status = row?.status;
    return status === "completed" ||
      status === "failed" ||
      status === "cancelled"
      ? status
      : fallback;
  } catch {
    return fallback;
  }
}

function totalFailureMessage(result: unknown): string {
  const failed = (result as { recordsFailed?: unknown } | null)?.recordsFailed;
  const count = typeof failed === "number" ? failed : 0;
  return `Every record failed (${count} of ${count}). See partialFailures in the job result for the per-row reason.`;
}

async function runBulkTransformTerminalHook(
  jobId: string,
  data: JobData<"bulk_transform">,
  result: JobTypeMap["bulk_transform"]["result"] | null,
  status: "completed" | "failed" | "cancelled",
  errorMessage?: string
): Promise<void> {
  const portalId = (data as unknown as { portalId?: string }).portalId;
  if (!portalId) {
    logger.warn(
      { jobId },
      "bulk_transform terminal hook: missing portalId in metadata"
    );
    return;
  }
  try {
    const { PortalService } = await import("../services/portal.service.js");
    await PortalService.notifyJobTerminal(portalId, jobId, {
      status,
      recordsProcessed: result?.recordsProcessed ?? 0,
      recordsFailed: result?.recordsFailed ?? 0,
      ...(typeof result?.recordsSucceeded === "number"
        ? { recordsSucceeded: result.recordsSucceeded }
        : {}),
      durationMs: result?.durationMs ?? 0,
      partialFailures: result?.partialFailures?.map((f) => ({
        sourceKey: f.sourceKey,
        // #1441: a key failure's record, so the model's copy of the report
        // can scope a retry by it once the key is fixed.
        ...(f.sourceRecordId !== undefined && {
          sourceRecordId: f.sourceRecordId,
        }),
        error: f.error as Record<string, unknown>,
      })),
      // #1489: the report can't count the reasons of failures left out.
      partialFailuresOmitted: result?.partialFailuresOmitted,
      // #1422: each target's filled and added counts, for the report.
      writesByTarget: result?.writesByTarget,
      errorMessage,
    });
  } catch (err) {
    logger.error(
      { jobId, portalId, err },
      "bulk_transform terminal hook failed"
    );
  }
}

/**
 * Where an attempt's failure should leave the app job row (#441).
 *
 * The worker writes the row and then rethrows so BullMQ can retry. Both
 * halves used to run unconditionally, so the row went terminal while attempts
 * remained — observed as `failed` at 18:35 with the worker writing ~400K more
 * rows after BullMQ re-delivered at 18:50. Worse than misleading: the entity
 * lock keys on `NON_TERMINAL_JOB_STATUSES`, so a premature `failed` unlocks an
 * entity whose worker is about to write to it.
 *
 * `pending` rather than a dedicated `retrying` status: it is non-terminal (so
 * the lock holds), it reads as "queued" which is exactly what BullMQ has done
 * with it, and it needs no enum change — a `pgEnum` + Zod enum + migration for
 * a wording improvement is not the trade.
 *
 * `UnrecoverableError` is exempt: it is final on arrival however low
 * `attemptsMade` is. It has two sources. BullMQ throws it on stall-limit
 * exhaustion, which VOIDS the remaining budget rather than consuming one
 * attempt. A processor throws it for a condition no retry can change (a
 * connector with no adapter, #774), so the job fails on its first attempt and
 * releases its lock instead of holding it through the whole budget.
 */
/**
 * #802: API refusals no retry can change. A processor that throws one (the
 * layout-plan commit, or a sync replaying its plan, refused because a curated
 * view uses a mapping the plan drops) would otherwise replay the workbook and
 * hold the connector's lock through every attempt in the budget, failing the
 * same way each time. #1458: an upload with no data is refused the same way on
 * every attempt too. The worker turns them into `UnrecoverableError`, keeping
 * the message, so the job fails on its first attempt.
 */
const FINAL_JOB_ERROR_CODES: ReadonlySet<string> = new Set([
  ApiCode.FIELD_MAPPING_DELETE_IN_VIEW,
  ApiCode.FILE_UPLOAD_PARSE_EMPTY,
]);

function asFinal(err: unknown): unknown {
  if (err instanceof ApiError && FINAL_JOB_ERROR_CODES.has(err.code)) {
    return new UnrecoverableError(err.message);
  }
  return err;
}

function statusForFailedAttempt(
  bullJob: BullJob,
  err: unknown
): Extract<JobStatus, "failed" | "pending"> {
  if (err instanceof UnrecoverableError) return "failed";
  const max = bullJob.opts?.attempts ?? 1;
  const thisAttempt = (bullJob.attemptsMade ?? 0) + 1;
  return thisAttempt >= max ? "failed" : "pending";
}

/**
 * Whether a `failed` event ends the job (#1459 code review). BullMQ emits it
 * after `moveToFailed`, which has already counted the attempt, so
 * `attemptsMade` here includes it (the in-band catch, before it, adds 1).
 */
function failedEventIsFinal(bullJob: BullJob, err: unknown): boolean {
  if (err instanceof UnrecoverableError) return true;
  return (bullJob.attemptsMade ?? 0) >= (bullJob.opts?.attempts ?? 1);
}

/** How often, and how far apart, the worker tries to hold a job back. */
const HOLD_BACK_TRIES = 3;
const HOLD_BACK_RETRY_MS = 250;

/**
 * Send a job over its organization's cap back to the delayed set (#1459).
 * A failed move is retried: thrown, it would spend one of the job's
 * attempts on work that never ran. If Redis refuses every try, the job is
 * still ended as a deferral: BullMQ leaves it active, its lock lapses and
 * stall recovery re-delivers it to a fresh check, with no attempt spent.
 */
async function holdBack(bullJob: BullJob, token: string | undefined) {
  for (let tryNo = 1; tryNo <= HOLD_BACK_TRIES; tryNo++) {
    try {
      await bullJob.moveToDelayed(
        Date.now() + environment.JOB_ORG_DEFER_MS,
        token
      );
      return;
    } catch (err) {
      logger.warn(
        { jobId: bullJob.data?.jobId, err, tryNo },
        "Couldn't hold a job back for its organization's limit"
      );
      if (tryNo < HOLD_BACK_TRIES) {
        await new Promise((resolve) => setTimeout(resolve, HOLD_BACK_RETRY_MS));
      }
    }
  }
}

/**
 * The pipeline worker's concurrency. Capped at 2 to bound concurrent memory
 * pressure from streaming XLSX / CSV parsers (each holds an exceljs
 * sharedStrings cache for the duration of a workbook). Bulk work runs on its
 * own worker (#1459), so raising this is a parser-memory question only.
 */
const PIPELINE_WORKER_CONCURRENCY = 2;

/** Which queue a jobs worker consumes, and how many jobs it runs at once. */
interface JobsWorkerOptions {
  queueName: string;
  concurrency: number;
}

/**
 * Create a jobs worker. The API runs two (#1459): the pipeline worker on
 * `async-jobs` and the bulk worker on `bulk-jobs`. Both take the full
 * processor map, so either runs any job type it finds on its queue: a bulk
 * job queued on `async-jobs` before the split drains there.
 */
export const createJobsWorker = (
  processors: Record<string, JobProcessor>,
  { queueName, concurrency }: JobsWorkerOptions = {
    queueName: JOBS_QUEUE_NAME,
    concurrency: PIPELINE_WORKER_CONCURRENCY,
  }
): Worker => {
  const worker = new Worker(
    queueName,
    async (bullJob, token) => {
      const { jobId, type } = bullJob.data;
      const processor = processors[type];
      const JobEventsService = await getJobEventsService();

      // A row still `active` at the top of a NEW execution means a prior
      // execution set it active (JobEventsService stamps `startedAt` on the
      // `active` transition) and then died without any terminal or `pending`
      // transition — a BullMQ stall re-delivery (#464). A re-delivery neither
      // increments `attemptsMade` nor fires a `failed` event, so this is the
      // only place a lost execution is knowable. Fail-open: a failed read must
      // never sink a real execution, so a missing/unreadable row just skips
      // the diagnostic increment.
      //
      // The same read guards the other way (#852): a row already terminal
      // has nothing left to run. Its queue entry is stale — a cutover
      // rollback back onto the old Redis, a re-delivery after a cancel — and
      // running it would move a finished job back to `active` and repeat its
      // work (a second import, a transform applied twice).
      let lostExecutionsPatch: { lostExecutions?: number } = {};
      let terminalStatus: JobStatus | null = null;
      try {
        const DbService = await getDbService();
        const prior = await DbService.repository.jobs.findById(jobId);
        if (prior && TERMINAL_JOB_STATUSES.includes(prior.status)) {
          terminalStatus = prior.status;
        } else if (prior?.status === "active") {
          lostExecutionsPatch = { lostExecutions: prior.lostExecutions + 1 };
        }
      } catch (readErr) {
        logger.error(
          { jobId, err: readErr },
          "Lost-execution pre-read failed; proceeding without incrementing"
        );
      }
      if (terminalStatus) {
        logger.warn(
          { jobId, type, status: terminalStatus },
          "Skipping a queued job whose row is already terminal"
        );
        return { skipped: true, status: terminalStatus };
      }

      // #1459: the job starts only if its organization is under its cap of
      // running jobs for the job's cap key. Otherwise it goes back to
      // BullMQ's delayed set and is re-checked after JOB_ORG_DEFER_MS.
      // `DelayedError` is neither a failure nor a spent attempt, and it is
      // thrown before the `try`, so no failure path below sees a deferral.
      const admission = await JobEventsService.activateWithinOrgCap(jobId, {
        progress: 0,
        // #1444: every transform stores a per-batch count, and a retry starts
        // its batches over, so the previous attempt's count is cleared.
        progressDetail: null,
        // Explicit null CLEARS the previous attempt's message. Omitting the
        // key leaves it, which is how a retry came to read
        // `status=active, progress=88, error="Fetch failed: fetch failed"`
        // while it was running perfectly well (#441).
        error: null,
        errorDetails: null,
        // 1-based, so a first run reads 1. Nothing wrote this before, so
        // `jobs.attempts` sat at 0 through every retry in the evidence.
        // `attemptOffset` carries the attempts a re-dispatched row spent on
        // an earlier queue (#852), so the count keeps going across one.
        attempts:
          (Number(bullJob.data.attemptOffset) || 0) +
          (bullJob.attemptsMade ?? 0) +
          1,
        ...lostExecutionsPatch,
      });
      if (admission === "ended") {
        // Cancelled (or otherwise ended) since the read above: nothing to
        // run, and nothing re-queues it.
        logger.warn(
          { jobId, type },
          "Dropping a queued job whose row ended before it started"
        );
        return { skipped: true };
      }
      if (admission === "waiting") {
        await holdBack(bullJob, token);
        throw new DelayedError();
      }
      try {
        // #777: checked inside the try so the catch writes the row. Thrown
        // before it, nothing did: the row stayed `pending` and held its locks
        // until BullMQ dropped the failed entry (30 days) and the stranded-job
        // sweep reaped it. Only a deploy mismatch reaches here (the processor
        // map is exhaustive over JobType), and it stays retryable: mid-rollout
        // a retry can land on a new worker that has the processor.
        if (!processor) {
          throw new Error(`No processor registered for job type: ${type}`);
        }
        const result = await processor(bullJob);
        // #410: a batch job whose every item failed must not report
        // `completed`. Every item's work sits inside a per-item try/catch, so
        // reaching here only means the loop did not throw — a total provider
        // outage looked identical to complete success, which is how app-dev's
        // geocoding stayed broken with nobody noticing.
        //
        // The classifier reads the result's shape, so the all-or-nothing
        // job types are unaffected and a future batch type is covered without
        // registering anything here.
        const outcome = classifyBatchOutcome(result);
        const wrote = await terminalTransition(JobEventsService, type)(
          jobId,
          outcome,
          {
            progress: 100,
            // The result is persisted on BOTH outcomes: a failed batch's
            // `partialFailures` is the only record of WHY each row failed, and
            // the job-details view renders on the result's presence rather than
            // on status, so it survives.
            result: result as Record<string, unknown>,
            // Nothing threw, so there is no error to format — synthesize one, or
            // the job reads as failed with no stated reason.
            ...(outcome === "failed"
              ? { error: totalFailureMessage(result) }
              : {}),
          }
        );
        // Terminal hook: bulk_transform jobs notify their portal so
        // the chat-input lock can release + the assistant message
        // lands (#85 Phase 2 slice 3). Best-effort; we don't fail the
        // job if notification fails (the result is already persisted).
        if (type === "bulk_transform") {
          await runBulkTransformTerminalHook(
            jobId,
            bullJob.data as JobData<"bulk_transform">,
            result as JobTypeMap["bulk_transform"]["result"],
            // Classified, not hardcoded: the hook drives the portal's
            // chat-input lock release and the assistant message, so telling it
            // `completed` while the job row says `failed` would put the two
            // surfaces in disagreement. #1417: a guarded write that kept a
            // cancel (or a reap) reports the status the row kept.
            wrote ? outcome : await keptTerminalStatus(jobId, outcome)
          );
        }
        return result;
      } catch (thrown) {
        const message = jobErrorText(thrown);
        // #1458: a refusal's structured details, e.g. the files it names.
        // The attempt's opening transition cleared any earlier ones.
        const details = jobErrorDetails(thrown);
        const errorDetails = details ? { errorDetails: details } : {};
        const err = asFinal(thrown);
        const status = statusForFailedAttempt(bullJob, err);
        logger.error(
          {
            jobId,
            err,
            status,
            attempt: (bullJob.attemptsMade ?? 0) + 1,
            maxAttempts: bullJob.opts?.attempts ?? 1,
          },
          status === "failed"
            ? "Job failed — retry budget spent"
            : "Job attempt failed — retrying"
        );
        let wroteFailure = true;
        if (status === "failed") {
          wroteFailure = await terminalTransition(JobEventsService, type)(
            jobId,
            status,
            { error: message, ...errorDetails }
          );
        } else if (type === "bulk_transform") {
          // #1417: a retry doesn't reopen a cancelled transform: its row
          // stays cancelled, and the next attempt skips it as terminal.
          await JobEventsService.transitionUnlessCancelled(jobId, status, {
            error: message,
            ...errorDetails,
          });
        } else {
          await JobEventsService.transition(jobId, status, {
            error: message,
            ...errorDetails,
          });
        }
        // The hook releases the portal's chat-input lock and posts the
        // assistant message, so it is genuinely terminal-only — firing it on
        // an attempt that is about to retry would unlock the input mid-run.
        if (type === "bulk_transform" && status === "failed") {
          await runBulkTransformTerminalHook(
            jobId,
            bullJob.data as JobData<"bulk_transform">,
            null,
            wroteFailure ? "failed" : await keptTerminalStatus(jobId, "failed"),
            message
          );
        }
        throw err;
      }
    },
    {
      connection: redisConnection(),
      concurrency,
      // #1310: a sync job's backoff type (`SYNC_BACKOFF_TYPE`) is resolved
      // here, so a rate-limited sync retries when the upstream's
      // Retry-After says to. Built-in types never reach it.
      settings: { backoffStrategy: syncRetryBackoff },
    }
  );

  // #1459: one line per queue at boot, so an operator can see which queues
  // this process serves and with what concurrency.
  logger.info({ queue: queueName, concurrency }, "Jobs worker started");

  // Forward BullMQ progress events
  // #391: BullMQ emits `error` for connection loss and for operations
  // against jobs whose Redis keys vanished (a FLUSHALL mid-run). An
  // unhandled `error` event on an EventEmitter crashes the process — which
  // is how a Redis loss used to take the whole API down WITH the very
  // executions it stranded, leaving nothing alive to reconcile them.
  // Log and stay up; the reconciliation sweep repairs the rows.
  worker.on("error", (err) => {
    logger.warn({ err }, "Jobs worker error (staying up)");
  });

  // #458: connector-sync reports a structured `SyncProgressUpdate` object;
  // every other processor still passes a bare percent, which normalizes to
  // `{ percent }`. An update carrying neither field is dropped — BullMQ
  // progress is untyped, so a stray shape must not reach the service.
  worker.on("progress", async (bullJob, progress) => {
    const update =
      typeof progress === "number"
        ? { percent: progress }
        : (progress as SyncProgressUpdate | null);
    if (!update || (update.percent == null && update.processed == null)) {
      return;
    }
    const JobEventsService = await getJobEventsService();
    await JobEventsService.updateProgress(bullJob.data.jobId, update);
  });

  // A death that never reaches the in-band catch — process kill, container
  // suspend, BullMQ stall recovery — recorded nothing at all before this
  // (#441 defect 4). This handler is the only hook that still fires.
  //
  // It ALSO fires for every failure the catch already handled, so it must be
  // idempotent: read the row, and write only when the catch demonstrably did
  // not run. `pending` counts as "handled" — the catch chose it deliberately,
  // and stomping it with a vaguer message would undo the point of slice 2.
  worker.on("failed", async (job, err) => {
    const jobId = job?.data?.jobId;
    logger.error({ jobId, err }, "Job failed");
    if (!jobId) return;
    try {
      const DbService = await getDbService();
      const row = await DbService.repository.jobs.findById(jobId);
      if (!row) return;
      const final = failedEventIsFinal(job as BullJob, err);
      // A `pending` row with retry budget left is the catch's choice. On the
      // last attempt it means the attempt died before the catch (the
      // org-cap check failing, #1459): nothing will run the job again, so
      // it fails and releases its locks rather than waiting forever.
      const handled =
        TERMINAL_JOB_STATUSES.includes(row.status) ||
        (row.status === "pending" && !final);
      if (handled) return;

      const reason = jobErrorText(err);
      // A processor's own UnrecoverableError (#774) went through the catch
      // above and returned at `handled`, so the one that reaches here is
      // BullMQ's. A stall-limit exhaustion (UnrecoverableError) carries a specific,
      // self-explanatory reason ("job stalled more than allowable limit"), so
      // record it verbatim. Wrapping it produced the self-contradictory
      // "Attempt ended without recording a reason (job stalled more than
      // allowable limit)" (#468). A genuinely unexplained out-of-band death
      // (process kill with no useful err) keeps a factual, non-contradictory
      // frame instead of claiming no reason exists.
      const message =
        err instanceof UnrecoverableError
          ? reason
          : `Attempt ended out-of-band (${reason})`;
      const JobEventsService = await getJobEventsService();
      if (!final) {
        await JobEventsService.transition(jobId, "pending", { error: message });
        return;
      }
      // The same terminal write the catch makes, so a bulk transform keeps a
      // user's cancel, and its portal's chat input is released by the hook.
      const type = job!.data.type as JobType;
      const wrote = await terminalTransition(JobEventsService, type)(
        jobId,
        "failed",
        { error: message }
      );
      if (type === "bulk_transform" && wrote) {
        await runBulkTransformTerminalHook(
          jobId,
          job!.data as JobData<"bulk_transform">,
          null,
          "failed",
          message
        );
      }
    } catch (recordErr) {
      // Best-effort by construction: this runs after the attempt is already
      // lost, so failing here must not mask the original failure.
      logger.error(
        { jobId, err: recordErr },
        "Failed to record an out-of-band job death"
      );
    }
  });

  worker.on("completed", (job) => {
    logger.info({ jobId: job?.data?.jobId }, "Job completed");
  });

  return worker;
};
