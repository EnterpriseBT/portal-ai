import type { Request } from "../types/request.js";
/**
 * Custom RBAC group authoring (#622) — the `/api/groups` surface: CRUD +
 * group-centric membership. All authorization (entitlement + capability + the
 * bundle boundary + member validation) lives in {@link GroupService}.
 */

import { Router, Response, NextFunction } from "express";
import { HttpService } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { GroupService } from "../services/group.service.js";
import { DbService } from "../services/db.service.js";
import { PermissionService } from "../services/permission.service.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import {
  GroupUpsertRequestSchema,
  GroupMembersSetRequestSchema,
  MyGroupsRequestQuerySchema,
  type MyGroupsResponse,
  type GroupResponse,
  type GroupListResponse,
  type GroupMembersResponse,
} from "@portalai/core/contracts";

export const groupRouter = Router();

/**
 * @openapi
 * /api/groups:
 *   get:
 *     summary: List the org's groups (#622)
 *     tags: [RBAC Authoring]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The org's groups
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupListResponse'
 *       403:
 *         description: Not entitled to custom RBAC, or lacks permission to manage roles and access
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   post:
 *     summary: Create a group bundling policies (#622)
 *     tags: [RBAC Authoring]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/GroupUpsertRequest'
 *     responses:
 *       200:
 *         description: Group created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupResponse'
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
 *         description: A group with that name already exists
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
groupRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const groups = await GroupService.list(req.application!.metadata);
      return HttpService.success<GroupListResponse>(res, { groups });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/groups/mine:
 *   get:
 *     summary: Search the groups the caller belongs to (#1248)
 *     description: >
 *       The caller's own live groups in the organization, matched by name
 *       and ordered by name: the groups they may publish a pin as. Needs only
 *       org membership, and never lists a group the caller isn't in or one
 *       they can't read.
 *     tags: [RBAC Authoring]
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
 *         description: The caller's groups
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/MyGroupsResponse'
 *       400:
 *         description: Malformed query (GROUP_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
groupRouter.get(
  "/mine",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = MyGroupsRequestQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.GROUP_INVALID_QUERY,
            "Invalid group search",
            parsed.error
          )
        );
      }
      const ctx = req.application!.metadata;
      const [set, found] = await Promise.all([
        PermissionService.loadSet(ctx),
        DbService.repository.userGroups.searchGroupsByUser(
          ctx.userId,
          ctx.organizationId,
          parsed.data.q,
          parsed.data.limit
        ),
      ]);
      // A group hidden from the caller (`deny read group:<id>`) stays
      // hidden, as it is when they publish as it.
      const groups = found
        .filter((g) =>
          set.can("resource.read", {
            type: "group",
            id: g.id,
            createdBy: g.createdBy,
          })
        )
        .map(({ id, name }) => ({ id, name }));
      return HttpService.success<MyGroupsResponse>(res, { groups });
    } catch (error) {
      return next(error);
    }
  }
);

groupRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = GroupUpsertRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid group payload",
            parsed.error
          )
        );
      }
      const group = await GroupService.create(
        req.application!.metadata,
        parsed.data,
        auditContextFromRequest(req)
      );
      return HttpService.success<GroupResponse>(res, { group });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/groups/{id}:
 *   get:
 *     summary: Get one group (#622)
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
 *         description: The group
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupResponse'
 *       404:
 *         description: Group not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   put:
 *     summary: Update a group + re-set its policies (#622)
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
 *             $ref: '#/components/schemas/GroupUpsertRequest'
 *     responses:
 *       200:
 *         description: Group updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupResponse'
 *       400:
 *         description: Invalid payload (ORGANIZATION_INVALID_PAYLOAD), or a policy id that isn't a live policy in this org (RBAC_POLICY_UNKNOWN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Group not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *   delete:
 *     summary: Delete a group (cascade-drops memberships + attachments) (#622)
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
 *         description: Group deleted
 *       404:
 *         description: Group not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
groupRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const group = await GroupService.get(
        req.application!.metadata,
        req.params.id
      );
      return HttpService.success<GroupResponse>(res, { group });
    } catch (error) {
      return next(error);
    }
  }
);

groupRouter.put(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = GroupUpsertRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid group payload",
            parsed.error
          )
        );
      }
      const group = await GroupService.update(
        req.application!.metadata,
        req.params.id,
        parsed.data,
        auditContextFromRequest(req)
      );
      return HttpService.success<GroupResponse>(res, { group });
    } catch (error) {
      return next(error);
    }
  }
);

groupRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await GroupService.remove(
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

/**
 * @openapi
 * /api/groups/{id}/members:
 *   put:
 *     summary: Set a group's membership (group-centric, #622)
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
 *             $ref: '#/components/schemas/GroupMembersSetRequest'
 *     responses:
 *       200:
 *         description: Membership set
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupResponse'
 *       400:
 *         description: A named user is not an org member
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Group not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
groupRouter.put(
  "/:id/members",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = GroupMembersSetRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.ORGANIZATION_INVALID_PAYLOAD,
            "Invalid group members payload",
            parsed.error
          )
        );
      }
      const group = await GroupService.setMembers(
        req.application!.metadata,
        req.params.id,
        parsed.data.userIds,
        auditContextFromRequest(req)
      );
      return HttpService.success<GroupResponse>(res, { group });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/groups/{id}/members:
 *   get:
 *     summary: List a group's member ids (#637)
 *     description: >
 *       The group's active member user ids. Gated by the normal members-read
 *       permission — org membership only (not the customRbac authoring gate) —
 *       and org-scoped to the group.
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
 *         description: The group's member user ids
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GroupMembersResponse'
 *       404:
 *         description: Group not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
groupRouter.get(
  "/:id/members",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userIds = await GroupService.listMembers(
        req.application!.metadata,
        req.params.id
      );
      return HttpService.success<GroupMembersResponse>(res, { userIds });
    } catch (error) {
      return next(error);
    }
  }
);
