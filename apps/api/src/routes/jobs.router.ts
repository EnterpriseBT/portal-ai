import { Router, Response, NextFunction } from "express";

import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "../services/db.service.js";
import { JobsService } from "../services/jobs.service.js";
import {
  JobListRequestQuerySchema,
  type JobGetResponsePayload,
  type JobListResponsePayload,
  type JobCancelResponsePayload,
  type JobListRequestQuery,
} from "@portalai/core/contracts";
import { and, Column, eq, inArray, or, sql, SQL } from "drizzle-orm";
import { jobs } from "../db/schema/index.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PermissionService } from "../services/permission.service.js";
import { JobPayloadRedactionService } from "../services/job-payload-redaction.service.js";
import { JobControlService } from "../services/job-control.service.js";
import { JobTargetService } from "../services/job-target.service.js";
import { ilikeContains } from "../utils/filter-sql.util.js";
import { invalidPayload } from "../utils/zod-issue.util.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "jobs" });

export const jobsRouter = Router();

// #756: keyed by the schema's `sortBy` enum, so every value the schema
// accepts has a column and nothing else reaches the lookup.
const SORTABLE_COLUMNS: Record<JobListRequestQuery["sortBy"], Column> = {
  created: jobs.created,
  status: jobs.status,
  type: jobs.type,
};

// #685: the generic POST /api/jobs was removed. It enqueued any job type,
// with arbitrary metadata, in the org named in the body and with no
// permission check. Every real job is enqueued by its own authorized route
// (sync, import, revalidate, commit, ...).

/**
 * @openapi
 * /api/jobs:
 *   get:
 *     tags:
 *       - Jobs
 *     summary: List jobs for the current organization
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/offsetParam'
 *       - $ref: '#/components/parameters/sortOrderParam'
 *       # The shared sortByParam component is deliberately NOT $ref'd here: it
 *       # declares a bare `type: string`, and this route's sortBy is restricted
 *       # to SORTABLE_COLUMNS. Declaring both was a duplicate-parameter spec
 *       # violation (#446).
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [created, status, type]
 *           default: created
 *         description: Field to sort by
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *         description: Comma-separated list of job statuses to filter by (pending, active, completed, failed, stalled, cancelled)
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *         description: Comma-separated list of job types to filter by (system_check, revalidation)
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive search on job type or error message
 *       - in: query
 *         name: mine
 *         schema:
 *           type: string
 *           enum: ["true"]
 *         description: Only the caller's own jobs, even for a caller who reads every job in the organization (#1083)
 *       - in: query
 *         name: include
 *         schema:
 *           type: string
 *         description: "Comma-separated. `target` adds each job's target: the connector or entity it ran on, named only when live and readable to the caller, otherwise null (#1083)"
 *     responses:
 *       200:
 *         description: Paginated list of jobs
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/JobListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (JOB_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
jobsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = JobListRequestQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.JOB_INVALID_QUERY,
          "Invalid job list query",
          parsedQuery.error
        )
      );
    }
    try {
      const query = parsedQuery.data;
      const filters: SQL[] = [
        eq(
          jobs.organizationId,
          req.application?.metadata.organizationId as string
        ),
      ];

      if (query.status) {
        const statuses = query.status
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (statuses.length === 1) {
          filters.push(eq(jobs.status, statuses[0] as never));
        } else if (statuses.length > 1) {
          filters.push(inArray(jobs.status, statuses as never[]));
        }
      }
      if (query.type) {
        const types = query.type
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        if (types.length === 1) {
          filters.push(eq(jobs.type, types[0] as never));
        } else if (types.length > 1) {
          filters.push(inArray(jobs.type, types as never[]));
        }
      }
      // #1083: only the caller's own jobs.
      if (query.mine === "true") {
        filters.push(eq(jobs.createdBy, req.application!.metadata.userId));
      }
      if (query.search) {
        filters.push(
          or(
            ilikeContains(sql`${jobs.type}::text`, query.search),
            ilikeContains(jobs.error, query.search)
          )!
        );
      }

      // #630: filter to the jobs the caller may `read`. Seeded members hold an
      // unconditional `read job`, so this is see-all (undefined) for them; a
      // custom role with a scoped or absent job read is filtered accordingly.
      const visibility = (
        await PermissionService.loadSet(req.application!.metadata)
      ).visibilityPredicate("job", {
        createdByCol: jobs.createdBy,
        idCol: jobs.id,
      });
      if (visibility) filters.push(visibility);

      const where = and(...filters);
      const column = SORTABLE_COLUMNS[query.sortBy];

      const [data, total] = await Promise.all([
        DbService.repository.jobs.findMany(where, {
          limit: query.limit,
          offset: query.offset,
          orderBy: { column, direction: query.sortOrder },
        }),
        DbService.repository.jobs.count(where),
      ]).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.JOB_FETCH_FAILED,
          error instanceof Error ? error.message : "Failed to list jobs"
        );
      });

      // #692: payloads are the creator's (and owner/admin's).
      const ctx = req.application!.metadata;
      const set = await PermissionService.loadSet(ctx);
      // #689: with the caller's capabilities (`delete` = cancel).
      const rows = data.map((job) => ({
        ...JobPayloadRedactionService.redact(ctx, set, job),
        capabilities: JobControlService.capabilities(ctx, set, job),
      }));
      const include = (query.include ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const result: JobListResponsePayload = {
        // #1083: after redaction, so a redacted job (scopes emptied) never
        // names its object.
        jobs: include.includes("target")
          ? await JobTargetService.attach(set, ctx, rows)
          : rows,
        total,
        limit: query.limit,
        offset: query.offset,
      };

      return HttpService.success<JobListResponsePayload>(res, result);
    } catch (error) {
      logger.error({ error }, "Failed to list jobs");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_FETCH_FAILED,
              error instanceof Error ? error.message : "Failed to list jobs"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/jobs/{id}:
 *   get:
 *     tags:
 *       - Jobs
 *     summary: Get a single job by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Job found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/JobGetResponse'
 *       404:
 *         description: Job not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
jobsRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      logger.info({ id }, "GET /api/jobs/:id called");

      const job = await JobsService.findById(id).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.JOB_FETCH_FAILED,
          error instanceof Error ? error.message : "Failed to fetch job"
        );
      });

      // #630: org-scope + per-object read (jobs are read-only in RBAC terms; a
      // seeded member reads all, a custom role may be scoped). An out-of-org or
      // unreadable job reads as absent (404) — closing a cross-tenant read gap.
      const ctx = req.application!.metadata;
      if (!job || job.organizationId !== ctx.organizationId) {
        return next(new ApiError(404, ApiCode.JOB_NOT_FOUND, "Job not found"));
      }
      if (
        !(await PermissionService.loadSet(ctx)).can("resource.read", {
          type: "job",
          id,
          createdBy: job.createdBy,
        })
      ) {
        return next(new ApiError(404, ApiCode.JOB_NOT_FOUND, "Job not found"));
      }

      // #692: payloads are the creator's (and owner/admin's). #689: with
      // the caller's capabilities (`delete` = cancel).
      const set = await PermissionService.loadSet(ctx);
      return HttpService.success<JobGetResponsePayload>(res, {
        job: {
          ...JobPayloadRedactionService.redact(ctx, set, job),
          capabilities: JobControlService.capabilities(ctx, set, job),
        },
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch job");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_FETCH_FAILED,
              error instanceof Error ? error.message : "Failed to fetch job"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/jobs/{id}/cancel:
 *   post:
 *     tags:
 *       - Jobs
 *     summary: Cancel a running or pending job
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Job cancelled
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/JobGetResponse'
 *       400:
 *         description: Job already in terminal state
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Job not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
jobsRouter.post(
  "/:id/cancel",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      logger.info({ id }, "POST /api/jobs/:id/cancel called");

      // #630: org-scope the cancel, then restrict it — cancel is a *mutation*
      // (the escape hatch), so a member may cancel only a job they triggered
      // (`createdBy === userId`); owner/admin (unconditional job control) may
      // cancel any. A member can read all org jobs but not cancel another's
      // (e.g. an admin's in-flight sync/import).
      const ctx = req.application!.metadata;
      const target = await JobsService.findById(id).catch(() => null);
      if (!target || target.organizationId !== ctx.organizationId) {
        return next(new ApiError(404, ApiCode.JOB_NOT_FOUND, "Job not found"));
      }
      if (
        !JobControlService.canControl(
          ctx,
          await PermissionService.loadSet(ctx),
          target
        )
      ) {
        return next(
          new ApiError(
            403,
            ApiCode.PERMISSION_DENIED,
            "You don't have permission to cancel this job."
          )
        );
      }

      const job = await JobsService.cancel(id).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.JOB_CANCEL_FAILED,
          error instanceof Error ? error.message : "Failed to cancel job"
        );
      });

      return HttpService.success<JobCancelResponsePayload>(res, { job });
    } catch (error) {
      logger.error({ error }, "Failed to cancel job");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_CANCEL_FAILED,
              error instanceof Error ? error.message : "Failed to cancel job"
            )
      );
    }
  }
);
