import { z } from "zod";

import { withCapabilities } from "./capabilities.contract.js";

import {
  JobProgressDetailSchema,
  JobSchema,
  JobStatusEnum,
  JobTypeEnum,
  JobWaitingReasonEnum,
} from "../models/job.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";

// --- Request Schemas ---

// #745: an unknown key is a 400 naming it, not silently dropped.
export const JobCreateRequestBodySchema = z
  .object({
    type: JobTypeEnum,
    organizationId: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type JobCreateRequestBody = z.infer<typeof JobCreateRequestBodySchema>;

export const JobListRequestQuerySchema = PaginationRequestQuerySchema.extend({
  sortBy: z.enum(["created", "status", "type"]).optional().default("created"),
  status: z.string().optional(),
  type: z.string().optional(),
  /**
   * #1083: only the caller's own jobs, even for a caller who reads every
   * job in the org (the dashboard's Needs attention). As portals' `mine`.
   */
  mine: z.literal("true").optional(),
  /** #1083: `target` names the object each job ran on. */
  include: z.string().optional(),
});

export type JobListRequestQuery = z.infer<typeof JobListRequestQuerySchema>;

// --- Response Schemas ---

/**
 * #1083: the object a job ran on, from its first lock scope: a connector
 * (sync, import, clear) or an entity (revalidation, geocode, transform).
 * Only when that object is live, in the caller's org and readable to them.
 */
export const JobTargetSchema = z.object({
  kind: z.enum(["connector_instance", "entity"]),
  id: z.string(),
  name: z.string(),
});

export type JobTarget = z.infer<typeof JobTargetSchema>;

export const JobListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #689: each row with the caller's capabilities (`delete` = cancel). */
    jobs: z.array(
      withCapabilities(
        JobSchema.extend({
          /** #1083: with `include=target`; null when there's none to name
           *  (no lock scope, or its object is gone or unreadable). */
          target: JobTargetSchema.nullable().optional(),
        })
      )
    ),
  });

export type JobListResponsePayload = z.infer<
  typeof JobListResponsePayloadSchema
>;

export const JobGetResponsePayloadSchema = z.object({
  /** #689: with the caller's capabilities (`delete` = cancel). */
  job: withCapabilities(JobSchema),
});

export type JobGetResponsePayload = z.infer<typeof JobGetResponsePayloadSchema>;

export const JobCreateResponsePayloadSchema = z.object({
  job: JobSchema,
});

export type JobCreateResponsePayload = z.infer<
  typeof JobCreateResponsePayloadSchema
>;

export const JobCancelResponsePayloadSchema = z.object({
  job: JobSchema,
});

export type JobCancelResponsePayload = z.infer<
  typeof JobCancelResponsePayloadSchema
>;

// --- SSE Event Schemas ---

/** Snapshot sent on SSE connect with the current persisted job state. */
export const JobSnapshotEventSchema = z.object({
  jobId: z.string(),
  status: JobStatusEnum,
  progress: z.number(),
  /** Structured progress (#458) — null for jobs that never reported one. */
  progressDetail: JobProgressDetailSchema.nullable(),
  error: z.string().nullable(),
  /** #1458: the structured details of the error that failed the job. */
  errorDetails: z.record(z.string(), z.unknown()).nullable().optional(),
  result: z.record(z.string(), z.unknown()).nullable(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
  /** #1422: a bulk transform cancelled while it ran writes its result when it
   *  stops, after the cancel. Set while the stream waits for that result: a
   *  client keeps listening until an event arrives without it. */
  resultPending: z.boolean().optional(),
  /** #1459: why a `pending` job hasn't started (`org_limit` while its
   *  organization runs its limit of jobs of its kind). Optional so a client
   *  reading an older server's snapshot still parses it. */
  waitingReason: JobWaitingReasonEnum.nullable().optional(),
  /** #1459: the attempt count, 1-based (0 before the first). Optional so a
   *  client reading an older server's snapshot still parses it. */
  attempts: z.number().optional(),
});

export type JobSnapshotEvent = z.infer<typeof JobSnapshotEventSchema>;

/** Live update event published via Redis Pub/Sub and forwarded over SSE. */
export const JobUpdateEventSchema = z.object({
  jobId: z.string(),
  status: JobStatusEnum,
  progress: z.number(),
  /** Structured progress (#458) — optional: custom events omit it. */
  progressDetail: JobProgressDetailSchema.nullable().optional(),
  error: z.string().nullable().optional(),
  /** #1458: the structured details of the error that failed the job. */
  errorDetails: z.record(z.string(), z.unknown()).nullable().optional(),
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  timestamp: z.number(),
  /** #1422: a bulk transform cancelled while it ran writes its result when it
   *  stops, after the cancel. Set while the stream waits for that result: a
   *  client keeps listening until an event arrives without it. */
  resultPending: z.boolean().optional(),
  /** #1459: set on the event that announces a job deferred under its
   *  organization's cap; omitted otherwise. */
  waitingReason: JobWaitingReasonEnum.nullable().optional(),
  /** #1459: set on the event of a transition that starts an attempt (its
   *  1-based count); omitted otherwise. */
  attempts: z.number().optional(),
});

export type JobUpdateEvent = z.infer<typeof JobUpdateEventSchema>;
