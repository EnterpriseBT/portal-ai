import type { Request } from "../types/request.js";
/**
 * RBAC object grants + sharing (#621) — the `/api/grants` surface. Share a
 * station, pin or curated view with a member, the team, a group or a role
 * (`POST`), list who it's shared with (`GET`), revoke (`DELETE`), and search
 * who the caller may share with (`GET /grantees`, #845). All authorization (share-authority, permissions
 * boundary, grantee-membership) lives in {@link GrantService}; this router
 * intakes + validates + shapes the response.
 */

import { Router, Response, NextFunction } from "express";
import { HttpService } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { GrantService } from "../services/grant.service.js";
import { ShareGranteeService } from "../services/share-grantee.service.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import {
  ShareGrantRequestSchema,
  GrantListRequestQuerySchema,
  type ShareGrantResponse,
  type GrantListResponse,
  ShareGranteeSearchRequestQuerySchema,
  type ShareGranteeSearchResponse,
} from "@portalai/core/contracts";

export const grantRouter = Router();

/**
 * @openapi
 * /api/grants:
 *   post:
 *     summary: Share a station, pin or curated view with a member, the team, a group or a role (#621, #845)
 *     description: >
 *       Grants `read` or `read-write` on one object to a user, the team
 *       (role:member), a group or a role. Requires `resource.share` on the
 *       object (the seeded policies give it to its creator, and to any
 *       holder of `* *`); rejects a grant beyond the granter's own allow-set
 *       (`RBAC_GRANT_EXCEEDS_BOUNDARY`), a non-member user
 *       (`RBAC_GRANTEE_NOT_MEMBER`), or a group or role that doesn't exist
 *       or that the caller can't read (`RBAC_GRANTEE_NOT_FOUND`).
 *       Re-sharing replaces the prior access.
 *     tags: [Grants]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ShareGrantRequest'
 *     responses:
 *       200:
 *         description: Share created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ShareGrantResponse'
 *       400:
 *         description: Invalid payload, or the grantee is not an org member
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: Caller can't share this object, or the grant exceeds their boundary
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Object not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: The share changed since the caller's expectedAccess (GRANT_SHARE_CHANGED); nothing was written. details.currentAccess is the principal's access now.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
grantRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const parsed = ShareGrantRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid grant payload",
            parsed.error
          )
        );
      }
      // #1161: `replaced` is the share this one replaced (null if none).
      const { grant, replaced } = await GrantService.share(
        ctx,
        parsed.data,
        auditContextFromRequest(req)
      );
      return HttpService.success<ShareGrantResponse>(res, { grant, replaced });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/grants/grantees:
 *   get:
 *     summary: Who the caller may share with (#845)
 *     description: >
 *       The team, then members, groups and roles matched by name, each capped
 *       at `limit` and the whole list capped at `limit`. A group or role
 *       appears only when the caller holds `read` on it (members do by
 *       default; a `deny read group:<id>` hides one). Needs only org
 *       membership, like the member list.
 *     tags: [Grants]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: q
 *         schema:
 *           type: string
 *           maxLength: 120
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *     responses:
 *       200:
 *         description: The grantees the caller may pick
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ShareGranteeSearchResponse'
 *       400:
 *         description: Malformed query (GRANT_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
grantRouter.get(
  "/grantees",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const parsed = ShareGranteeSearchRequestQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.GRANT_INVALID_QUERY,
            "Invalid grantee search",
            parsed.error
          )
        );
      }
      const options = await ShareGranteeService.search(
        ctx,
        parsed.data.q,
        parsed.data.limit
      );
      return HttpService.success<ShareGranteeSearchResponse>(res, { options });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/grants:
 *   get:
 *     summary: List who a station, pin or curated view is shared with (#621)
 *     description: >
 *       Every share on the object, grouped per principal (verb-rows collapsed
 *       into `read` / `read-write`). Requires `resource.share` on the object.
 *     tags: [Grants]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: resourceType
 *         required: true
 *         schema:
 *           type: string
 *           enum: [station, pin, curated_view]
 *       - in: query
 *         name: resourceId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The object's shares
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GrantListResponse'
 *       400:
 *         description: Malformed query (GRANT_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: Caller can't manage this object's shares
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Object not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
grantRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const parsed = GrantListRequestQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.GRANT_INVALID_QUERY,
            "Invalid grant query",
            parsed.error
          )
        );
      }
      const { resourceType, resourceId } = parsed.data;
      const grants = await GrantService.list(ctx, resourceType, resourceId);
      return HttpService.success<GrantListResponse>(res, { grants });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/grants/{id}:
 *   delete:
 *     summary: Revoke a share (#621)
 *     description: >
 *       Revokes the share the grant row belongs to — every verb row of that
 *       principal on the object. Requires `resource.share` on the object.
 *     tags: [Grants]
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
 *         description: Share revoked
 *       403:
 *         description: Caller can't manage this object's shares
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Grant not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
grantRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const result = await GrantService.revoke(
        ctx,
        req.params.id,
        auditContextFromRequest(req)
      );
      return HttpService.success(res, result);
    } catch (error) {
      return next(error);
    }
  }
);
