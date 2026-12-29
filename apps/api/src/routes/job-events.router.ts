import { Router, Response, NextFunction } from "express";

import { createLogger } from "../utils/logger.util.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { JobsService } from "../services/jobs.service.js";
import { JobEventsService } from "../services/job-events.service.js";
import { SseUtil } from "../utils/sse.util.js";
import { sseAuth } from "../middleware/sse-auth.middleware.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PermissionService } from "../services/permission.service.js";
import { JobPayloadRedactionService } from "../services/job-payload-redaction.service.js";
import { JobModel } from "@portalai/core/models";
import type {
  JobSnapshotEvent,
  JobUpdateEvent,
} from "@portalai/core/contracts";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "job-events" });

/**
 * SSE router for job events — uses query-param auth instead of the
 * Authorization header. Mounted outside the protectedRouter so the
 * router-level jwtCheck does not reject the request before sseAuth runs.
 */
export const jobEventsRouter = Router();

/**
 * #1422: how long a stream holds for a cancelled transform's result. A cancel
 * marks the job `cancelled` at once, with no result; the job writes what it
 * did when it stops (at its next batch). Mutable for tests only.
 */
export const jobStreamTiming = { cancelledResultWaitMs: 60_000 };

/** A cancelled transform that ran and hasn't stored its result yet. */
function awaitsCancelledResult(row: {
  status: string;
  result: unknown;
  startedAt: number | null;
}): boolean {
  return (
    row.status === "cancelled" && row.result == null && row.startedAt != null
  );
}

/**
 * @openapi
 * /api/sse/jobs/{id}/events:
 *   get:
 *     tags:
 *       - Jobs
 *     summary: SSE stream for real-time job updates
 *     description: >
 *       Opens a Server-Sent Events stream. On connect, sends a "snapshot"
 *       event with the current job state. Subsequent "update" events are
 *       pushed as the job progresses. The stream closes when the job
 *       reaches a terminal state, except for a bulk transform cancelled
 *       while it ran: its event carries `resultPending: true` and the
 *       stream holds until a `cancelled` update brings the job's result
 *       (bounded; #1422). Auth via ?token=<jwt> query parameter.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *         description: JWT token for SSE authentication
 *     responses:
 *       200:
 *         description: SSE event stream
 *       401:
 *         description: Missing or invalid token
 *       404:
 *         description: Job not found, in another org, or not readable by the caller (#685)
 */
jobEventsRouter.get(
  "/:id/events",
  sseAuth,
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const jobId = req.params.id;

      const job = await JobsService.findById(jobId).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.JOB_FETCH_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to fetch job for event stream"
        );
      });

      // #685: the same rule as GET /api/jobs/:id. Another org's job, or one
      // the caller can't read, is absent (404).
      const caller = req.application!.metadata;
      const permissions = await PermissionService.loadSet(caller);
      const readable =
        job.organizationId === caller.organizationId &&
        permissions.can("resource.read", {
          type: "job",
          id: job.id,
          createdBy: job.createdBy,
        });
      if (!readable) {
        return next(new ApiError(404, ApiCode.JOB_NOT_FOUND, "Job not found"));
      }

      // #692: payloads are the creator's (and owner/admin's). Others get
      // the job's state: no result on the snapshot or updates, and no custom
      // payload events (e.g. bulk "batch" progress).
      const seePayload = JobPayloadRedactionService.canSeePayload(
        caller,
        permissions,
        job
      );

      const sse = new SseUtil(res);
      let cleaned = false;
      let unsubscribe: () => void = () => {};
      // One teardown for every exit: the client leaving (the response is
      // already closed) and a terminal state (end the stream).
      // #1422: a transform cancelled mid-run stores its result after the
      // cancel. Only a caller who may see the result waits for it.
      const holdsForResult = seePayload && job.type === "bulk_transform";
      let holdTimer: ReturnType<typeof setTimeout> | null = null;
      const teardown = (endStream: boolean) => {
        if (cleaned) return;
        cleaned = true;
        if (holdTimer) clearTimeout(holdTimer);
        unsubscribe();
        if (endStream) sse.end();
      };
      // Bounded: a job that died after the cancel never writes, and the
      // client closes on the final update, which carries no resultPending.
      const hold = (progress: number) => {
        if (holdTimer) return;
        holdTimer = setTimeout(() => {
          if (cleaned) return;
          sse.send("update", {
            jobId,
            status: "cancelled",
            progress,
            error: null,
            result: null,
            timestamp: Date.now(),
          } satisfies JobUpdateEvent);
          teardown(true);
        }, jobStreamTiming.cancelledResultWaitMs);
      };
      // A cancel's event carries no result. Re-read the row: the result may
      // already be stored, or the job never ran and none will come.
      const holdOrClose = async (event: JobUpdateEvent) => {
        const row = await JobsService.findById(jobId).catch(() => null);
        if (cleaned) return;
        if (row && row.status === "cancelled" && row.result != null) {
          sse.send("update", {
            ...event,
            result: row.result as Record<string, unknown>,
          });
          teardown(true);
        } else if (row && awaitsCancelledResult(row)) {
          sse.send("update", { ...event, resultPending: true });
          hold(event.progress);
        } else {
          sse.send("update", event);
          teardown(true);
        }
      };
      req.on("close", () => teardown(false));

      const deliver = (event: JobUpdateEvent) => {
        if (cleaned) return;
        // Custom event types (e.g. "recommendations") use a distinct SSE event name
        const customType = (event as Record<string, unknown>)._eventType as
          | string
          | undefined;
        const sseEventName = customType ? `job:${customType}` : "update";
        if (
          holdsForResult &&
          !customType &&
          event.status === "cancelled" &&
          event.result == null
        ) {
          // Already holding: a repeated cancel adds nothing.
          if (!holdTimer) void holdOrClose(event);
          return;
        }
        if (seePayload) {
          sse.send(sseEventName, event);
        } else if (!customType) {
          sse.send(sseEventName, { ...event, result: null });
        }
        // Close stream when job reaches terminal state
        if (JobModel.isTerminalStatus(event.status)) teardown(true);
      };

      // 1. Subscribe first, and wait (bounded) for Redis to acknowledge it
      //    (#886). Read the job before that, and a job finishing in between
      //    publishes its terminal event to nobody: the client gets a
      //    non-terminal snapshot and waits forever. Events arriving before
      //    the snapshot is sent are held, then flushed after it. Custom
      //    events are never persisted, so none can be dropped as "already in
      //    the snapshot"; a repeated update is harmless.
      const held: JobUpdateEvent[] = [];
      let snapshotSent = false;
      unsubscribe = await JobEventsService.subscribeReady(jobId, (event) => {
        if (snapshotSent) deliver(event);
        else held.push(event);
      });
      if (cleaned) {
        unsubscribe();
        return;
      }

      // 2. Snapshot from a read made after the subscription is live (recovery
      //    on reconnect, and the state a fast job already reached). Headers
      //    are out, so a failed re-read falls back to the authorizing read
      //    rather than throwing into a started stream.
      const current = await JobsService.findById(jobId).catch(() => job);
      const snapshot: JobSnapshotEvent = {
        jobId: current.id,
        status: current.status,
        progress: current.progress,
        progressDetail: current.progressDetail,
        error: current.error,
        errorDetails: current.errorDetails ?? null,
        result: seePayload
          ? (current.result as Record<string, unknown> | null)
          : null,
        startedAt: current.startedAt,
        completedAt: current.completedAt,
        waitingReason: current.waitingReason,
        attempts: current.attempts,
      };
      const awaiting = holdsForResult && awaitsCancelledResult(current);
      if (awaiting) snapshot.resultPending = true;
      sse.send("snapshot", snapshot);
      snapshotSent = true;
      if (awaiting) hold(current.progress);

      // 3. Flush what arrived while the snapshot was read, then close if the
      //    job had already finished (unless it holds for a cancelled
      //    transform's result, #1422).
      for (const event of held) deliver(event);
      if (JobModel.isTerminalStatus(current.status) && !awaiting) {
        teardown(true);
      }
    } catch (error) {
      logger.error({ error }, "Failed to open SSE stream");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_SUBSCRIBE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to open job event stream"
            )
      );
    }
  }
);
