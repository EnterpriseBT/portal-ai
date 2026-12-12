/**
 * The org's AI model settings (#1179): which model each AI feature runs on.
 *
 * Mounted at `/organization/ai-models` ahead of the organization router, so
 * `ai-models` is never read as an organization id. Reads are open to every
 * member; a save needs `ai_model.write`.
 */

import { Router, Response, NextFunction } from "express";

import {
  OrganizationAiModelsPatchRequestBodySchema,
  type OrganizationAiModelsGetResponsePayload,
  type OrganizationAiModelsPatchResponsePayload,
} from "@portalai/core/contracts";

import { ApiCode } from "../constants/api-codes.constants.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { AiModelSelectionService } from "../services/ai-model-selection.service.js";
import { AuditService } from "../services/audit.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { PermissionService } from "../services/permission.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { createLogger } from "../utils/logger.util.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import type { Request } from "../types/request.js";

const logger = createLogger({ module: "organization-ai-models-router" });

export const organizationAiModelsRouter = Router();

const failed = (error: unknown, code: ApiCode, message: string): ApiError =>
  error instanceof ApiError ? error : new ApiError(500, code, message);

/**
 * @openapi
 * /api/organization/ai-models:
 *   get:
 *     tags:
 *       - Organization
 *     summary: The organization's AI model settings
 *     description: >-
 *       Every AI feature, in a fixed order, with the install's default model,
 *       the organization's saved choice (null when it follows the default),
 *       the model its next call will run on, why a saved choice isn't
 *       running when it isn't (`fallback`), and the models the plan offers.
 *       Open to every member of the organization.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The settings
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrganizationAiModelsGetResponse'
 *       500:
 *         description: Internal server error, including a plan that can't be resolved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
organizationAiModelsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organizationId } = req.application!.metadata;
      const payload = await AiModelSelectionService.describe(organizationId);
      return HttpService.success<OrganizationAiModelsGetResponsePayload>(
        res,
        payload
      );
    } catch (error) {
      logger.error({ error }, "Failed to read the AI model settings");
      return next(
        failed(
          error,
          ApiCode.ORGANIZATION_FETCH_FAILED,
          "Failed to read the AI model settings"
        )
      );
    }
  }
);

/**
 * @openapi
 * /api/organization/ai-models:
 *   patch:
 *     tags:
 *       - Organization
 *     summary: Change the organization's AI model settings
 *     description: >-
 *       Saves a model for one or more AI features; `null` returns a feature to
 *       the install's default, and so does saving the default itself.
 *       All-or-nothing: every feature named is checked before anything is
 *       saved, and the first refusal fails the request. Needs
 *       `ai_model.write`; moving a feature onto or off the organization's
 *       own provider account also needs `ai_credential.manage`, and each
 *       feature moved onto one is checked on its key first. Each feature
 *       whose saved value changes is recorded in the activity log as
 *       `ai_model.update`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/OrganizationAiModelsPatchRequest'
 *     responses:
 *       200:
 *         description: The settings after the save
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrganizationAiModelsGetResponse'
 *       400:
 *         description: >-
 *           A malformed body, including an org account without its
 *           credentialId (ORGANIZATION_AI_MODELS_INVALID_PAYLOAD), or a model
 *           the install doesn't offer for the feature on that account
 *           (AI_MODEL_NOT_AVAILABLE)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: >-
 *           The caller lacks ai_model.write, or ai_credential.manage for an
 *           own-account change (PERMISSION_DENIED); the plan doesn't include
 *           the model (AI_MODEL_NOT_IN_PLAN) or own accounts
 *           (AI_CREDENTIAL_NOT_ENTITLED); or the install doesn't allow the
 *           provider (AI_CREDENTIAL_PROVIDER_NOT_ALLOWED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No such provider account in the organization (AI_CREDENTIAL_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: The provider account's key was refused (AI_CREDENTIAL_TEST_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           A feature's model failed its check on the account's key
 *           (AI_CREDENTIAL_TEST_FAILED); `details.role` names it. Nothing is
 *           saved.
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
organizationAiModelsRouter.patch(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organizationId, userId } = req.application!.metadata;
      await PermissionService.check(
        req.application!.metadata,
        "ai_model.write"
      );

      const parsed = OrganizationAiModelsPatchRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_AI_MODELS_INVALID_PAYLOAD,
            "Invalid AI model settings payload",
            parsed.error
          )
        );
      }

      // #1181: moving a feature onto or off the org's own account also
      // spends or frees its provider account.
      if (
        await AiModelSelectionService.touchesOrgAccount(
          organizationId,
          parsed.data.selections
        )
      ) {
        await PermissionService.check(
          req.application!.metadata,
          "ai_credential.manage"
        );
      }

      const { payload, changes } = await AiModelSelectionService.update(
        organizationId,
        parsed.data.selections,
        userId
      );

      // Post-commit and fail-open: one entry per feature whose value changed.
      for (const change of changes) {
        void AuditService.record({
          ...auditContextFromRequest(req),
          action: "ai_model.update",
          targetType: "organization",
          targetId: organizationId,
          metadata: { role: change.role, from: change.from, to: change.to },
        });
      }

      return HttpService.success<OrganizationAiModelsPatchResponsePayload>(
        res,
        payload
      );
    } catch (error) {
      logger.error({ error }, "Failed to save the AI model settings");
      return next(
        failed(
          error,
          ApiCode.ORGANIZATION_AI_MODELS_UPDATE_FAILED,
          "Failed to save the AI model settings"
        )
      );
    }
  }
);
