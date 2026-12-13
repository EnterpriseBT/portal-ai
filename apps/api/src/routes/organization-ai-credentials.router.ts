/**
 * The org's own AI provider accounts (#1181): saved credentials its AI
 * features can run on instead of the platform's account.
 *
 * Mounted at `/organization/ai-credentials` ahead of the organization
 * router. Every route needs `ai_credential.manage`. Secrets go in and never
 * come out: responses carry a masked hint, and audit entries name the
 * credential, never its key.
 */

import { Router, Response, NextFunction } from "express";

import {
  AiCredentialCreateBodySchema,
  AiCredentialReplaceBodySchema,
  type AiCredentialResponsePayload,
  type AiCredentialsListResponsePayload,
} from "@portalai/core/contracts";

import { ApiCode } from "../constants/api-codes.constants.js";
import type { AiCredentialRow } from "../db/repositories/organization-ai-credentials.repository.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { AiCredentialService } from "../services/ai-credential.service.js";
import { AuditService } from "../services/audit.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { PermissionService } from "../services/permission.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { createLogger } from "../utils/logger.util.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import type { Request } from "../types/request.js";

const logger = createLogger({ module: "organization-ai-credentials-router" });

export const organizationAiCredentialsRouter = Router();

const failed = (error: unknown, message: string): ApiError =>
  error instanceof ApiError
    ? error
    : new ApiError(500, ApiCode.AI_CREDENTIAL_WRITE_FAILED, message);

/** Post-commit and fail-open, like every audit write. */
const audit = (
  req: Request,
  action:
    | "ai_credential.create"
    | "ai_credential.replace"
    | "ai_credential.delete",
  credential: Pick<AiCredentialRow, "id" | "name" | "provider">
) =>
  void AuditService.record({
    ...auditContextFromRequest(req),
    action,
    targetType: "organization",
    targetId: req.application!.metadata.organizationId,
    metadata: {
      credentialId: credential.id,
      name: credential.name,
      provider: credential.provider,
    },
  });

/**
 * @openapi
 * /api/organization/ai-credentials:
 *   get:
 *     tags:
 *       - Organization
 *     summary: The organization's own AI provider accounts
 *     description: >-
 *       Each saved provider account with a masked key hint, its status, and
 *       the AI features running on it; the providers the organization may
 *       add an account for; and whether its plan includes own accounts.
 *       Needs `ai_credential.manage`.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The provider accounts
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AiCredentialsListResponse'
 *       403:
 *         description: The caller lacks ai_credential.manage (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
organizationAiCredentialsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PermissionService.check(metadata, "ai_credential.manage");
      const payload = await AiCredentialService.list(metadata.organizationId);
      return HttpService.success<AiCredentialsListResponsePayload>(
        res,
        payload
      );
    } catch (error) {
      logger.error({ error }, "Failed to list AI provider accounts");
      return next(failed(error, "Failed to list the provider accounts"));
    }
  }
);

/**
 * @openapi
 * /api/organization/ai-credentials:
 *   post:
 *     tags:
 *       - Organization
 *     summary: Add a provider account
 *     description: >-
 *       Tests the key with one small call to the provider, then saves it
 *       encrypted. Needs `ai_credential.manage`, a plan that includes own
 *       accounts, and an installation that allows the provider. Recorded in
 *       the activity log as `ai_credential.create`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AiCredentialCreateRequest'
 *     responses:
 *       201:
 *         description: The saved account
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AiCredentialResponse'
 *       400:
 *         description: A malformed body or key file (AI_CREDENTIAL_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: >-
 *           PERMISSION_DENIED, AI_CREDENTIAL_NOT_ENTITLED, or
 *           AI_CREDENTIAL_PROVIDER_NOT_ALLOWED
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: AI_CREDENTIAL_NAME_TAKEN or AI_CREDENTIAL_LIMIT_REACHED
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           The provider refused the test call (AI_CREDENTIAL_TEST_FAILED);
 *           `details.cause` says why. Nothing is saved.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
organizationAiCredentialsRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PermissionService.check(metadata, "ai_credential.manage");
      const parsed = AiCredentialCreateBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD,
            "Invalid provider account",
            parsed.error
          )
        );
      }
      const credential = await AiCredentialService.create(
        metadata.organizationId,
        parsed.data,
        metadata.userId
      );
      audit(req, "ai_credential.create", credential);
      return HttpService.success<AiCredentialResponsePayload>(
        res,
        { credential },
        201
      );
    } catch (error) {
      logger.error({ error }, "Failed to add an AI provider account");
      return next(failed(error, "Failed to add the provider account"));
    }
  }
);

/**
 * @openapi
 * /api/organization/ai-credentials/{id}:
 *   put:
 *     tags:
 *       - Organization
 *     summary: Replace a provider account's key
 *     description: >-
 *       Tests the new key, and each AI feature already running on the
 *       account against it, then saves it in place of the old one. The
 *       account keeps its name and provider. Needs `ai_credential.manage`.
 *       Recorded in the activity log as `ai_credential.replace`.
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
 *             $ref: '#/components/schemas/AiCredentialReplaceRequest'
 *     responses:
 *       200:
 *         description: The account with its new key
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AiCredentialResponse'
 *       400:
 *         description: A malformed body, or another provider (AI_CREDENTIAL_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: PERMISSION_DENIED, AI_CREDENTIAL_NOT_ENTITLED, or AI_CREDENTIAL_PROVIDER_NOT_ALLOWED
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No such account in the organization (AI_CREDENTIAL_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: The account changed during the test (AI_CREDENTIAL_CHANGED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           A test failed (AI_CREDENTIAL_TEST_FAILED): `details.cause`, and
 *           `details.role` when a feature's model failed. The old key stays.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
organizationAiCredentialsRouter.put(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PermissionService.check(metadata, "ai_credential.manage");
      const parsed = AiCredentialReplaceBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD,
            "Invalid provider account",
            parsed.error
          )
        );
      }
      const credential = await AiCredentialService.replace(
        metadata.organizationId,
        req.params.id,
        parsed.data,
        metadata.userId
      );
      audit(req, "ai_credential.replace", credential);
      return HttpService.success<AiCredentialResponsePayload>(res, {
        credential,
      });
    } catch (error) {
      logger.error({ error }, "Failed to replace an AI provider account's key");
      return next(failed(error, "Failed to replace the key"));
    }
  }
);

/**
 * @openapi
 * /api/organization/ai-credentials/{id}:
 *   delete:
 *     tags:
 *       - Organization
 *     summary: Delete a provider account
 *     description: >-
 *       Deletes the account and its key. Refused while any AI feature runs
 *       on it. Needs `ai_credential.manage`; the plan's entitlement isn't
 *       needed, so an organization can remove keys after a downgrade.
 *       Recorded in the activity log as `ai_credential.delete`.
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
 *         description: The caller lacks ai_credential.manage (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No such account in the organization (AI_CREDENTIAL_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: AI features run on it (AI_CREDENTIAL_IN_USE); `details.roles` names them
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
organizationAiCredentialsRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await PermissionService.check(metadata, "ai_credential.manage");
      const deleted = await AiCredentialService.remove(
        metadata.organizationId,
        req.params.id
      );
      audit(req, "ai_credential.delete", deleted);
      res.status(204).send();
    } catch (error) {
      logger.error({ error }, "Failed to delete an AI provider account");
      return next(failed(error, "Failed to delete the provider account"));
    }
  }
);
