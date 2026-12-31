import { Queue } from "bullmq";

import { redisConnection } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "maintenance-queue" });

/**
 * Maintenance queue (#179 D5) — internal repeatable housekeeping jobs.
 *
 * Deliberately OFF the user-facing `jobs` table machinery: no jobs row,
 * no SSE, no entity locks. Operator visibility comes from the BullMQ
 * job state (each run's return value) + structured pino logs.
 */
export const MAINTENANCE_QUEUE_NAME = "maintenance";

/** Job name AND scheduler id for the daily ledger retention purge —
 *  one exported const shared by the processor, the boot registration,
 *  and the admin read. */
export const LEDGER_RETENTION_PURGE_JOB = "ledger-retention-purge";

/** Job name AND scheduler id for the daily soft-deleted `entity_records`
 *  retention purge (#442). Same one-const contract as the ledger purge. */
export const ENTITY_RECORD_RETENTION_PURGE_JOB =
  "entity-record-retention-purge";

/** Job name AND scheduler id for the daily message-block dissolve-coverage
 *  age purge (#542). Same one-const contract as the other purges. */
export const MESSAGE_DISSOLVE_RETENTION_PURGE_JOB =
  "message-dissolve-retention-purge";

/** Job name AND scheduler id for the daily security audit-log retention purge
 *  (#575). Same one-const contract as the other purges. */
export const AUDIT_LOG_RETENTION_PURGE_JOB = "audit-log-retention-purge";

/** Job name AND scheduler id for the daily orphan per-scope dissolve reap
 *  (#643). Same one-const contract as the other purges. */
export const DISSOLVE_SCOPE_RETENTION_PURGE_JOB =
  "dissolve-scope-retention-purge";

/** Job name AND scheduler id for the hourly wide-table trigram-index sweep
 *  (#649). Same one-const contract as the purges. */
export const WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB =
  "wide-table-search-index-sweep";

/** Job name AND scheduler id for the hourly sweep of whole-source transform
 *  staging tables whose job has ended (#1417). */
export const BULK_TRANSFORM_STAGING_SWEEP_JOB = "bulk-transform-staging-sweep";

let _maintenanceQueue: Queue | null = null;

/**
 * Lazily construct the maintenance queue. Same rationale as the jobs queue:
 * `new Queue()` eagerly opens an ioredis connection, so constructing at module
 * load turned an import into a live Redis socket and hung Jest via ioredis's
 * reconnect timer when no Redis was present (#220). Deferring to first use
 * keeps imports side-effect-free.
 */
export const getMaintenanceQueue = (): Queue => {
  if (!_maintenanceQueue) {
    _maintenanceQueue = new Queue(MAINTENANCE_QUEUE_NAME, {
      connection: redisConnection(),
      defaultJobOptions: {
        // Keep enough history for the admin read's "recent runs" without
        // unbounded Redis growth.
        removeOnComplete: { count: 30 },
        removeOnFail: { count: 30 },
      },
    });
    // #391: unhandled `error` events crash the process; log and stay up.
    _maintenanceQueue.on("error", (err) => {
      logger.warn({ err }, "Maintenance queue error (staying up)");
    });
  }
  return _maintenanceQueue;
};

/** Close the queue's Redis connection, but only if it was ever constructed. */
export const closeMaintenanceQueue = async (): Promise<void> => {
  if (_maintenanceQueue) {
    await _maintenanceQueue.close();
    _maintenanceQueue = null;
  }
};

/**
 * Register the repeatable maintenance schedulers. `upsertJobScheduler`
 * is idempotent by scheduler id, so multi-instance / repeated boots
 * never produce duplicate schedulers.
 */
export const registerMaintenanceSchedulers = async (): Promise<void> => {
  await getMaintenanceQueue().upsertJobScheduler(
    LEDGER_RETENTION_PURGE_JOB,
    { pattern: "0 4 * * *" }, // daily 04:00 UTC
    { name: LEDGER_RETENTION_PURGE_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    ENTITY_RECORD_RETENTION_PURGE_JOB,
    // Daily 04:30 UTC — half an hour after the ledger purge, so the two
    // never contend for the worker's single slot. This one can run for
    // minutes on a large backlog; the ledger purge is short.
    { pattern: "30 4 * * *" },
    { name: ENTITY_RECORD_RETENTION_PURGE_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    MESSAGE_DISSOLVE_RETENTION_PURGE_JOB,
    // Daily 05:00 UTC — after the entity-record purge, so the two never contend
    // for the worker's single slot.
    { pattern: "0 5 * * *" },
    { name: MESSAGE_DISSOLVE_RETENTION_PURGE_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    AUDIT_LOG_RETENTION_PURGE_JOB,
    // Daily 05:30 UTC — after the message-dissolve purge, so the two never
    // contend for the worker's single slot.
    { pattern: "30 5 * * *" },
    { name: AUDIT_LOG_RETENTION_PURGE_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    DISSOLVE_SCOPE_RETENTION_PURGE_JOB,
    // Daily 06:00 UTC — after the audit-log purge, so the two never contend
    // for the worker's single slot.
    { pattern: "0 6 * * *" },
    { name: DISSOLVE_SCOPE_RETENTION_PURGE_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB,
    // Hourly at :45, clear of the purges' :00/:30 starts. Hourly rather than
    // daily so existing tables gain their indexes within an hour of a deploy;
    // a converged run is three catalog reads. Each run also clears rows a
    // previous release left, until the retention purge has removed them
    // (#1470).
    { pattern: "45 * * * *" },
    { name: WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB }
  );
  await getMaintenanceQueue().upsertJobScheduler(
    BULK_TRANSFORM_STAGING_SWEEP_JOB,
    // Hourly at :15, clear of the purges' :00/:30 starts and the index
    // sweep's :45. A run with nothing to drop is one catalog read.
    { pattern: "15 * * * *" },
    { name: BULK_TRANSFORM_STAGING_SWEEP_JOB }
  );
};
