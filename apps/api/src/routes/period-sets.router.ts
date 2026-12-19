/**
 * Period sets (#1350): the organization's fiscal year and its own periods.
 *
 * Mounted at `/organization/period-sets` ahead of the organization router.
 * Any member reads; a write needs `org.write`. Audit entries are written
 * after commit, with the full definitions before and after, because an
 * edit moves the dates every result in the set's periods was computed over.
 */

import { Router, Response, NextFunction } from "express";

import {
  PeriodSetCreateRequestSchema,
  PeriodSetPeriodsQuerySchema,
  PeriodSetUpdateRequestSchema,
  type PeriodSetGetResponse,
  type PeriodSetListResponse,
  type PeriodSetPeriodsResponse,
} from "@portalai/core/contracts";
import type { PeriodSet } from "@portalai/core/models";

import { ApiCode } from "../constants/api-codes.constants.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { AuditService } from "../services/audit.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { PeriodSetService } from "../services/period-set.service.js";
import { PermissionService } from "../services/permission.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { createLogger } from "../utils/logger.util.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import type { Request } from "../types/request.js";

const logger = createLogger({ module: "period-sets-router" });

export const periodSetsRouter = Router();

const failed = (error: unknown, message: string): ApiError =>
  error instanceof ApiError
    ? error
    : new ApiError(500, ApiCode.PERIOD_SET_WRITE_FAILED, message);

/** Post-commit and fail-open, like every audit write. */
const audit = (
  req: Request,
  action: "period_set.create" | "period_set.update" | "period_set.delete",
  set: PeriodSet,
  change: { before?: PeriodSet | null; after?: PeriodSet | null }
) =>
  void AuditService.record({
    ...auditContextFromRequest(req),
    action,
    targetType: "period_set",
    targetId: set.id,
    metadata: {
      key: set.key,
      name: set.name,
      ...(change.before !== undefined && {
        before: change.before && {
          name: change.before.name,
          definition: change.before.definition,
          isFiscalYear: change.before.isFiscalYear,
        },
      }),
      ...(change.after !== undefined && {
        after: change.after && {
          name: change.after.name,
          definition: change.after.definition,
          isFiscalYear: change.after.isFiscalYear,
        },
      }),
    },
  });

/**
 * @openapi
 * /api/organization/period-sets:
 *   get:
 *     tags:
 *       - Organization
 *     summary: The organization's period sets
 *     description: >-
 *       The built-in calendar sets, the organization's own sets with their
 *       period count and date span, and the key of the set marked as the
 *       fiscal year (`calendar_year` when none is). Any member can read.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The period sets
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PeriodSetListResponse'
 */
periodSetsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organizationId } = req.application!.metadata;
      const payload = await PeriodSetService.list(organizationId);
      return HttpService.success<PeriodSetListResponse>(res, payload);
    } catch (error) {
      logger.error({ error }, "Failed to list period sets");
      return next(failed(error, "Failed to list the period sets"));
    }
  }
);

/**
 * @openapi
 * /api/organization/period-sets/{id}:
 *   get:
 *     tags:
 *       - Organization
 *     summary: One period set
 *     description: A period set's definition. Any member can read.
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
 *         description: The period set
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PeriodSetGetResponse'
 *       404:
 *         description: Not a set of the caller's organization (PERIOD_SET_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
periodSetsRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organizationId } = req.application!.metadata;
      const periodSet = await PeriodSetService.get(
        organizationId,
        req.params.id!
      );
      return HttpService.success<PeriodSetGetResponse>(res, { periodSet });
    } catch (error) {
      logger.error({ error }, "Failed to read a period set");
      return next(failed(error, "Failed to read the period set"));
    }
  }
);

/**
 * @openapi
 * /api/organization/period-sets/{id}/periods:
 *   get:
 *     tags:
 *       - Organization
 *     summary: A period set's dated periods
 *     description: >-
 *       The set's periods in start order, those overlapping `from`–`to`
 *       when given, at most 500; `truncated` says more overlap the window.
 *       Any member can read.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: The periods
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PeriodSetPeriodsResponse'
 *       400:
 *         description: A malformed date, or from after to (PERIOD_SET_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Not a set of the caller's organization (PERIOD_SET_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
periodSetsRouter.get(
  "/:id/periods",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organizationId } = req.application!.metadata;
      const parsed = PeriodSetPeriodsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PERIOD_SET_INVALID_QUERY,
            "Invalid periods query",
            parsed.error
          )
        );
      }
      const result = await PeriodSetService.periods(
        organizationId,
        req.params.id!,
        parsed.data
      );
      return HttpService.success<PeriodSetPeriodsResponse>(res, result);
    } catch (error) {
      logger.error({ error }, "Failed to read a period set's periods");
      return next(failed(error, "Failed to read the periods"));
    }
  }
);

/**
 * @openapi
 * /api/organization/period-sets:
 *   post:
 *     tags:
 *       - Organization
 *     summary: Add a period set
 *     description: >-
 *       Saves the set and generates its periods for fiscal years 1950–2149.
 *       Marking it as the fiscal year moves the mark from any other set and
 *       regenerates every set that follows the fiscal year. Needs
 *       `org.write`. Recorded in the activity log as `period_set.create`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PeriodSetCreateRequest'
 *     responses:
 *       201:
 *         description: The saved set
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PeriodSetGetResponse'
 *       400:
 *         description: >-
 *           PERIOD_SET_INVALID_PAYLOAD, PERIOD_SET_KEY_RESERVED,
 *           PERIOD_SET_LIMIT_REACHED, PERIOD_SET_PERIODS_OVERLAP (details
 *           name the pair) or PERIOD_SET_NOT_A_YEAR
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller lacks org.write (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >-
 *           PERIOD_SET_KEY_TAKEN, PERIOD_SET_NAME_TAKEN (another set or a
 *           built-in has the name), or PERIOD_SET_ANCHOR_MISMATCH naming the
 *           sets that can't follow the fiscal year
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
periodSetsRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PermissionService.check(metadata, "org.write");
      const parsed = PeriodSetCreateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PERIOD_SET_INVALID_PAYLOAD,
            "Invalid period set",
            parsed.error
          )
        );
      }
      const { periodSet } = await PeriodSetService.create(
        metadata.organizationId,
        metadata.userId,
        parsed.data
      );
      audit(req, "period_set.create", periodSet, { after: periodSet });
      return HttpService.success<PeriodSetGetResponse>(res, { periodSet }, 201);
    } catch (error) {
      logger.error({ error }, "Failed to add a period set");
      return next(failed(error, "Failed to add the period set"));
    }
  }
);

/**
 * @openapi
 * /api/organization/period-sets/{id}:
 *   patch:
 *     tags:
 *       - Organization
 *     summary: Edit a period set
 *     description: >-
 *       Renames the set, changes its definition, or marks or unmarks it as
 *       the fiscal year, regenerating its periods (and those of every set
 *       that follows the fiscal year, when that changed). The key can't
 *       change. Needs `org.write`. Recorded in the activity log as
 *       `period_set.update`, with the definition before and after.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PeriodSetUpdateRequest'
 *     responses:
 *       200:
 *         description: The edited set
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PeriodSetGetResponse'
 *       400:
 *         description: >-
 *           PERIOD_SET_INVALID_PAYLOAD (a `key` included),
 *           PERIOD_SET_PERIODS_OVERLAP or PERIOD_SET_NOT_A_YEAR
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller lacks org.write (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Not a set of the caller's organization (PERIOD_SET_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >-
 *           PERIOD_SET_NAME_TAKEN (another set or a built-in has the name), or
 *           PERIOD_SET_ANCHOR_MISMATCH naming the sets that can't follow the
 *           fiscal year
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
periodSetsRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PeriodSetService.get(metadata.organizationId, req.params.id!);
      await PermissionService.check(metadata, "org.write");
      const parsed = PeriodSetUpdateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PERIOD_SET_INVALID_PAYLOAD,
            "Invalid period set",
            parsed.error
          )
        );
      }
      const { periodSet, before } = await PeriodSetService.update(
        metadata.organizationId,
        metadata.userId,
        req.params.id!,
        parsed.data
      );
      audit(req, "period_set.update", periodSet, { before, after: periodSet });
      return HttpService.success<PeriodSetGetResponse>(res, { periodSet });
    } catch (error) {
      logger.error({ error }, "Failed to edit a period set");
      return next(failed(error, "Failed to edit the period set"));
    }
  }
);

/**
 * @openapi
 * /api/organization/period-sets/{id}:
 *   delete:
 *     tags:
 *       - Organization
 *     summary: Delete a period set
 *     description: >-
 *       Deletes the set and its periods. Refused while something uses it, or
 *       while other sets follow it as the fiscal year; with none following,
 *       the fiscal year falls back to the calendar year. Needs `org.write`.
 *       Recorded in the activity log as `period_set.delete`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       204:
 *         description: Deleted
 *       403:
 *         description: The caller lacks org.write (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Not a set of the caller's organization (PERIOD_SET_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >-
 *           PERIOD_SET_IN_USE; `details` is a PeriodSetInUseDetails naming
 *           what uses it that the caller can read and counting the rest
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
periodSetsRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PeriodSetService.get(metadata.organizationId, req.params.id!);
      const permissions = await PermissionService.loadSet(metadata);
      permissions.check("org.write");
      const removed = await PeriodSetService.remove(
        metadata.organizationId,
        req.params.id!,
        permissions
      );
      audit(req, "period_set.delete", removed, { before: removed });
      return res.status(204).send();
    } catch (error) {
      logger.error({ error }, "Failed to delete a period set");
      return next(failed(error, "Failed to delete the period set"));
    }
  }
);
