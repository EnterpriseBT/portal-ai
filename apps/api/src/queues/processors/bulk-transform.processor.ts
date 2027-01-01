import { UnrecoverableError } from "bullmq";

import type { TypedJobProcessor } from "../jobs.worker.js";
import {
  BulkTransformService,
  BulkTransformCancelledError,
  type MatchByEntry,
} from "../../services/bulk-transform.service.js";
import { isNumericKey } from "../../utils/numeric-key.util.js";
import { randomBytes } from "node:crypto";
import { parseTransformProjection } from "../../services/portal-sql-parse.util.js";
import {
  isJobCancelled,
  startCancelWatchdog,
} from "./compute-cancel-watchdog.util.js";
import { JobEventsService } from "../../services/job-events.service.js";
import { ToolService } from "../../services/tools.service.js";
import {
  CostGateService,
  resolveCallCost,
} from "../../services/cost-gate.service.js";
import { classifyBatchOutcome } from "@portalai/core/models";
import { ALL_TOOL_CAPABILITIES } from "@portalai/core/registries";
import { createLogger } from "../../utils/logger.util.js";
import {
  ApiCode,
  ApiCodeDefaultRecommendation,
} from "../../constants/api-codes.constants.js";
import {
  BATCH_ROW_PAYLOAD_LIMIT,
  BULK_TRANSFORM_CANCEL_POLL_MS,
} from "@portalai/core/constants";
import { dispatchBatch } from "./bulk-transform-tool.dispatcher.js";
import { shapeWritesForRecord } from "./bulk-transform-writes.util.js";
import { resolveJobActor } from "./job-actor.util.js";
import type {
  BulkTransformResult,
  BulkTransformWrite,
} from "@portalai/core/models";

const logger = createLogger({ module: "bulk-transform-processor" });

/**
 * Processor for `bulk_transform` jobs (#85, #99).
 *
 * Slice 4 (#99): per-batch flow ends with a write-fan-out across the
 * union of `writes[].targetConnectorEntityId`. One `upsertSuccesses`
 * call per unique target, each in its own transaction so a failing
 * target doesn't roll back the others (per-target failure isolation
 * per the spec). Per-record per-target write failures surface as
 * `partialFailures[]` entries tagged with `{ targetConnectorEntityId,
 * column }`.
 *
 * Tool-kind: `dispatchBatch` runs the tool against each source row →
 * `shapeWritesForRecord(writes, toolResult, sourceRow, null)` per
 * success → fan-out.
 *
 * SQL-kind: `runBatch` SELECTs the source rows with the agent's
 * projection applied → `shapeWritesForRecord(writes, null, sourceRow,
 * sqlAliasValues)` per row → fan-out.
 */
export const bulkTransformProcessor: TypedJobProcessor<
  "bulk_transform"
> = async (bullJob) => {
  const {
    jobId,
    sourceConnectorEntityId,
    targetConnectorEntityIds,
    expression,
    keyField,
    matchBy,
    batchSize,
  } = bullJob.data;
  // `organizationId` lives on the Job row metadata; threaded through
  // the BullMQ payload for SQL scoping. (`JobData` widens metadata to
  // a Record, so the field arrives as part of `bullJob.data`.)
  const organizationId = (bullJob.data as unknown as { organizationId: string })
    .organizationId;
  // Stamped into the entity_records audit columns on each batch insert, and
  // the charge's actor. A job enqueued before the tool forwarded userId acts
  // as its row's creator (#641), never a phantom system actor.
  const userId = await resolveJobActor(
    jobId,
    (bullJob.data as unknown as { userId?: string }).userId
  );
  // #641: records the job inserts carry the portal session that started it.
  const sourcePortalId =
    (bullJob.data as unknown as { portalId?: string }).portalId ?? null;

  logger.info(
    {
      jobId,
      sourceConnectorEntityId,
      targetConnectorEntityIds,
      expressionKind: expression.kind,
    },
    "bulk_transform started"
  );

  // #671: the job's source filter applies to both expression kinds. It used to
  // reach only the tool-kind loop, so an SQL-kind job processed every row.
  const whereSqlFragment = (
    bullJob.data as unknown as {
      sourceFilter?: { whereSqlFragment: string };
    }
  ).sourceFilter?.whereSqlFragment;

  let result: BulkTransformResult;
  // #1417: a whole-source job the user cancelled, in either phase, isn't
  // charged.
  let charge = true;
  // #1441: this pass's match tables carry its own token, so a stalled job's
  // second pass never drops or rebuilds the first's.
  const matchPass = matchBy ? randomBytes(4).toString("hex") : undefined;
  try {
    // #1441: the targets filled by a column are matched against a snapshot
    // taken here, before any batch; a failure fails the job with nothing
    // written, and a cancel stops it, uncharged. The tables go however the
    // job ends.
    if (matchBy && matchPass) {
      const watchdog = startCancelWatchdog(
        jobId,
        BULK_TRANSFORM_CANCEL_POLL_MS
      );
      try {
        await BulkTransformService.buildMatchTables({
          jobId,
          pass: matchPass,
          organizationId,
          matchBy,
          onBackendPid: (pid) => watchdog.setPid(pid),
          wasCancelled: () => watchdog.fired(),
        });
      } catch (err) {
        if (!(err instanceof BulkTransformCancelledError)) throw err;
        logger.info(
          { jobId },
          "bulk_transform cancelled while reading the records to match; nothing written"
        );
        return {
          recordsProcessed: 0,
          recordsFailed: 0,
          recordsSucceeded: 0,
          durationMs: 0,
        };
      } finally {
        watchdog.stop();
      }
    }
    if (expression.kind === "tool") {
      result = await runToolDispatchLoop(bullJob, {
        jobId,
        sourceConnectorEntityId,
        organizationId,
        toolRef: expression.ref,
        toolArgs: expression.args,
        writes: expression.writes,
        keyField,
        matchBy,
        matchPass,
        batchSize,
        whereSqlFragment,
        userId,
        sourcePortalId,
      });
    } else {
      const sqlOpts = {
        jobId,
        sourceConnectorEntityId,
        organizationId,
        expression: expression.value,
        writes: expression.writes,
        keyField,
        matchBy,
        matchPass,
        batchSize,
        userId,
        sourcePortalId,
        whereSqlFragment,
      };
      if (isWholeSource(expression.value)) {
        const run = await runWholeSourceLoop(bullJob, sqlOpts);
        result = run.result;
        charge = !run.cancelled;
      } else {
        result = await runSqlBatchLoop(bullJob, sqlOpts);
      }
    }
  } finally {
    if (matchPass) {
      await BulkTransformService.dropMatchTables(jobId, matchPass);
    }
  }

  // #1425: a run the worker will classify as failed (nothing written, some
  // writes refused) is free, like one that throws: the same rule decides the
  // status and the charge, so they can't disagree.
  if (!charge || classifyBatchOutcome(result) === "failed") return result;

  // #183: charge on JOB success. A failed job throws out of the loop above,
  // before this line, and is never charged (failed calls are free). The
  // transform_entity_records tool (resultKind "progress") defers its unit
  // charge to here — the cost-gate wrap does not commit on enqueue-return;
  // sync tools charge in the wrap. Cost class + units resolve from the tool's
  // capability so a registry change stays authoritative.
  await CostGateService.commitCharge({
    organizationId,
    costClass: ALL_TOOL_CAPABILITIES.transform_entity_records.costHint,
    units: await resolveCallCost("transform_entity_records", undefined, {
      organizationId,
    }),
    actor: { userId },
    // #179 ledger context. `job:<jobId>` is stable across processor
    // retries, so a retried success can never double-ledger. portalId
    // already rides the enqueue metadata (transform tool step 6).
    toolName: "transform_entity_records",
    toolCallId: `job:${jobId}`,
    stationId:
      (bullJob.data as unknown as { stationId?: string }).stationId ?? "",
    portalId:
      (bullJob.data as unknown as { portalId?: string }).portalId ?? null,
  });

  return result;
};

// ── Tool-kind branch ─────────────────────────────────────────────────

async function runToolDispatchLoop(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bullJob: any,
  opts: {
    jobId: string;
    sourceConnectorEntityId: string;
    organizationId: string;
    toolRef: string;
    toolArgs?: Record<string, unknown>;
    /** Agent-supplied write mapping (#99 slice 4). The processor fans
     *  out to every unique `targetConnectorEntityId` per batch. */
    writes: BulkTransformWrite[];
    keyField?: string;
    /** #1441: targets filled by one of their columns, and this pass's token
     *  naming their tables. */
    matchBy?: MatchByEntry[];
    matchPass?: string;
    batchSize: number;
    whereSqlFragment?: string;
    userId: string;
    sourcePortalId: string | null;
  }
): Promise<BulkTransformResult> {
  const startedAt = Date.now();
  // Both ids are persisted into the job metadata by
  // transform_entity_records.tool. A missing stationId was a
  // silent footgun: the worker would call lookupBulkDispatchable
  // with stationId="" and the org-toolpack scan would find no
  // attached packs → "not bulk-dispatchable", even though the
  // tool's pre-flight (with the real stationId) had just succeeded.
  // Fail fast if the metadata didn't carry it.
  const stationId = (bullJob.data as { stationId?: string }).stationId;
  // #777: neither this nor the lookup below can be fixed by a retry, and the
  // job holds its target and source entities while it retries.
  if (!stationId) {
    throw new UnrecoverableError(
      "bulk_transform job is missing `stationId` in metadata — re-enqueue from a current portal session."
    );
  }

  const lookup = await ToolService.lookupBulkDispatchable(
    opts.toolRef,
    opts.organizationId,
    stationId,
    opts.userId
  );
  if (!lookup) {
    // Null also covers a toolpack that isn't enabled on the station or that
    // the org's plan doesn't include, so the message names all three.
    throw new UnrecoverableError(
      `Tool '${opts.toolRef}' isn't available for bulk dispatch on this station: its toolpack isn't enabled here or included in the plan, or the tool isn't bulk-dispatchable`
    );
  }

  const totalRecords = await BulkTransformService.countSourceRows(
    opts.sourceConnectorEntityId,
    opts.organizationId,
    opts.whereSqlFragment
  );
  if (totalRecords === 0) {
    return {
      recordsProcessed: 0,
      recordsFailed: 0,
      // #410: 0 succeeded AND 0 failed classifies as `completed` — a source
      // matching no rows is not a broken job. Stated rather than omitted so
      // the field is never accidentally absent on a live path.
      recordsSucceeded: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  let recordsProcessed = 0;
  // #671: keyset cursor (the last entity_record_id read), not an OFFSET — a job
  // writing into its own source can make processed rows stop matching the
  // filter, and an OFFSET over the shrinking set skipped rows.
  let afterEntityRecordId: string | undefined;
  const partialFailures: NonNullable<BulkTransformResult["partialFailures"]> =
    [];
  const droppedAcc = new DroppedAccumulator();
  const writesAcc = new WritesAccumulator(opts);
  let recordsSkipped = 0;
  let recordsUnwritten = 0;
  let nulStrippedValues = 0;
  const maxIterations = Math.ceil(totalRecords / opts.batchSize) + 1;
  let iter = 0;

  while (recordsProcessed < totalRecords && iter < maxIterations) {
    iter += 1;
    if (await cancelRequested(bullJob, opts.jobId)) {
      logger.info(
        { jobId: opts.jobId, recordsProcessed, totalRecords },
        "bulk_transform (tool) cancel detected; exiting loop"
      );
      break;
    }

    const sourceBatch = await BulkTransformService.fetchSourceBatch({
      sourceConnectorEntityId: opts.sourceConnectorEntityId,
      organizationId: opts.organizationId,
      keyField: opts.keyField,
      batchSize: opts.batchSize,
      afterEntityRecordId,
      whereSqlFragment: opts.whereSqlFragment,
    });
    if (sourceBatch.length === 0) break;

    // #1443: when every write matches another entity's records by key, a
    // row with no key value can write nothing, so it fails here rather
    // than spending a tool call whose result would be thrown away.
    let toDispatch = sourceBatch;
    if (dedupesByKey(opts)) {
      const keyOf = (row: Record<string, unknown>) =>
        sourceKeyText(row[opts.keyField!]);
      const blankRows = sourceBatch.filter((row) => isBlankKey(keyOf(row)));
      if (blankRows.length > 0) {
        toDispatch = sourceBatch.filter((row) => !isBlankKey(keyOf(row)));
        partialFailures.push(
          ...(await missingKeyFailures({
            records: blankRows.map((row) => ({
              sourceKey: keyOf(row),
              recordId: String(row["entity_record_id"] ?? ""),
            })),
            targetIds: [
              ...new Set(opts.writes.map((w) => w.targetConnectorEntityId)),
            ],
            writes: opts.writes,
            organizationId: opts.organizationId,
          }))
        );
        recordsProcessed += blankRows.length;
        recordsUnwritten += blankRows.length;
      }
    }

    const dispatched = await dispatchBatch({
      toolMetadata: lookup.metadata,
      staticArgs: opts.toolArgs,
      keyField: opts.keyField,
      batch: toDispatch,
      toolExecutor: lookup.executor,
    });

    // Shape each success per writes[]; group by target; fan out to
    // upsertSuccesses (one call per target). Per-target failures
    // surface in `fanOut.failures` with sourceKey + target + column.
    const fanOut = await fanOutBatch({
      // #1418: each success carries its own row and record id, so two rows
      // sharing a key value keep their own data.
      records: dispatched.successes.map((s) => ({
        sourceKey: s.sourceKey,
        recordId: s.recordId,
        toolResult: s.value,
        sourceRow: s.sourceRow,
        sqlAliasValues: null,
      })),
      sourceConnectorEntityId: opts.sourceConnectorEntityId,
      writes: opts.writes,
      organizationId: opts.organizationId,
      jobId: opts.jobId,
      userId: opts.userId,
      sourcePortalId: opts.sourcePortalId,
      matchBy: opts.matchBy,
      matchPass: opts.matchPass,
    });
    droppedAcc.absorb(fanOut.droppedByTarget);
    writesAcc.absorb(fanOut.wrote);
    recordsSkipped += fanOut.skipped;
    recordsUnwritten += fanOut.unwritten;
    nulStrippedValues += dispatched.nulStrippedValues;

    recordsProcessed +=
      dispatched.successes.length + dispatched.failures.length;
    afterEntityRecordId = String(
      sourceBatch[sourceBatch.length - 1]!["entity_record_id"]
    );

    // #1425: a record whose dispatch failed wrote nothing; it never reaches
    // the fan-out, so it can't be counted twice there.
    recordsUnwritten += new Set(
      dispatched.failures.map((f, i) =>
        f.recordId === "<unknown>" ? `<unknown>:${i}` : f.recordId
      )
    ).size;
    for (const f of dispatched.failures) {
      partialFailures.push({
        sourceKey: f.sourceKey,
        error: {
          success: false,
          code: f.error.code,
          message: f.error.message,
          ...(f.error.recommendation
            ? { recommendation: f.error.recommendation }
            : {}),
        },
      });
    }
    for (const wf of fanOut.failures) partialFailures.push(wf);

    // SSE row payload — the union of per-target shaped values per
    // record so the live chart sees the multi-target writes.
    const sseRows = dispatched.successes.map((s) => {
      const shaped = shapeWritesForRecord(
        opts.writes,
        s.value,
        s.sourceRow,
        null
      );
      const merged: Record<string, unknown> = {};
      for (const cols of shaped.values()) {
        for (const [k, v] of Object.entries(cols)) merged[k] = v;
      }
      return merged;
    });
    const serializedRows = JSON.stringify(sseRows);
    const includeRows =
      serializedRows.length <= BATCH_ROW_PAYLOAD_LIMIT && sseRows.length > 0;

    // #1444: the batch event isn't stored, and the block subscribes after
    // the turn ends, so a stream opened mid-run reads the count from here.
    await reportProgress(opts.jobId, {
      processed: recordsProcessed,
      total: totalRecords,
    });
    await JobEventsService.publishCustomEvent(opts.jobId, "batch", {
      recordsProcessed,
      totalRecords,
      batchDurationMs: dispatched.batchDurationMs,
      failureCount: dispatched.failures.length + fanOut.failures.length,
      ...(includeRows ? { rows: sseRows } : {}),
    });

    if (sourceBatch.length < opts.batchSize) break;
  }

  return finalize({
    startedAt,
    recordsProcessed,
    partialFailures,
    droppedAcc,
    recordsSkipped,
    recordsUnwritten,
    writesByTarget: await writesAcc.toResult(opts.organizationId, opts.jobId),
    nulStrippedValues,
  });
}

/**
 * #1418: a page is deduped by key (last wins) only when every write targets
 * another entity by key. A write to the source entity fills each source
 * record by its own id, so it needs every row.
 */
function dedupesByKey(opts: {
  keyField?: string;
  sourceConnectorEntityId: string;
  writes: BulkTransformWrite[];
}): boolean {
  return (
    opts.keyField !== undefined &&
    opts.writes.every(
      (w) => w.targetConnectorEntityId !== opts.sourceConnectorEntityId
    )
  );
}

/**
 * Whether the job should stop before its next page: BullMQ failed it, or the
 * user cancelled it. #1417: a cancel can't remove a running BullMQ job, so it
 * shows only on the row; checking the queue alone let every loop write on.
 */
/**
 * Store a batch's count on the job (#1444). The count is advisory: a failed
 * write is logged, never thrown, so it can't fail a job whose batches
 * committed.
 */
async function reportProgress(
  jobId: string,
  update: { processed: number; total: number }
): Promise<void> {
  try {
    await JobEventsService.updateProgress(jobId, update);
  } catch (err) {
    logger.warn(
      { jobId, err },
      "bulk_transform: storing a batch's progress failed; the job continues"
    );
  }
}

async function cancelRequested(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bullJob: any,
  jobId: string
): Promise<boolean> {
  if ((await bullJob.getState()) === "failed") return true;
  return isJobCancelled(jobId);
}

/**
 * #1417: whether a SQL projection runs whole-source (any window function).
 * A projection the parse refuses goes down the paged path, whose run-time
 * re-check in `runBatch` refuses it with the real reason.
 */
function isWholeSource(expression: string): boolean {
  try {
    return parseTransformProjection(expression).wholeSource;
  } catch {
    return false;
  }
}

// ── SQL-kind branch ──────────────────────────────────────────────────

async function runSqlBatchLoop(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bullJob: any,
  opts: {
    jobId: string;
    sourceConnectorEntityId: string;
    organizationId: string;
    expression: string;
    writes: BulkTransformWrite[];
    keyField?: string;
    /** #1441: targets filled by one of their columns, and this pass's token
     *  naming their tables. */
    matchBy?: MatchByEntry[];
    matchPass?: string;
    batchSize: number;
    userId: string;
    sourcePortalId: string | null;
    whereSqlFragment?: string;
  }
): Promise<BulkTransformResult> {
  const startedAt = Date.now();

  const totalRecords = await BulkTransformService.countSourceRows(
    opts.sourceConnectorEntityId,
    opts.organizationId,
    opts.whereSqlFragment
  );
  if (totalRecords === 0) {
    return {
      recordsProcessed: 0,
      recordsFailed: 0,
      // #410: 0 succeeded AND 0 failed classifies as `completed` — a source
      // matching no rows is not a broken job. Stated rather than omitted so
      // the field is never accidentally absent on a live path.
      recordsSucceeded: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  let recordsProcessed = 0;
  // #671: keyset cursor (the last entity_record_id read), not an OFFSET — a job
  // writing into its own source can make processed rows stop matching the
  // filter, and an OFFSET over the shrinking set skipped rows.
  let afterEntityRecordId: string | undefined;
  const partialFailures: NonNullable<BulkTransformResult["partialFailures"]> =
    [];
  const droppedAcc = new DroppedAccumulator();
  const writesAcc = new WritesAccumulator(opts);
  let recordsSkipped = 0;
  let recordsUnwritten = 0;
  const maxIterations = Math.ceil(totalRecords / opts.batchSize) + 1;
  let iter = 0;

  while (recordsProcessed < totalRecords && iter < maxIterations) {
    iter += 1;

    if (await cancelRequested(bullJob, opts.jobId)) {
      logger.info(
        { jobId: opts.jobId, recordsProcessed, totalRecords },
        "bulk_transform cancel detected; exiting loop"
      );
      break;
    }

    const batchStart = Date.now();
    // runBatch (#99 slice 4) returns the projected rows; the actual
    // wide-table write happens below via the fan-out.
    const { rowsCommitted, rows, lastEntityRecordId } =
      await BulkTransformService.runBatch({
        sourceConnectorEntityId: opts.sourceConnectorEntityId,
        // Carried for back-compat; runBatch ignores it under the
        // SELECT-only contract.
        targetConnectorEntityId: opts.writes[0].targetConnectorEntityId,
        organizationId: opts.organizationId,
        expression: opts.expression,
        keyField: opts.keyField,
        dedupeByKey: dedupesByKey(opts),
        batchSize: opts.batchSize,
        afterEntityRecordId,
        jobId: opts.jobId,
        userId: opts.userId,
        whereSqlFragment: opts.whereSqlFragment,
      });
    const batchDurationMs = Date.now() - batchStart;
    if (rows.length === 0) break;

    const fanOut = await fanOutBatch({
      records: rows.map((row) => {
        const sourceRow =
          (row["__source_row"] as Record<string, unknown> | undefined) ?? {};
        // Strip the framing keys; the rest is the projection's aliases.
        const { __src_key, __source_row, __cursor, ...aliasValues } = row;
        return {
          sourceKey: sourceKeyText(row["__src_key"]),
          // #671's cursor column is the row's entity_record_id (#1418).
          recordId: String(row["__cursor"]),
          toolResult: null as unknown,
          sourceRow,
          sqlAliasValues: aliasValues as Record<string, unknown>,
        };
      }),
      sourceConnectorEntityId: opts.sourceConnectorEntityId,
      writes: opts.writes,
      organizationId: opts.organizationId,
      jobId: opts.jobId,
      userId: opts.userId,
      sourcePortalId: opts.sourcePortalId,
      matchBy: opts.matchBy,
      matchPass: opts.matchPass,
    });
    droppedAcc.absorb(fanOut.droppedByTarget);
    writesAcc.absorb(fanOut.wrote);
    recordsSkipped += fanOut.skipped;
    recordsUnwritten += fanOut.unwritten;

    recordsProcessed += rowsCommitted;
    afterEntityRecordId = lastEntityRecordId;

    for (const wf of fanOut.failures) partialFailures.push(wf);

    // SSE rows: just the projection aliases (drop the framing keys).
    const sseRows = rows.map((row) => {
      const { __src_key, __source_row, __cursor, ...aliasValues } = row;
      return aliasValues;
    });
    const serializedRows = JSON.stringify(sseRows);
    const includeRows =
      serializedRows.length <= BATCH_ROW_PAYLOAD_LIMIT && sseRows.length > 0;

    // #1444: the batch event isn't stored, and the block subscribes after
    // the turn ends, so a stream opened mid-run reads the count from here.
    await reportProgress(opts.jobId, {
      processed: recordsProcessed,
      total: totalRecords,
    });
    await JobEventsService.publishCustomEvent(opts.jobId, "batch", {
      recordsProcessed,
      totalRecords,
      batchDurationMs,
      failureCount: fanOut.failures.length,
      ...(includeRows ? { rows: sseRows } : {}),
    });

    // No short-batch exit here: runBatch dedupes by key, so a full page can
    // return fewer rows than batchSize. The next keyset read coming back empty
    // ends the loop.
  }

  return finalize({
    startedAt,
    recordsProcessed,
    partialFailures,
    droppedAcc,
    recordsSkipped,
    recordsUnwritten,
    writesByTarget: await writesAcc.toResult(opts.organizationId, opts.jobId),
  });
}

// ── Whole-source SQL branch (#1417) ──────────────────────────────────

/**
 * A projection with a window function: compute it once over every filtered
 * source row into the job's staging table, then write the staged rows page by
 * page through the same fan-out as the paged path. The compute is one
 * statement under its own time limit; a watchdog stops it when the job is
 * cancelled. The staging table is dropped however the job ends.
 */
async function runWholeSourceLoop(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bullJob: any,
  opts: Parameters<typeof runSqlBatchLoop>[1]
): Promise<{ result: BulkTransformResult; cancelled: boolean }> {
  const startedAt = Date.now();
  const totalRecords = await BulkTransformService.countSourceRows(
    opts.sourceConnectorEntityId,
    opts.organizationId,
    opts.whereSqlFragment
  );
  if (totalRecords === 0) {
    return {
      result: {
        recordsProcessed: 0,
        recordsFailed: 0,
        recordsSucceeded: 0,
        durationMs: Date.now() - startedAt,
      },
      cancelled: false,
    };
  }

  // A cancel that landed while the source was counted: don't start a compute
  // nobody wants.
  if (await cancelRequested(bullJob, opts.jobId)) {
    logger.info(
      { jobId: opts.jobId },
      "bulk_transform cancelled before computing; nothing written"
    );
    return {
      result: {
        recordsProcessed: 0,
        recordsFailed: 0,
        recordsSucceeded: 0,
        durationMs: Date.now() - startedAt,
      },
      cancelled: true,
    };
  }

  try {
    await JobEventsService.updateProgress(opts.jobId, {
      processed: 0,
      total: totalRecords,
      phase: "computing",
    });

    const watchdog = startCancelWatchdog(
      opts.jobId,
      BULK_TRANSFORM_CANCEL_POLL_MS
    );
    let staged: { stagedRows: number; computeMs: number };
    try {
      staged = await BulkTransformService.computeStaging({
        jobId: opts.jobId,
        sourceConnectorEntityId: opts.sourceConnectorEntityId,
        organizationId: opts.organizationId,
        expression: opts.expression,
        keyField: opts.keyField,
        dedupeByKey: dedupesByKey(opts),
        whereSqlFragment: opts.whereSqlFragment,
        onBackendPid: (pid) => watchdog.setPid(pid),
        wasCancelled: () => watchdog.fired(),
      });
    } catch (err) {
      if (err instanceof BulkTransformCancelledError) {
        logger.info(
          { jobId: opts.jobId },
          "bulk_transform cancelled while computing; nothing written"
        );
        return {
          result: {
            recordsProcessed: 0,
            recordsFailed: 0,
            recordsSucceeded: 0,
            durationMs: Date.now() - startedAt,
          },
          cancelled: true,
        };
      }
      throw err;
    } finally {
      watchdog.stop();
    }

    let recordsProcessed = 0;
    let afterEntityRecordId: string | undefined;
    const partialFailures: NonNullable<BulkTransformResult["partialFailures"]> =
      [];
    const droppedAcc = new DroppedAccumulator();
    const writesAcc = new WritesAccumulator(opts);
    let recordsSkipped = 0;
    let recordsUnwritten = 0;
    let cancelled = false;
    const maxIterations = Math.ceil(staged.stagedRows / opts.batchSize) + 1;
    let iter = 0;

    while (recordsProcessed < staged.stagedRows && iter < maxIterations) {
      iter += 1;
      if (await cancelRequested(bullJob, opts.jobId)) {
        logger.info(
          { jobId: opts.jobId, recordsProcessed },
          "bulk_transform cancel detected; exiting loop"
        );
        cancelled = true;
        break;
      }

      const batchStart = Date.now();
      const { rows, lastEntityRecordId } =
        await BulkTransformService.readStagedPage({
          jobId: opts.jobId,
          afterEntityRecordId,
          batchSize: opts.batchSize,
        });
      if (rows.length === 0) break;

      const fanOut = await fanOutBatch({
        records: rows.map((row) => {
          const sourceRow =
            (row["__source_row"] as Record<string, unknown> | undefined) ?? {};
          const { __src_key, __source_row, __cursor, ...aliasValues } = row;
          return {
            sourceKey: sourceKeyText(row["__src_key"]),
            recordId: String(row["__cursor"]),
            toolResult: null as unknown,
            sourceRow,
            sqlAliasValues: aliasValues as Record<string, unknown>,
          };
        }),
        sourceConnectorEntityId: opts.sourceConnectorEntityId,
        writes: opts.writes,
        organizationId: opts.organizationId,
        jobId: opts.jobId,
        userId: opts.userId,
        sourcePortalId: opts.sourcePortalId,
        matchBy: opts.matchBy,
        matchPass: opts.matchPass,
      });
      droppedAcc.absorb(fanOut.droppedByTarget);
      writesAcc.absorb(fanOut.wrote);
      recordsSkipped += fanOut.skipped;
      recordsUnwritten += fanOut.unwritten;
      recordsProcessed += rows.length;
      afterEntityRecordId = lastEntityRecordId;
      for (const wf of fanOut.failures) partialFailures.push(wf);

      await JobEventsService.updateProgress(opts.jobId, {
        processed: recordsProcessed,
        total: staged.stagedRows,
        phase: "writing",
      });
      const sseRows = rows.map((row) => {
        const { __src_key, __source_row, __cursor, ...aliasValues } = row;
        return aliasValues;
      });
      const serializedRows = JSON.stringify(sseRows);
      await JobEventsService.publishCustomEvent(opts.jobId, "batch", {
        recordsProcessed,
        totalRecords: staged.stagedRows,
        batchDurationMs: Date.now() - batchStart,
        failureCount: fanOut.failures.length,
        ...(serializedRows.length <= BATCH_ROW_PAYLOAD_LIMIT
          ? { rows: sseRows }
          : {}),
      });
    }

    const writesByTarget = await writesAcc.toResult(
      opts.organizationId,
      opts.jobId
    );
    return {
      result: {
        ...finalize({
          startedAt,
          recordsProcessed,
          partialFailures,
          droppedAcc,
          recordsSkipped,
          recordsUnwritten,
          writesByTarget,
        }),
        computeMs: staged.computeMs,
      },
      cancelled,
    };
  } finally {
    await BulkTransformService.dropStaging(opts.jobId);
  }
}

// ── Fan-out helper ──────────────────────────────────────────────────

/**
 * #1443: a projected `__src_key` as text. Postgres gives NULL for a record
 * with no key value, and `String(null)` would make it the key `"null"`.
 */
function sourceKeyText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * #1443: NULL, empty and whitespace-only keys match no record. JS's `\s`
 * (the set `trim` strips); the read's dedupe keeps every such key apart
 * (`dedupeGroupSql`), so each one is reported.
 */
function isBlankKey(sourceKey: string): boolean {
  return /^\s*$/.test(sourceKey);
}

/**
 * #1443: one `BULK_TRANSFORM_KEY_MISSING` failure per record and target. The
 * message names the record and the target, since the failures table shows
 * only the key (blank here), the code and the message.
 */
async function missingKeyFailures(args: {
  records: Array<{ sourceKey: string; recordId: string }>;
  targetIds: string[];
  writes: BulkTransformWrite[];
  organizationId: string;
}): Promise<NonNullable<BulkTransformResult["partialFailures"]>> {
  const labels = await BulkTransformService.targetLabels(
    args.organizationId,
    args.targetIds
  );
  const recommendation =
    ApiCodeDefaultRecommendation[ApiCode.BULK_TRANSFORM_KEY_MISSING];
  const failures: NonNullable<BulkTransformResult["partialFailures"]> = [];
  for (const targetId of args.targetIds) {
    const target = labels.get(targetId) ?? "the other entity";
    const column = args.writes.find(
      (w) => w.targetConnectorEntityId === targetId
    )?.column;
    for (const r of args.records) {
      failures.push({
        sourceKey: r.sourceKey,
        sourceRecordId: r.recordId,
        targetConnectorEntityId: targetId,
        ...(column !== undefined ? { column } : {}),
        error: {
          success: false,
          code: ApiCode.BULK_TRANSFORM_KEY_MISSING,
          message: `Record ${r.recordId} has no value in the column the transform matches by, so it matches no record in ${target}. Nothing was written to ${target} for it, and no record was added.`,
          ...(recommendation ? { recommendation } : {}),
        },
      });
    }
  }
  return failures;
}

/**
 * #1441: one failure per record whose key isn't a number, on a target filled
 * by a number column. Like `missingKeyFailures`, each names its record and
 * the target, since the failures table has nowhere else to show them.
 */
async function invalidKeyFailures(args: {
  records: Array<{ sourceKey: string; recordId: string }>;
  targetId: string;
  writes: BulkTransformWrite[];
  organizationId: string;
}): Promise<NonNullable<BulkTransformResult["partialFailures"]>> {
  const labels = await BulkTransformService.targetLabels(args.organizationId, [
    args.targetId,
  ]);
  const target = labels.get(args.targetId) ?? "the other entity";
  const recommendation =
    ApiCodeDefaultRecommendation[ApiCode.BULK_TRANSFORM_KEY_INVALID];
  const column = args.writes.find(
    (w) => w.targetConnectorEntityId === args.targetId
  )?.column;
  return args.records.map((r) => ({
    sourceKey: r.sourceKey,
    sourceRecordId: r.recordId,
    targetConnectorEntityId: args.targetId,
    ...(column !== undefined ? { column } : {}),
    error: {
      success: false,
      code: ApiCode.BULK_TRANSFORM_KEY_INVALID,
      message: `Record ${r.recordId} has a key that isn't a number, so it can't match the number column ${target}'s records are matched on. Nothing was written to ${target} for it.`,
      ...(recommendation ? { recommendation } : {}),
    },
  }));
}

interface FanOutRecord {
  sourceKey: string;
  /** #1418: the source record's entity_record_id. */
  recordId: string;
  toolResult: unknown;
  sourceRow: Record<string, unknown>;
  sqlAliasValues: Record<string, unknown> | null;
}

interface FanOutResult {
  failures: NonNullable<BulkTransformResult["partialFailures"]>;
  droppedByTarget: Map<string, Set<string>>;
  /** #1418: source records deleted between the read and their write. */
  skipped: number;
  /** #1425: the batch's records not written to every target: failed on
   *  one, or skipped. Counted by record id, since a key can be shared. */
  unwritten: number;
  /** #1422: a write succeeded on some target. The counts are read once the
   *  job ends. */
  wrote: boolean;
}

/** #1422: the source entity is filled by record id; another, by key, or
 *  (#1441) by one of its own columns. */
type TargetMatch = "record" | "key" | "column";

/**
 * Per-batch fan-out: shape each record's `writes[]` into per-target
 * column maps, group by target, run one `upsertSuccesses` per target.
 * Each per-target call runs independently — a thrown target rolls
 * back only its own statement; sibling targets are unaffected.
 *
 * Per-target failures surface in `failures[]` (one entry per
 * source-key × failing-target pair) with `column` set to the first
 * write that targets that entity (good-enough attribution; the spec
 * notes a single-column attribution is sufficient).
 *
 * Dropped columns (defense-in-depth — wide-column disappeared between
 * pre-flight and execution) surface in `droppedByTarget` keyed by
 * target.
 */
async function fanOutBatch(args: {
  records: FanOutRecord[];
  /** #1418: writes to this entity fill the source records in place. */
  sourceConnectorEntityId: string;
  writes: BulkTransformWrite[];
  organizationId: string;
  jobId: string;
  userId: string;
  sourcePortalId: string | null;
  /** #1441: targets filled by one of their columns; never inserted into. */
  matchBy?: MatchByEntry[];
  matchPass?: string;
}): Promise<FanOutResult> {
  const plans = new Map(
    (args.matchBy ?? []).map((entry, index) => [
      entry.targetConnectorEntityId,
      { entry, index },
    ])
  );
  const perTarget = new Map<
    string,
    Array<{
      sourceKey: string;
      recordId: string;
      value: Record<string, unknown>;
    }>
  >();
  for (const record of args.records) {
    const shaped = shapeWritesForRecord(
      args.writes,
      record.toolResult,
      record.sourceRow,
      record.sqlAliasValues
    );
    for (const [targetId, columnValues] of shaped) {
      let bucket = perTarget.get(targetId);
      if (!bucket) {
        bucket = [];
        perTarget.set(targetId, bucket);
      }
      bucket.push({
        sourceKey: record.sourceKey,
        recordId: record.recordId,
        value: columnValues,
      });
    }
  }

  // First write per target — used to attribute per-target failures
  // back to a representative column name.
  const firstWriteColumnByTarget = new Map<string, string>();
  for (const w of args.writes) {
    if (!firstWriteColumnByTarget.has(w.targetConnectorEntityId)) {
      firstWriteColumnByTarget.set(w.targetConnectorEntityId, w.column);
    }
  }

  const failures: NonNullable<BulkTransformResult["partialFailures"]> = [];
  const droppedByTarget = new Map<string, Set<string>>();
  let skipped = 0;
  const unwrittenIds = new Set<string>();
  let wrote = false;

  for (const [targetId, shapedForTarget] of perTarget) {
    // #1443: a write to another entity matches its records by key, so a
    // record with no key value has nothing to fill and must add nothing.
    // It's a failure on this target; a write to its own record still runs.
    let successes = shapedForTarget;
    if (targetId !== args.sourceConnectorEntityId) {
      const blank = shapedForTarget.filter((s) => isBlankKey(s.sourceKey));
      if (blank.length > 0) {
        successes = shapedForTarget.filter((s) => !isBlankKey(s.sourceKey));
        for (const s of blank) unwrittenIds.add(s.recordId);
        failures.push(
          ...(await missingKeyFailures({
            records: blank,
            targetIds: [targetId],
            writes: args.writes,
            organizationId: args.organizationId,
          }))
        );
        if (successes.length === 0) continue;
      }
    }
    // #1441: a number column compares as numbers, so a key that isn't one
    // can match nothing; it fails here rather than failing the statement.
    const plan = plans.get(targetId);
    if (plan?.entry.pgType === "numeric") {
      const invalid = successes.filter((s) => !isNumericKey(s.sourceKey));
      if (invalid.length > 0) {
        successes = successes.filter((s) => isNumericKey(s.sourceKey));
        for (const s of invalid) unwrittenIds.add(s.recordId);
        failures.push(
          ...(await invalidKeyFailures({
            records: invalid,
            targetId,
            writes: args.writes,
            organizationId: args.organizationId,
          }))
        );
        if (successes.length === 0) continue;
      }
    }
    try {
      // #1418: the source entity is filled record by record; another target
      // is matched by key (and a key no record has is inserted).
      let droppedKeys: string[];
      if (targetId === args.sourceConnectorEntityId) {
        const filled = await BulkTransformService.updateInPlace({
          connectorEntityId: targetId,
          organizationId: args.organizationId,
          jobId: args.jobId,
          successes: successes.map((s) => ({
            recordId: s.recordId,
            value: s.value,
          })),
          userId: args.userId,
        });
        skipped += filled.rowsSkipped;
        for (const id of filled.skippedRecordIds) unwrittenIds.add(id);
        droppedKeys = filled.droppedKeys;
      } else if (plan) {
        // #1441: fills every record a key matches; a key matching none is
        // kept for the report, and isn't a failure.
        ({ droppedKeys } = await BulkTransformService.fillByColumn({
          targetConnectorEntityId: targetId,
          organizationId: args.organizationId,
          jobId: args.jobId,
          matchIndex: plan.index,
          pass: args.matchPass!,
          pgType: plan.entry.pgType,
          successes: successes.map((s) => ({
            sourceKey: s.sourceKey,
            value: s.value,
          })),
          userId: args.userId,
        }));
      } else {
        ({ droppedKeys } = await BulkTransformService.upsertSuccesses({
          targetConnectorEntityId: targetId,
          organizationId: args.organizationId,
          jobId: args.jobId,
          successes: successes.map((s) => ({
            sourceKey: s.sourceKey,
            value: s.value,
          })),
          userId: args.userId,
          sourcePortalId: args.sourcePortalId,
        }));
      }
      wrote = true;
      if (droppedKeys.length > 0) {
        let bucket = droppedByTarget.get(targetId);
        if (!bucket) {
          bucket = new Set();
          droppedByTarget.set(targetId, bucket);
        }
        for (const k of droppedKeys) bucket.add(k);
        logger.warn(
          {
            jobId: args.jobId,
            targetConnectorEntityId: targetId,
            droppedKeys,
          },
          "bulk_transform: upsert dropped keys despite pre-flight — investigate"
        );
      }
    } catch (err) {
      // Extract the underlying PG cause's message — drizzle wraps PG
      // errors as DrizzleQueryError whose `.message` is the full SQL
      // text + params dump (tens of KB). The `.cause` is the
      // PostgresError with the actual short reason (e.g. "invalid
      // input syntax for type numeric"). Persisting the wrapper's
      // message would bloat the jobs.result column by N × that size.
      const message = extractShortErrorMessage(err);
      // #540: log the error object (not `err.message`) so the PII-safe `err`
      // serializer sanitizes it — the DrizzleQueryError message is the full SQL
      // text + bound customer params. `message` (short, PG-code-prefixed) is
      // persisted to jobs.result below, which is the org's own error surface.
      logger.error(
        {
          jobId: args.jobId,
          targetConnectorEntityId: targetId,
          err,
        },
        "bulk_transform: per-target upsert failed; other targets in batch unaffected"
      );
      const column = firstWriteColumnByTarget.get(targetId);
      for (const s of successes) {
        unwrittenIds.add(s.recordId);
        failures.push({
          sourceKey: s.sourceKey,
          targetConnectorEntityId: targetId,
          ...(column !== undefined ? { column } : {}),
          error: {
            success: false,
            code: "BULK_TRANSFORM_TARGET_UPSERT_FAILED",
            message,
          },
        });
      }
    }
  }

  return {
    failures,
    droppedByTarget,
    skipped,
    unwritten: unwrittenIds.size,
    wrote,
  };
}

// ── Error-message helpers ───────────────────────────────────────────

/**
 * Extract a short, jobs.result-friendly message from a thrown error.
 * Drizzle-orm wraps Postgres failures in `DrizzleQueryError` whose
 * `.message` is the full SQL + params dump (often tens of KB).
 * Persisting that per failure × thousands of records would balloon
 * the jobs.result jsonb column. The PG cause's own message — plus
 * its code prefix — is the short, actionable form.
 */
function extractShortErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const code = (cause as { code?: string }).code;
    return code ? `${code}: ${cause.message}` : cause.message;
  }
  return err.message;
}

/**
 * Per-job cap on `partialFailures[]` entries. A pathological run
 * where every record fails (e.g. a column-type mismatch) would
 * otherwise produce one entry per source row — N entries times the
 * per-entry overhead bloats the result row. Capping at 100 keeps
 * the job detail page scrollable and the result row bounded; the
 * `partialFailuresOmitted` field carries the dropped count.
 */
const MAX_PARTIAL_FAILURES = 100;

// ── Result finalization ─────────────────────────────────────────────

class DroppedAccumulator {
  private byTarget = new Map<string, Set<string>>();

  absorb(batch: Map<string, Set<string>>): void {
    for (const [targetId, cols] of batch) {
      let bucket = this.byTarget.get(targetId);
      if (!bucket) {
        bucket = new Set();
        this.byTarget.set(targetId, bucket);
      }
      for (const c of cols) bucket.add(c);
    }
  }

  toResult(): {
    droppedByTarget?: NonNullable<BulkTransformResult["droppedByTarget"]>;
    droppedRecords?: number;
  } {
    if (this.byTarget.size === 0) return {};
    const entries = Array.from(this.byTarget.entries())
      .map(([targetConnectorEntityId, cols]) => ({
        targetConnectorEntityId,
        droppedColumns: Array.from(cols).sort(),
      }))
      .sort((a, b) =>
        a.targetConnectorEntityId.localeCompare(b.targetConnectorEntityId)
      );
    // recordsDropped count: best-effort sum of column-drop occurrences.
    // The number isn't load-bearing — the agent reads `droppedByTarget`
    // for the actionable list.
    const droppedRecords = entries.reduce(
      (acc, e) => acc + e.droppedColumns.length,
      0
    );
    return { droppedByTarget: entries, droppedRecords };
  }
}

/**
 * #1422: a job's targets, and how each is matched. Once a write lands on one
 * of them, all are reported: a target whose every write failed shows zero, or
 * its sibling's writes would read as the whole job's (#1489). When the job
 * ends it reads each target's filled and added counts from the records
 * (`targetWriteCounts`) and their labels, once. Both are reporting only: if
 * the counts can't be read the field is left out, and a label that can't be
 * read falls back to the target's id, rather than failing a job whose writes
 * landed.
 */
class WritesAccumulator {
  private readonly byTarget: Map<string, TargetMatch>;
  /** #1441: the job's `matchBy`, whose index names each target's tables. */
  private readonly matchBy: MatchByEntry[];
  private readonly matchPass?: string;
  private wrote = false;

  constructor(job: {
    sourceConnectorEntityId: string;
    writes: BulkTransformWrite[];
    matchBy?: MatchByEntry[];
    matchPass?: string;
  }) {
    this.matchBy = job.matchBy ?? [];
    this.matchPass = job.matchPass;
    const byColumn = new Set(
      this.matchBy.map((m) => m.targetConnectorEntityId)
    );
    this.byTarget = new Map(
      job.writes.map(({ targetConnectorEntityId: id }) => [
        id,
        id === job.sourceConnectorEntityId
          ? "record"
          : byColumn.has(id)
            ? "column"
            : "key",
      ])
    );
  }

  absorb(wrote: boolean): void {
    this.wrote ||= wrote;
  }

  async toResult(
    organizationId: string,
    jobId: string
  ): Promise<BulkTransformResult["writesByTarget"]> {
    if (!this.wrote) return undefined;
    const ids = Array.from(this.byTarget.keys()).sort();
    let counts: Map<string, { filled: number; added: number }>;
    try {
      counts = await BulkTransformService.targetWriteCounts(
        organizationId,
        jobId,
        ids
      );
    } catch (err) {
      logger.warn(
        { jobId, err },
        "bulk_transform: target write counts unreadable; leaving them out"
      );
      return undefined;
    }
    let labels = new Map<string, string>();
    try {
      labels = await BulkTransformService.targetLabels(organizationId, ids);
    } catch (err) {
      logger.warn(
        { jobId, err },
        "bulk_transform: target labels unreadable; naming targets by id"
      );
    }
    const entries = ids.map((id) => ({
      targetConnectorEntityId: id,
      targetLabel: labels.get(id) ?? id,
      matchedBy: this.byTarget.get(id)!,
      recordsFilled: counts.get(id)?.filled ?? 0,
      recordsAdded: counts.get(id)?.added ?? 0,
    }));
    return Promise.all(
      entries.map(async (entry) => {
        if (entry.matchedBy !== "column") return entry;
        const index = this.matchBy.findIndex(
          (m) => m.targetConnectorEntityId === entry.targetConnectorEntityId
        );
        const column = {
          ...entry,
          // The wide column's name is `c_` and its field key.
          matchColumn: (this.matchBy[index]?.column ?? "").replace(/^c_/, ""),
        };
        try {
          const unmatched = await BulkTransformService.unmatchedSummary(
            jobId,
            index,
            this.matchPass!
          );
          return {
            ...column,
            keysUnmatched: unmatched.count,
            sampleUnmatchedKeys: unmatched.sample,
          };
        } catch (err) {
          logger.warn(
            { jobId, err },
            "bulk_transform: unmatched keys unreadable; leaving them out"
          );
          return column;
        }
      })
    );
  }
}

function finalize(args: {
  startedAt: number;
  recordsProcessed: number;
  partialFailures: NonNullable<BulkTransformResult["partialFailures"]>;
  droppedAcc: DroppedAccumulator;
  /** #805: tool-kind only; strings stripped of U+0000 by the dispatcher. */
  nulStrippedValues?: number;
  /** #1418: source records skipped because they were deleted mid-job. */
  recordsSkipped?: number;
  /** #1425: records not written to every target (failed or skipped). */
  recordsUnwritten?: number;
  /** #1422: each target's filled and added counts. */
  writesByTarget?: BulkTransformResult["writesByTarget"];
}): BulkTransformResult {
  const skipped = args.recordsSkipped ?? 0;
  const dropped = args.droppedAcc.toResult();
  // Cap partialFailures so a pathological run can't bloat the jobs
  // result row (and the job-details page) without bound. We keep
  // recordsFailed at the true total so the user still sees the
  // headline count; `partialFailuresOmitted` carries the dropped
  // tail count for the entries-array.
  const totalFailed = args.partialFailures.length;
  const partialFailures =
    totalFailed > MAX_PARTIAL_FAILURES
      ? args.partialFailures.slice(0, MAX_PARTIAL_FAILURES)
      : args.partialFailures;
  const partialFailuresOmitted =
    totalFailed > MAX_PARTIAL_FAILURES ? totalFailed - MAX_PARTIAL_FAILURES : 0;
  return {
    recordsProcessed: args.recordsProcessed,
    recordsFailed: totalFailed,
    // #410: the worker classifies the terminal status from this, never from
    // recordsProcessed. #1418: a skipped record was read and handled, but
    // nothing was written. #1425: neither was a record whose writes failed.
    // Every loop counts a record as processed once it's read, so a record
    // succeeded only when it's not among those it didn't write in full.
    recordsSucceeded: Math.max(
      0,
      args.recordsProcessed - (args.recordsUnwritten ?? skipped)
    ),
    durationMs: Date.now() - args.startedAt,
    ...(partialFailures.length > 0 ? { partialFailures } : {}),
    ...(partialFailuresOmitted > 0 ? { partialFailuresOmitted } : {}),
    ...dropped,
    ...(args.nulStrippedValues && args.nulStrippedValues > 0
      ? { nulStrippedValues: args.nulStrippedValues }
      : {}),
    ...(skipped > 0 ? { recordsSkipped: skipped } : {}),
    ...(args.writesByTarget ? { writesByTarget: args.writesByTarget } : {}),
  };
}
