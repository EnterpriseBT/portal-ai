import type { Request } from "../types/request.js";
import { Router, Response, NextFunction } from "express";

import {
  BulkActionStartRequestSchema,
  type BulkActionStartResponse,
} from "@portalai/core/contracts";

import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { BulkActionService } from "../services/bulk-action/bulk-action.service.js";

const logger = createLogger({ module: "bulk-action-router" });

export const bulkActionRouter = Router();

/**
 * @openapi
 * /api/bulk-actions:
 *   post:
 *     tags: [Bulk Actions]
 *     summary: Start a bulk action over a selection of rows
 *     description: >
 *       Applies one registered action (delete or edit records; add or remove
 *       a member's role, remove members; revoke or resend invitations) to a
 *       selection: up to 500 ids, or, for records, every record matching the
 *       list's search and filter when the action starts. Asynchronous: returns
 *       202 with the `bulk_action` job to observe via
 *       `/api/sse/jobs/{id}/events`. The start is authorized as the
 *       single-row action is: records need write on the entity, members and
 *       invitations the action's permission. Each batch re-checks it; a row
 *       the single action would refuse is skipped and counted.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/BulkActionStartRequest' }
 *     responses:
 *       202:
 *         description: Job enqueued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 payload: { $ref: '#/components/schemas/BulkActionStartResponse' }
 *       400:
 *         description: >
 *           Invalid body or input (`BULK_ACTION_INVALID_PAYLOAD`), or a filter
 *           that doesn't decode (`ENTITY_RECORD_INVALID_FILTER`)
 *       403:
 *         description: Missing the permission the action needs (`PERMISSION_DENIED`)
 *       404:
 *         description: The entity isn't in the caller's organization or readable to them (`CONNECTOR_ENTITY_NOT_FOUND`)
 *       409:
 *         description: A running job holds the entity (`ENTITY_LOCKED_BY_JOB`)
 *       422:
 *         description: The entity's connector doesn't allow writes (`CONNECTOR_INSTANCE_WRITE_DISABLED`)
 */
bulkActionRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = BulkActionStartRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.BULK_ACTION_INVALID_PAYLOAD,
            "Invalid bulk action",
            parsed.error
          )
        );
      }
      const started = await BulkActionService.start(
        req.application!.metadata,
        parsed.data,
        { portalId: null }
      );
      logger.info(
        {
          jobId: started.jobId,
          actionId: parsed.data.actionId,
          expectedRows: started.expectedRows,
        },
        "Bulk action started"
      );
      return HttpService.success<BulkActionStartResponse>(res, started, 202);
    } catch (error) {
      if (!(error instanceof ApiError)) {
        logger.error({ error }, "Failed to start bulk action");
      }
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.BULK_ACTION_START_FAILED,
              "Failed to start bulk action"
            )
      );
    }
  }
);
