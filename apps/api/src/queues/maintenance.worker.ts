import { Worker } from "bullmq";

import { redisConnection } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";
import {
  ENTITY_RECORD_RETENTION_PURGE_JOB,
  LEDGER_RETENTION_PURGE_JOB,
  MESSAGE_DISSOLVE_RETENTION_PURGE_JOB,
  AUDIT_LOG_RETENTION_PURGE_JOB,
  DISSOLVE_SCOPE_RETENTION_PURGE_JOB,
  WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB,
  BULK_TRANSFORM_STAGING_SWEEP_JOB,
  MAINTENANCE_QUEUE_NAME,
} from "./maintenance.queue.js";
import { ledgerRetentionPurgeProcessor } from "./processors/ledger-retention-purge.processor.js";
import { entityRecordRetentionPurgeProcessor } from "./processors/entity-record-retention-purge.processor.js";
import { messageDissolveRetentionPurgeProcessor } from "./processors/message-dissolve-retention-purge.processor.js";
import { auditLogRetentionPurgeProcessor } from "./processors/audit-log-retention-purge.processor.js";
import { dissolveScopeRetentionPurgeProcessor } from "./processors/dissolve-scope-retention-purge.processor.js";
import { wideTableSearchIndexSweepProcessor } from "./processors/wide-table-search-index-sweep.processor.js";
import { bulkTransformStagingSweepProcessor } from "./processors/bulk-transform-staging-sweep.processor.js";

const logger = createLogger({ module: "maintenance-worker" });

/**
 * Dedicated tiny worker for the maintenance queue (#179 D5) —
 * deliberately NOT the jobs-table wrapper (no job row, no SSE, no
 * entity locks). The BullMQ return value is the run's summary.
 */
export const createMaintenanceWorker = (): Worker => {
  const worker = new Worker(
    MAINTENANCE_QUEUE_NAME,
    async (job) => {
      if (job.name === LEDGER_RETENTION_PURGE_JOB) {
        return ledgerRetentionPurgeProcessor();
      }
      if (job.name === ENTITY_RECORD_RETENTION_PURGE_JOB) {
        return entityRecordRetentionPurgeProcessor();
      }
      if (job.name === MESSAGE_DISSOLVE_RETENTION_PURGE_JOB) {
        return messageDissolveRetentionPurgeProcessor();
      }
      if (job.name === AUDIT_LOG_RETENTION_PURGE_JOB) {
        return auditLogRetentionPurgeProcessor();
      }
      if (job.name === DISSOLVE_SCOPE_RETENTION_PURGE_JOB) {
        return dissolveScopeRetentionPurgeProcessor();
      }
      if (job.name === WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB) {
        return wideTableSearchIndexSweepProcessor();
      }
      if (job.name === BULK_TRANSFORM_STAGING_SWEEP_JOB) {
        return bulkTransformStagingSweepProcessor();
      }
      throw new Error(`Unknown maintenance job: ${job.name}`);
    },
    {
      connection: redisConnection(),
      concurrency: 1,
    }
  );

  // #391: unhandled `error` events crash the process; log and stay up.
  worker.on("error", (err) => {
    logger.warn({ err }, "Maintenance worker error (staying up)");
  });

  worker.on("failed", (job, err) => {
    logger.error({ name: job?.name, err }, "Maintenance job failed");
  });
  worker.on("completed", (job) => {
    logger.info(
      { name: job.name, returnvalue: job.returnvalue },
      "Maintenance job completed"
    );
  });

  return worker;
};
