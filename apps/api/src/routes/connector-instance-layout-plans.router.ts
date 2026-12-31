import { NextFunction, Response, Router } from "express";

import {
  CommitLayoutPlanRequestBodySchema,
  InterpretRequestBodySchema,
  PatchLayoutPlanBodySchema,
} from "@portalai/core/contracts";
import type {
  InterpretResponsePayload,
  LayoutPlanCommitEnqueuedResponse,
  LayoutPlanEditContextResponsePayload,
  LayoutPlanResponsePayload,
} from "@portalai/core/contracts";

import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { ConnectorInstanceAccessService } from "../services/connector-instance-access.service.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";
import { PermissionService } from "../services/permission.service.js";
import { ConnectorInstanceLayoutPlansService } from "../services/connector-instance-layout-plans.service.js";
import { JobLockService } from "../services/job-lock.service.js";
import { LayoutPlanDraftService } from "../services/layout-plan-draft.service.js";
import { LayoutPlanCommitService } from "../services/layout-plan-commit.service.js";
import { DbService } from "../services/db.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { createLogger } from "../utils/logger.util.js";
import { interpretFailure } from "../utils/interpret-error.util.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "connector-instance-layout-plans" });

export const connectorInstanceLayoutPlansRouter = Router();

/**
 * @openapi
 * /api/connector-instances/{connectorInstanceId}/layout-plan/interpret:
 *   post:
 *     tags:
 *       - Layout Plans
 *     summary: Interpret a workbook and persist a layout plan
 *     description: |
 *       Runs the spreadsheet-parsing module's `interpret()` against the
 *       submitted workbook and region hints. Persists the returned plan
 *       as the new current revision for this connector instance; supersedes
 *       any prior current plan in the same transaction.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: connectorInstanceId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/InterpretInput'
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: Interpretation completed and persisted
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 payload:
 *                   type: object
 *                   properties:
 *                     plan:
 *                       $ref: '#/components/schemas/LayoutPlan'
 *                     interpretationTrace:
 *                       type: [object, "null"]
 *       400:
 *         description: Invalid request body, or a region hint the interpreter can't use (`LAYOUT_PLAN_INTERPRET_FAILED` with `UNKNOWN_SHEET` / `UNSUPPORTED_LAYOUT_SHAPE` in the message)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       401:
 *         description: Missing or invalid bearer token
 *       404:
 *         description: Connector instance not found for this organization
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Interpret failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorInstanceLayoutPlansRouter.post(
  "/:connectorInstanceId/layout-plan/interpret",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { connectorInstanceId } = req.params;
      // #685: the caller must be able to write this instance (404 if
      // unreadable, 403 if not writeable). Org scope alone let a member
      // read, re-interpret or recommit another member's plan.
      const { instance } = await ConnectorInstanceAccessService.load(
        req.application!.metadata,
        connectorInstanceId,
        "write",
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND
      );
      // #1276: a plan can't change a connection whose type isn't offered.
      await ConnectorTypePolicy.assertInstanceActive(instance);
      const { organizationId, userId } = req.application!.metadata;

      const parsed = InterpretRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
            "Invalid interpret request body",
            parsed.error
          )
        );
      }

      const payload = await ConnectorInstanceLayoutPlansService.interpret(
        connectorInstanceId,
        organizationId,
        userId,
        parsed.data,
        await PermissionService.loadSet(req.application!.metadata)
      );

      logger.info(
        {
          connectorInstanceId,
          organizationId,
          regionCount: payload.plan.regions.length,
        },
        "Layout plan interpreted and persisted"
      );

      return HttpService.success<InterpretResponsePayload>(res, payload);
    } catch (error) {
      logger.error(
        {
          error,
          connectorInstanceId: req.params.connectorInstanceId,
        },
        "Layout plan interpret failed"
      );
      return next(error instanceof ApiError ? error : interpretFailure(error));
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{connectorInstanceId}/layout-plan:
 *   get:
 *     tags:
 *       - Layout Plans
 *     summary: Fetch the current layout plan
 *     description: |
 *       Returns the current (non-superseded, non-deleted) layout plan for the
 *       connector instance. `interpretationTrace` is stripped by default;
 *       pass `?include=interpretationTrace` to retrieve it.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: connectorInstanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: include
 *         required: false
 *         description: Comma-separated list of optional includes. Supports `interpretationTrace`.
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Current plan
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 payload:
 *                   type: object
 *                   properties:
 *                     plan:
 *                       $ref: '#/components/schemas/LayoutPlan'
 *                     interpretationTrace:
 *                       type: [object, "null"]
 *       404:
 *         description: No plan exists for this connector instance
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorInstanceLayoutPlansRouter.get(
  "/:connectorInstanceId/layout-plan",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { connectorInstanceId } = req.params;
      // #685: the caller must be able to read this instance (404 if
      // unreadable, 403 if not readable). Org scope alone let a member
      // read, re-interpret or recommit another member's plan.
      await ConnectorInstanceAccessService.load(
        req.application!.metadata,
        connectorInstanceId,
        "read",
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND
      );
      const { organizationId } = req.application!.metadata;

      const includeList =
        typeof req.query.include === "string"
          ? req.query.include
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const includeTrace = includeList.includes("interpretationTrace");

      const payload = await ConnectorInstanceLayoutPlansService.getCurrent(
        connectorInstanceId,
        organizationId,
        { includeTrace }
      );
      return HttpService.success<LayoutPlanResponsePayload>(res, payload);
    } catch (error) {
      logger.error(
        {
          error,
          connectorInstanceId: req.params.connectorInstanceId,
        },
        "Layout plan fetch failed"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.LAYOUT_PLAN_NOT_FOUND,
              error instanceof Error
                ? error.message
                : "Layout plan fetch failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{connectorInstanceId}/layout-plan/edit-context:
 *   get:
 *     tags:
 *       - Layout Plans
 *     summary: Bundle the data the edit-plan view needs at mount time
 *     description: |
 *       Returns the current layout plan, the connector definition slug, and
 *       a preview of the workbook in one round-trip. The frontend's edit view
 *       (`/connectors/:id/layout-plan/edit`) mounts the region editor against
 *       this payload directly, no extra fetches required.
 *
 *       When the workbook source can no longer be resolved (file-upload
 *       connector whose `file_uploads` rows have been cleaned, or a
 *       connector whose slug isn't in the edit-supported set), the response
 *       returns `editable: false` + `reason: { code, message }` instead of a
 *       preview — the view renders a notice and a link to the new-connector
 *       wizard.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: connectorInstanceId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Edit context bundle
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 payload:
 *                   type: object
 *                   properties:
 *                     planId:
 *                       type: string
 *                     plan:
 *                       $ref: '#/components/schemas/LayoutPlan'
 *                     connectorDefinitionSlug:
 *                       type: string
 *                     workbookPreview:
 *                       type: [object, "null"]
 *                     editable:
 *                       type: boolean
 *                     reason:
 *                       type: [object, "null"]
 *       404:
 *         description: |
 *           Either the connector instance is not visible to this organization
 *           (`LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND`) or no current plan
 *           exists for it (`LAYOUT_PLAN_NOT_FOUND`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorInstanceLayoutPlansRouter.get(
  "/:connectorInstanceId/layout-plan/edit-context",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { connectorInstanceId } = req.params;
      // #685: the caller must be able to read this instance (404 if
      // unreadable, 403 if not readable). Org scope alone let a member
      // read, re-interpret or recommit another member's plan.
      await ConnectorInstanceAccessService.load(
        req.application!.metadata,
        connectorInstanceId,
        "read",
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND
      );
      const { organizationId } = req.application!.metadata;

      const payload = await ConnectorInstanceLayoutPlansService.getEditContext(
        connectorInstanceId,
        organizationId
      );

      return HttpService.success<LayoutPlanEditContextResponsePayload>(
        res,
        payload
      );
    } catch (error) {
      logger.error(
        {
          error,
          connectorInstanceId: req.params.connectorInstanceId,
        },
        "Layout plan edit-context fetch failed"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.LAYOUT_PLAN_NOT_FOUND,
              error instanceof Error
                ? error.message
                : "Edit context fetch failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{connectorInstanceId}/layout-plan/{planId}:
 *   patch:
 *     tags:
 *       - Layout Plans
 *     summary: Patch a layout plan in place
 *     description: |
 *       Merges the partial body onto the stored plan and re-validates the
 *       merged result with `LayoutPlanSchema`. Rejects with 400 when the
 *       merged plan is invalid. No supersede — patch edits the same row.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: connectorInstanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: planId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: Plan patched
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 payload:
 *                   type: object
 *                   properties:
 *                     plan:
 *                       $ref: '#/components/schemas/LayoutPlan'
 *                     interpretationTrace:
 *                       type: [object, "null"]
 *       400:
 *         description: Merged plan failed schema validation
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Plan not found for this connector instance
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorInstanceLayoutPlansRouter.patch(
  "/:connectorInstanceId/layout-plan/:planId",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { connectorInstanceId, planId } = req.params;
      // #685: the caller must be able to write this instance (404 if
      // unreadable, 403 if not writeable). Org scope alone let a member
      // read, re-interpret or recommit another member's plan.
      const { instance } = await ConnectorInstanceAccessService.load(
        req.application!.metadata,
        connectorInstanceId,
        "write",
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND
      );
      // #1276: a plan can't change a connection whose type isn't offered.
      await ConnectorTypePolicy.assertInstanceActive(instance);
      const { organizationId, userId } = req.application!.metadata;

      const parsed = PatchLayoutPlanBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
            "Invalid patch body",
            parsed.error
          )
        );
      }

      const payload = await ConnectorInstanceLayoutPlansService.patch(
        connectorInstanceId,
        planId,
        organizationId,
        userId,
        parsed.data,
        await PermissionService.loadSet(req.application!.metadata)
      );
      return HttpService.success<LayoutPlanResponsePayload>(res, payload);
    } catch (error) {
      logger.error(
        {
          error,
          connectorInstanceId: req.params.connectorInstanceId,
          planId: req.params.planId,
        },
        "Layout plan patch failed"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
              error instanceof Error ? error.message : "Patch failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{connectorInstanceId}/layout-plan/{planId}/commit:
 *   post:
 *     tags:
 *       - Layout Plans
 *     summary: Commit a layout plan — replay + write records
 *     description: |
 *       Runs the spreadsheet-parsing module's `replay()` against the submitted
 *       workbook + the stored plan, gates on the resulting `DriftReport`, then
 *       materializes one `ConnectorEntity` per distinct `targetEntityDefinitionId`,
 *       reconciles `FieldMapping` rows (union across contributing regions,
 *       deduplicated by `ColumnDefinition`), and writes `entity_records` via
 *       `sourceId + checksum` upsert semantics.
 *
 *       Returns 409 with the `DriftReport` body when drift is identity-changing
 *       (`LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED`), at `blocker` severity
 *       (`LAYOUT_PLAN_DRIFT_BLOCKER`), or at `warn` severity with halt knobs
 *       (`LAYOUT_PLAN_DRIFT_HALT`). `info`/`none` severity commits cleanly.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: connectorInstanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: planId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: >
 *               Exactly one of `uploadSessionId` (file-upload) or
 *               `connectorInstanceId` (google-sheets, microsoft-excel).
 *             properties:
 *               uploadSessionId:
 *                 type: string
 *               connectorInstanceId:
 *                 type: string
 *               entityLabels:
 *                 type: object
 *                 additionalProperties:
 *                   type: string
 *                 description: >
 *                   #1480: the label each entity this commit creates gets, by
 *                   its key; each key must be one a region of the stored plan
 *                   targets. A target with no entry is created with its key
 *                   as its label, and an existing entity keeps its label.
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: Commit completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 payload:
 *                   $ref: '#/components/schemas/LayoutPlanCommitResult'
 *       400:
 *         description: >
 *           Invalid body, a workbook source (uploadSessionId /
 *           connectorInstanceId) that isn't this connector instance's own, or
 *           an `entityLabels` key no region of the plan targets
 *           (LAYOUT_PLAN_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Plan or connector instance not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: |
 *           Commit halted by one of:
 *           - `LAYOUT_PLAN_BLOCKER_WARNINGS` — plan has regions with
 *             blocker-severity warnings; `details.warnings` lists them.
 *           - `LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED` / `LAYOUT_PLAN_DRIFT_BLOCKER`
 *             / `LAYOUT_PLAN_DRIFT_HALT` — replay detected drift;
 *             `details.drift` carries the full `DriftReport`.
 *           - `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` — a region's
 *             entity key belongs to another connector in the organization;
 *             the message names it, and `details` carries `key`,
 *             `conflictingConnectorInstanceId` and
 *             `conflictingConnectorName` (#1480).
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiErrorResponse'
 *                 - type: object
 *                   properties:
 *                     details:
 *                       type: object
 *                       properties:
 *                         drift:
 *                           $ref: '#/components/schemas/DriftReport'
 *                         warnings:
 *                           type: array
 *                           items:
 *                             $ref: '#/components/schemas/Warning'
 */
connectorInstanceLayoutPlansRouter.post(
  "/:connectorInstanceId/layout-plan/:planId/commit",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { connectorInstanceId, planId } = req.params;
      // #685: the caller must be able to write this instance (404 if
      // unreadable, 403 if not writeable). Org scope alone let a member
      // read, re-interpret or recommit another member's plan.
      const { instance } = await ConnectorInstanceAccessService.load(
        req.application!.metadata,
        connectorInstanceId,
        "write",
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND
      );
      // #1276: a plan can't change a connection whose type isn't offered.
      await ConnectorTypePolicy.assertInstanceActive(instance);
      const { organizationId, userId } = req.application!.metadata;

      const parsed = CommitLayoutPlanRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
            "Invalid commit request body",
            parsed.error
          )
        );
      }

      const workbookSource = parsed.data.uploadSessionId
        ? {
            kind: "uploadSession" as const,
            uploadSessionId: parsed.data.uploadSessionId,
          }
        : {
            kind: "connectorInstance" as const,
            connectorInstanceId: parsed.data.connectorInstanceId!,
          };

      const prepared = await LayoutPlanDraftService.prepareRecommit(
        organizationId,
        userId,
        connectorInstanceId,
        planId,
        workbookSource,
        // #1480: labels for the entities this recommit creates; an existing
        // entity keeps its own.
        parsed.data.entityLabels
      );
      // #802: refuse up front, not as a failed job, when committing would
      // drop a field mapping a curated view uses. (The commit re-checks.)
      await DbService.transaction((tx) =>
        LayoutPlanCommitService.assertCommitKeepsViewMappings(
          prepared.plan,
          organizationId,
          connectorInstanceId,
          tx
        )
      );
      // #1480: a target key another connector's entity holds is refused here,
      // naming that connector, rather than as a failed job. This connector's
      // own keys are its to recommit.
      await LayoutPlanCommitService.assertTargetKeysAvailable(
        prepared.plan,
        organizationId,
        connectorInstanceId
      );
      // #769: refused while any job holds the connector or one of its
      // entities.
      const job = await JobLockService.enqueueExclusive(userId, {
        organizationId,
        type: "layout_plan_commit",
        metadata: prepared.metadata,
      });

      logger.info(
        {
          connectorInstanceId,
          planId,
          organizationId,
          jobId: job.id,
          event: "layout-plan.commit.enqueued",
        },
        "Layout plan recommit enqueued"
      );

      return HttpService.success<LayoutPlanCommitEnqueuedResponse>(
        res,
        {
          connectorInstanceId,
          planId,
          jobId: job.id,
          status: "pending",
        },
        202
      );
    } catch (error) {
      logger.error(
        {
          error,
          connectorInstanceId: req.params.connectorInstanceId,
          planId: req.params.planId,
        },
        "Layout plan recommit enqueue failed"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.LAYOUT_PLAN_COMMIT_FAILED,
              error instanceof Error ? error.message : "Commit failed"
            )
      );
    }
  }
);
