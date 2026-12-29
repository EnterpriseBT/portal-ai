import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  pgEnum,
} from "drizzle-orm/pg-core";
import { baseColumns } from "./base.columns.js";

export const jobStatusEnum = pgEnum("job_status", [
  "pending",
  "active",
  "completed",
  "failed",
  "stalled",
  "cancelled",
  "awaiting_confirmation",
]);

export const jobTypeEnum = pgEnum("job_type", [
  "system_check",
  "revalidation",
  "entity_record_clear",
  "connector_sync",
  "file_upload_parse",
  "layout_plan_commit",
  "bulk_transform",
  "bulk_geocode",
  "sql_query",
  "dissolve_precompute",
  "entity_data_delete",
  "bulk_action",
]);

/**
 * Jobs table.
 * Each row represents an async background job tracked by the system
 * and processed via BullMQ.
 */
export const jobs = pgTable(
  "jobs",
  {
    ...baseColumns,
    organizationId: text("organization_id").notNull(),
    type: jobTypeEnum("type").notNull(),
    status: jobStatusEnum("status").notNull().default("pending"),
    progress: integer("progress").notNull().default(0),
    // Structured progress (#458): cumulative records processed + the known
    // total (null = genuinely unknown). NULL for jobs that never report one.
    // `progress` stays the coarse percent; surfaces prefer this when present.
    progressDetail: jsonb("progress_detail").$type<{
      processed: number;
      total: number | null;
      /** #1417: a whole-source transform's phase. */
      phase?: "computing" | "writing";
    }>(),
    metadata: jsonb("metadata")
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    result: jsonb("result").$type<Record<string, unknown>>(),
    error: text("error"),
    // #1458: the structured details of the error that failed the job (e.g.
    // the files a parse refused), so a client needn't parse `error`.
    errorDetails: jsonb("error_details").$type<Record<string, unknown>>(),
    startedAt: bigint("started_at", { mode: "number" }),
    completedAt: bigint("completed_at", { mode: "number" }),
    bullJobId: text("bull_job_id"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    // Executions lost to process death and silently re-delivered by BullMQ
    // (#464). BullMQ does not increment `attempts` on a stall re-delivery, so a
    // job that ran twice would otherwise read `attempts: 1` with no other trace
    // an execution was redone. The resuming execution detects a still-`active`
    // row at its start and increments this.
    lostExecutions: integer("lost_executions").notNull().default(0),
    // The scopes this job locks while non-terminal (#769), as `lockScopeKey`
    // strings ("entity:<id>" / "instance:<id>"), written once at creation
    // from core's `jobLockScopes`. Lock checks overlap-match it.
    lockScopes: text("lock_scopes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // Why a `pending` job hasn't started (#1459): `org_limit` while the
    // worker defers it under its organization's per-key cap. Cleared when
    // the job starts. NULL otherwise, including a job no worker has picked
    // up yet. Text with a CHECK rather than a pgEnum, so a later value is a
    // constraint swap instead of an `ALTER TYPE … ADD VALUE`.
    waitingReason: text("waiting_reason", { enum: ["org_limit"] }),
  },
  (table) => [
    // Only live jobs lock, so only live rows are indexed.
    index("jobs_lock_scopes_live_idx")
      .using("gin", table.lockScopes)
      .where(sql`${table.status} NOT IN ('completed', 'failed', 'cancelled')`),
    // The worker counts an organization's running jobs under one cap key on
    // every activation (#1459). Only running rows are indexed, so the count
    // reads a handful of entries, not the organization's whole job history.
    index("jobs_org_type_active_idx")
      .on(table.organizationId, table.type)
      .where(sql`${table.status} = 'active'`),
    // The same count also takes the organization's older waiting jobs under
    // the key, so a freed slot goes to the one that has waited longest.
    index("jobs_org_type_waiting_idx")
      .on(table.organizationId, table.type, table.created)
      .where(
        sql`${table.status} = 'pending' AND ${table.waitingReason} IS NOT NULL`
      ),
    check(
      "jobs_waiting_reason_check",
      sql`${table.waitingReason} IN ('org_limit')`
    ),
  ]
);
