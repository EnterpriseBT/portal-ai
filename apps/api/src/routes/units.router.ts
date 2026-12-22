/**
 * An organization's units (#1349). Mounted at `/units`.
 *
 * Any member lists them. Adding one needs `org.write` or the right to create
 * a column definition, since a column's unit picker adds units inline.
 * Renaming and deleting need `org.write`. Audit entries are written after
 * commit.
 */

import { Router, Response, NextFunction } from "express";

import {
  UnitCreateRequestBodySchema,
  UnitListQuerySchema,
  UnitUpdateRequestBodySchema,
  type UnitListResponsePayload,
  type UnitResponsePayload,
} from "@portalai/core/contracts";
import type { OrgUnit } from "@portalai/core/models";

import { ApiCode } from "../constants/api-codes.constants.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { AuditService } from "../services/audit.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { permissionDenied } from "../services/permission-refusal.js";
import { PermissionService } from "../services/permission.service.js";
import { UnitService } from "../services/unit.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { createLogger } from "../utils/logger.util.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import type { Request } from "../types/request.js";

const logger = createLogger({ module: "units-router" });

export const unitsRouter = Router();

const failed = (error: unknown, message: string): ApiError =>
  error instanceof ApiError
    ? error
    : new ApiError(500, ApiCode.UNIT_WRITE_FAILED, message);

/** Post-commit and fail-open, like every audit write. */
const audit = (
  req: Request,
  action: "unit.create" | "unit.update" | "unit.delete",
  unit: OrgUnit,
  before?: OrgUnit | null
) =>
  void AuditService.record({
    ...auditContextFromRequest(req),
    action,
    targetType: "unit",
    targetId: unit.id,
    metadata: {
      key: unit.key,
      label: unit.label,
      suffix: unit.suffix,
      ...(before && {
        before: { label: before.label, suffix: before.suffix },
      }),
    },
  });

/**
 * @openapi
 * /api/units:
 *   get:
 *     tags:
 *       - Units
 *     summary: The organization's units
 *     description: >-
 *       The units the organization has added, by label. Built-in units and
 *       currencies aren't listed; they come from the app. Any member can read.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Matches a unit's label or key
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 200
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *     responses:
 *       200:
 *         description: The units
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/UnitListResponse'
 *       400:
 *         description: UNIT_INVALID_QUERY
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
unitsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = UnitListQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.UNIT_INVALID_QUERY,
            "Invalid units query",
            parsed.error
          )
        );
      }
      const payload = await UnitService.list(
        req.application!.metadata.organizationId,
        parsed.data
      );
      return HttpService.success<UnitListResponsePayload>(res, payload);
    } catch (error) {
      logger.error({ error }, "Failed to list units");
      return next(failed(error, "Failed to list the units"));
    }
  }
);

/**
 * @openapi
 * /api/units:
 *   post:
 *     tags:
 *       - Units
 *     summary: Add a unit
 *     description: >-
 *       Adds one of the organization's own units. Needs `org.write`, or the
 *       right to create a column definition. Recorded in the activity log as
 *       `unit.create`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UnitCreateRequest'
 *     responses:
 *       201:
 *         description: The new unit
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/UnitResponse'
 *       400:
 *         description: UNIT_INVALID_PAYLOAD
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller can't add units (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >-
 *           UNIT_KEY_TAKEN, UNIT_KEY_RESERVED (a built-in unit's key or a
 *           currency code) or UNIT_LIMIT_REACHED
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
unitsRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      const permissions = await PermissionService.loadSet(metadata);
      if (
        !permissions.can("org.write") &&
        !PermissionService.canCreate(metadata, permissions, "column_definition")
      ) {
        throw permissionDenied("org.write");
      }
      const parsed = UnitCreateRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.UNIT_INVALID_PAYLOAD,
            "Invalid unit",
            parsed.error
          )
        );
      }
      const { unit } = await UnitService.create(
        metadata.organizationId,
        metadata.userId,
        parsed.data
      );
      audit(req, "unit.create", unit);
      return HttpService.success<UnitResponsePayload>(res, { unit }, 201);
    } catch (error) {
      logger.error({ error }, "Failed to add a unit");
      return next(failed(error, "Failed to add the unit"));
    }
  }
);

/**
 * @openapi
 * /api/units/{id}:
 *   patch:
 *     tags:
 *       - Units
 *     summary: Rename a unit
 *     description: >-
 *       Changes a unit's label or suffix; its key never changes. Every column
 *       using it shows the new suffix. Needs `org.write`. Recorded in the
 *       activity log as `unit.update`.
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
 *             $ref: '#/components/schemas/UnitUpdateRequest'
 *     responses:
 *       200:
 *         description: The edited unit
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/UnitResponse'
 *       400:
 *         description: UNIT_INVALID_PAYLOAD (a `key` included)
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
 *         description: Not a unit of the caller's organization (UNIT_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
unitsRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await UnitService.get(metadata.organizationId, req.params.id!);
      await PermissionService.check(metadata, "org.write");
      const parsed = UnitUpdateRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.UNIT_INVALID_PAYLOAD,
            "Invalid unit",
            parsed.error
          )
        );
      }
      const { unit, before } = await UnitService.update(
        metadata.organizationId,
        metadata.userId,
        req.params.id!,
        parsed.data
      );
      audit(req, "unit.update", unit, before);
      return HttpService.success<UnitResponsePayload>(res, { unit });
    } catch (error) {
      logger.error({ error }, "Failed to edit a unit");
      return next(failed(error, "Failed to edit the unit"));
    }
  }
);

/**
 * @openapi
 * /api/units/{id}:
 *   delete:
 *     tags:
 *       - Units
 *     summary: Delete a unit
 *     description: >-
 *       Deletes one of the organization's units. Refused while a column uses
 *       it. Needs `org.write`. Recorded in the activity log as `unit.delete`.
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
 *         description: Not a unit of the caller's organization (UNIT_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >-
 *           UNIT_IN_USE; `details` is a UnitInUseDetails naming the columns
 *           the caller can read that use it and counting the rest
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
unitsRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metadata = req.application!.metadata;
      await UnitService.get(metadata.organizationId, req.params.id!);
      const permissions = await PermissionService.loadSet(metadata);
      permissions.check("org.write");
      const removed = await UnitService.remove(
        metadata.organizationId,
        metadata.userId,
        req.params.id!,
        permissions
      );
      audit(req, "unit.delete", removed);
      return res.status(204).send();
    } catch (error) {
      logger.error({ error }, "Failed to delete a unit");
      return next(failed(error, "Failed to delete the unit"));
    }
  }
);
