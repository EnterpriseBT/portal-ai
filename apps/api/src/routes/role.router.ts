import type { Request } from "../types/request.js";
/**
 * Custom RBAC role authoring (#622) — the `/api/roles` surface. Thin
 * intake/validate/shape; all authorization (entitlement + capability + the
 * bundle boundary) and system-immutability live in {@link RoleService}.
 */

import { Router, Response, NextFunction } from "express";
import { HttpService } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { RoleService } from "../services/role.service.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import {
  RoleUpsertRequestSchema,
  type RoleResponse,
  type RoleListResponse,
} from "@portalai/core/contracts";

export const roleRouter = Router();

/**
 * @openapi
 * /api/roles:
 *   get:
 *     summary: List the org's custom + system roles (#622)
 *     tags: [RBAC Authoring]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The org's roles
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RoleListResponse'
 *       403:
 *         description: Not entitled to custom RBAC, or lacks permission to manage roles and access
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   post:
 *     summary: Create a custom role bundling policies (#622)
 *     description: >
 *       Authors a `kind:custom` role + attaches the given policies. Requires the
 *       `customRbac` entitlement and the `member.role.assign` permission; the union of
 *       the bundled policies' statements is boundary-checked
 *       (`RBAC_POLICY_EXCEEDS_BOUNDARY`).
 *     tags: [RBAC Authoring]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RoleUpsertRequest'
 *     responses:
 *       200:
 *         description: Role created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RoleResponse'
 *       400:
 *         description: Invalid payload (ORGANIZATION_INVALID_PAYLOAD), or a policy id that isn't a live policy in this org (RBAC_POLICY_UNKNOWN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: Not entitled / lacks permission to manage roles and access / bundle exceeds boundary
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: A role with that name already exists
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
roleRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const roles = await RoleService.list(req.application!.metadata);
      return HttpService.success<RoleListResponse>(res, { roles });
    } catch (error) {
      return next(error);
    }
  }
);

roleRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = RoleUpsertRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid role payload",
            parsed.error
          )
        );
      }
      const role = await RoleService.create(
        req.application!.metadata,
        parsed.data,
        auditContextFromRequest(req)
      );
      return HttpService.success<RoleResponse>(res, { role });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/roles/{id}:
 *   get:
 *     summary: Get one role with its policy ids (#622)
 *     tags: [RBAC Authoring]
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
 *         description: The role
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RoleResponse'
 *       404:
 *         description: Role not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   put:
 *     summary: Update a custom role + re-set its policies (#622)
 *     tags: [RBAC Authoring]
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
 *             $ref: '#/components/schemas/RoleUpsertRequest'
 *     responses:
 *       200:
 *         description: Role updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RoleResponse'
 *       400:
 *         description: Invalid payload (ORGANIZATION_INVALID_PAYLOAD), or a policy id that isn't a live policy in this org (RBAC_POLICY_UNKNOWN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: System role is immutable / not entitled / exceeds boundary
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Role not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   delete:
 *     summary: Delete a custom role (cascade-drops its assignments) (#622)
 *     tags: [RBAC Authoring]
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
 *         description: Role deleted
 *       403:
 *         description: System role is immutable
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Role not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
roleRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const role = await RoleService.get(
        req.application!.metadata,
        req.params.id
      );
      return HttpService.success<RoleResponse>(res, { role });
    } catch (error) {
      return next(error);
    }
  }
);

roleRouter.put(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = RoleUpsertRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid role payload",
            parsed.error
          )
        );
      }
      const role = await RoleService.update(
        req.application!.metadata,
        req.params.id,
        parsed.data,
        auditContextFromRequest(req)
      );
      return HttpService.success<RoleResponse>(res, { role });
    } catch (error) {
      return next(error);
    }
  }
);

roleRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await RoleService.remove(
        req.application!.metadata,
        req.params.id,
        auditContextFromRequest(req)
      );
      // #1156: the service also returns the name for the agent's card; the
      // route's contract stays { id }.
      return HttpService.success(res, { id: result.id });
    } catch (error) {
      return next(error);
    }
  }
);
