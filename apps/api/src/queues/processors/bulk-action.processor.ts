import { UnrecoverableError } from "bullmq";

import {
  BulkActionMetadataSchema,
  BulkActionResultSchema,
  TERMINAL_JOB_STATUSES,
  type BulkActionMetadata,
  type BulkActionResult,
} from "@portalai/core/models";
import { parseBulkActionInput } from "@portalai/core/registries";

import type { TypedJobProcessor } from "../jobs.worker.js";
import { resolveJobPermissionContext } from "./job-actor.util.js";
import { DbService } from "../../services/db.service.js";
import { JobsService } from "../../services/jobs.service.js";
import { JobEventsService } from "../../services/job-events.service.js";
import { AuditService } from "../../services/audit.service.js";
import {
  BULK_ACTION_LOCK_NAMESPACE,
  SyncLockService,
} from "../../services/sync-lock.service.js";
import { BULK_TARGETS } from "../../services/bulk-action/targets.js";
import {
  BULK_ACTION_HANDLERS,
  type BatchApplied,
} from "../../services/bulk-action/handlers.js";
import type { DbClient } from "../../db/repositories/base.repository.js";
import { createLogger } from "../../utils/logger.util.js";

const logger = createLogger({ module: "bulk-action-processor" });

/** Records per batch: one transaction, one checkpoint. */
export const BULK_ACTION_BATCH_SIZE = 1_000;
/**
 * Members and invitations go one row per batch, so each row's change and its
 * checkpoint are one step: a retry never repeats a row it already changed
 * (a second revoke would read as "not found").
 */
export const BULK_ACTION_SEAT_BATCH_SIZE = 1;
/** How long a re-delivered pass waits for the pass that holds the job. */
export const BULK_ACTION_LOCK_WAIT_MS = 10 * 60_000;
/** Sample ids kept per skip reason. */
const SAMPLE_IDS = 50;

export const emptyBulkActionResult = (): BulkActionResult => ({
  recordsProcessed: 0,
  recordsSucceeded: 0,
  recordsFailed: 0,
  recordsSkipped: 0,
  recordsInvalid: 0,
  skippedByReason: [],
  cursor: null,
  complete: false,
});

/** Add one batch to the checkpoint: counts, skip reasons (sampled), cursor. */
export function mergeBatch(
  prev: BulkActionResult,
  applied: BatchApplied,
  batch: { size: number; cursor: string | null }
): BulkActionResult {
  const reasons = prev.skippedByReason.map((r) => ({
    ...r,
    sampleIds: [...r.sampleIds],
  }));
  for (const s of applied.skipped) {
    let reason = reasons.find((r) => r.code === s.code);
    if (!reason) {
      reason = { code: s.code, message: s.message, count: 0, sampleIds: [] };
      reasons.push(reason);
    }
    reason.count += 1;
    if (reason.sampleIds.length < SAMPLE_IDS) reason.sampleIds.push(s.id);
  }
  return {
    ...prev,
    recordsProcessed: prev.recordsProcessed + batch.size,
    recordsSucceeded: (prev.recordsSucceeded ?? 0) + applied.succeeded.length,
    recordsSkipped: prev.recordsSkipped + applied.skipped.length,
    recordsInvalid: prev.recordsInvalid + applied.invalid.length,
    skippedByReason: reasons,
    cursor: batch.cursor,
    complete: batch.cursor === null,
  };
}

const isCancelled = async (jobId: string) => {
  const row = await DbService.repository.jobs.findById(jobId);
  return !row || row.status === "cancelled";
};

/**
 * Processor for `bulk_action` jobs (#1304): applies one registered action to
 * a selection, batch by batch.
 *
 * - One pass at a time: a stall re-delivery waits on the job's advisory lock,
 *   then resumes from the checkpoint the first pass saved.
 * - Every batch re-reads the actor's permissions, fetches the next rows after
 *   the checkpoint's cursor, applies the action's handler, and saves the
 *   merged checkpoint (in the batch's transaction for records) with the
 *   cursor. A retry resumes exactly there; a failed attempt leaves the last
 *   checkpoint on the row, so "processed N before failing" is exact.
 * - A cancel stops it between batches; the job keeps its checkpoint.
 * - On completion, a record action writes one audit entry. Seat actions audit
 *   row by row through their own methods.
 */
export const bulkActionProcessor: TypedJobProcessor<"bulk_action"> = async (
  bullJob
) => {
  const jobId = (bullJob.data as { jobId?: string }).jobId ?? bullJob.id;
  if (!jobId) throw new UnrecoverableError("bulk_action job has no id");
  const parsed = BulkActionMetadataSchema.safeParse(bullJob.data);
  if (!parsed.success) {
    throw new UnrecoverableError(
      `bulk_action ${jobId}: invalid metadata: ${parsed.error.issues[0]?.message ?? "unknown"}`
    );
  }
  const meta = parsed.data;
  return SyncLockService.withAdvisoryLockWait(
    BULK_ACTION_LOCK_NAMESPACE,
    jobId,
    () => run(jobId, meta, (p) => bullJob.updateProgress(p)),
    { timeoutMs: BULK_ACTION_LOCK_WAIT_MS, lock: "the bulk action lock on job" }
  );
};

async function run(
  jobId: string,
  meta: BulkActionMetadata,
  updateProgress: (percent: number) => Promise<void>
): Promise<BulkActionResult> {
  const row = await DbService.repository.jobs.findById(jobId);
  if (!row) throw new UnrecoverableError(`bulk_action ${jobId}: job row gone`);
  const stored = BulkActionResultSchema.safeParse(row.result);
  let checkpoint = stored.success ? stored.data : emptyBulkActionResult();
  // Cancelled, or finished by an earlier pass: nothing left to do.
  if (TERMINAL_JOB_STATUSES.includes(row.status) || checkpoint.complete) {
    return checkpoint;
  }

  const input = parseBulkActionInput(meta.actionId, meta.input);
  if (!input.success) {
    throw new UnrecoverableError(`bulk_action ${jobId}: invalid input`);
  }
  const resolver = BULK_TARGETS[meta.target.kind];
  const handler = BULK_ACTION_HANDLERS[meta.actionId];
  const isRecord = meta.target.kind === "entity_record";
  const size = isRecord ? BULK_ACTION_BATCH_SIZE : BULK_ACTION_SEAT_BATCH_SIZE;
  const auditCtx = {
    sourceIp: null,
    userAgent: meta.portalId ? "portal-agent" : "bulk-action",
  };
  // A runaway guard, not a limit: a filter selection holds at most the rows
  // counted at the start (later rows are fenced out).
  const maxBatches = Math.ceil(Math.max(meta.expectedRows, 1) / size) * 2 + 10;

  try {
    for (let n = 0; ; n++) {
      if (n >= maxBatches) {
        throw new Error(
          `bulk_action ${jobId}: ran ${n} batches for ${meta.expectedRows} expected rows; stopping`
        );
      }
      if (await isCancelled(jobId)) {
        logger.info({ jobId, ...counts(checkpoint) }, "bulk_action cancelled");
        auditRecordAction(jobId, meta, checkpoint, "cancelled");
        return checkpoint;
      }
      const caller = await resolveJobPermissionContext(
        meta.userId,
        meta.organizationId
      );
      const batch = await resolver.nextBatch(
        caller,
        meta.target,
        meta.selection,
        meta.fenceCreatedAt,
        checkpoint.cursor,
        size
      );
      if (batch.ids.length === 0) {
        checkpoint = { ...checkpoint, cursor: null, complete: true };
        await JobsService.updateResult(jobId, checkpoint);
        break;
      }

      let saved = false;
      const save = async (tx: DbClient | undefined, applied: BatchApplied) => {
        const next = mergeBatch(checkpoint, applied, {
          size: batch.ids.length,
          cursor: batch.cursor,
        });
        await JobsService.updateResult(jobId, next, tx);
        checkpoint = next;
        saved = true;
      };
      const applied = await handler(
        { caller, jobId, auditCtx, checkpoint: save },
        meta.target,
        batch.ids,
        input.data as Record<string, unknown>
      );
      if (!saved) await save(undefined, applied);

      const percent =
        meta.expectedRows > 0
          ? Math.min(
              99,
              Math.round(
                (checkpoint.recordsProcessed / meta.expectedRows) * 100
              )
            )
          : 99;
      await updateProgress(percent);
      await JobEventsService.publishCustomEvent(jobId, "batch", {
        recordsProcessed: checkpoint.recordsProcessed,
        totalRecords: meta.expectedRows,
      }).catch(() => undefined);
      if (checkpoint.complete) break;
    }
  } catch (e) {
    auditRecordAction(jobId, meta, checkpoint, "interrupted");
    throw e;
  }
  auditRecordAction(jobId, meta, checkpoint, "completed");
  logger.info({ jobId, ...counts(checkpoint) }, "bulk_action completed");
  return checkpoint;
}

/**
 * One audit entry per record action (#1304), written however the run ends:
 * completed, cancelled, or interrupted by an error, since batches already
 * committed are changes either way. Seat actions audit row by row through
 * their own methods. An interrupted attempt that is retried writes again,
 * with the job id and the counts so far.
 */
function auditRecordAction(
  jobId: string,
  meta: BulkActionMetadata,
  checkpoint: BulkActionResult,
  outcome: "completed" | "cancelled" | "interrupted"
): void {
  if (meta.target.kind !== "entity_record") return;
  if (outcome !== "completed" && checkpoint.recordsProcessed === 0) return;
  void AuditService.record({
    organizationId: meta.organizationId,
    userId: meta.userId,
    action:
      meta.actionId === "entity_record.delete"
        ? "data.bulk_delete"
        : "data.bulk_update",
    targetType: "connector_entity",
    targetId: meta.target.connectorEntityId,
    sourceIp: null,
    userAgent: meta.portalId ? "portal-agent" : "bulk-action",
    metadata: {
      connectorEntityId: meta.target.connectorEntityId,
      jobId,
      actionId: meta.actionId,
      outcome,
      succeeded: checkpoint.recordsSucceeded,
      skipped: checkpoint.recordsSkipped,
      invalid: checkpoint.recordsInvalid,
    },
  });
}

const counts = (r: BulkActionResult) => ({
  processed: r.recordsProcessed,
  succeeded: r.recordsSucceeded,
  skipped: r.recordsSkipped,
  invalid: r.recordsInvalid,
});
