import { Router, Response, NextFunction } from "express";
import { eq, and, or, inArray, type SQL, type Column } from "drizzle-orm";
import { db } from "../db/client.js";

import { ConnectorEntityModelFactory } from "@portalai/core/models";
import {
  ConnectorEntityListRequestQuerySchema,
  type ConnectorEntityListResponsePayload,
  type ConnectorEntityListWithMappingsResponsePayload,
  type ConnectorEntityListWithInstanceResponsePayload,
  type ConnectorEntityListWithTagsResponsePayload,
  type ConnectorEntityGetResponsePayload,
  ConnectorEntityCreateRequestBodySchema,
  type ConnectorEntityCreateResponsePayload,
  ConnectorEntityPatchRequestBodySchema,
  type ConnectorEntityPatchResponsePayload,
  type ConnectorEntityDeleteResponsePayload,
  type ConnectorEntityImpactResponsePayload,
  type ConnectorEntityListRequestQuery,
  ConnectorEntityKeysInUseRequestBodySchema,
  type ConnectorEntityKeysInUseResponsePayload,
} from "@portalai/core/contracts";
import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { DbService } from "../services/db.service.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectCapabilitiesService } from "../services/object-capabilities.service.js";
import { connectorEntities } from "../db/schema/index.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { ParentAccessService } from "../services/parent-access.service.js";
import { ConnectorInstanceAccessService } from "../services/connector-instance-access.service.js";
import { AuditService } from "../services/audit.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";
import { assertWriteCapability } from "../utils/resolve-capabilities.util.js";
import { ConnectorEntityValidationService } from "../services/connector-entity-validation.service.js";
import { JobLockService } from "../services/job-lock.service.js";
import { EntityDataDeleteService } from "../services/entity-data-delete.service.js";
import { wideTableReconcilerService } from "../services/wide-table-reconciler.service.js";
import { entityRecordRouter } from "./entity-record.router.js";
import { createTagAssignmentRouter } from "./tag-assignment.router.js";

import { ilikeContains } from "../utils/filter-sql.util.js";
import { isPgUniqueViolation } from "../utils/pg-error.util.js";
import type { Request } from "../types/request.js";
import { TagAssignmentService } from "../services/tag-assignment.service.js";

const logger = createLogger({ module: "connector-entity" });

/**
 * #1484: the 409 for a create that hit the org-unique key index, naming the
 * connector whose entity holds the key (object names aren't sensitive). The
 * holder can be gone by the time we look; the message then names none.
 */
async function entityKeyConflict(
  organizationId: string,
  key: string
): Promise<ApiError> {
  const [holder] = await DbService.repository.connectorEntities.findKeysInUse(
    organizationId,
    [key]
  );
  return new ApiError(
    409,
    ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT,
    holder
      ? `The key "${key}" is already used by an entity on the connector "${holder.connectorName}". Choose another key.`
      : `Your organization already has an entity with the key "${key}". Choose another key.`,
    holder
      ? {
          key,
          conflictingConnectorInstanceId: holder.connectorInstanceId,
          conflictingConnectorName: holder.connectorName,
        }
      : { key }
  );
}

export const connectorEntityRouter = Router();

connectorEntityRouter.use("/:connectorEntityId/records", entityRecordRouter);

// Nest the tag assignment routes under /:connectorEntityId/tags (#1070)
connectorEntityRouter.use(
  "/:connectorEntityId/tags",
  createTagAssignmentRouter("entity", "connectorEntityId")
);

// #756: keyed by the schema's `sortBy` enum, so every value the schema
// accepts has a column and nothing else reaches the lookup.
const SORTABLE_COLUMNS: Record<
  ConnectorEntityListRequestQuery["sortBy"],
  Column
> = {
  key: connectorEntities.key,
  label: connectorEntities.label,
  created: connectorEntities.created,
};

/**
 * @openapi
 * /api/connector-entities:
 *   get:
 *     tags:
 *       - Connector Entities
 *     summary: List connector entities
 *     description: Returns a paginated, filterable, and sortable list of connector entities scoped to the authenticated user's organization.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/offsetParam'
 *       - $ref: '#/components/parameters/sortOrderParam'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [key, label, created]
 *           default: created
 *         description: Field to sort by
 *       - in: query
 *         name: include
 *         schema:
 *           type: string
 *         description: Comma-separated list of related data to include — fieldMappings (with column definitions), connectorInstance, tags
 *       - in: query
 *         name: tagIds
 *         schema:
 *           type: string
 *         description: Comma-separated list of entity tag IDs to filter by; returns only entities assigned at least one of the given tags (composable with include=tags)
 *       - in: query
 *         name: capability
 *         schema:
 *           type: string
 *           enum: [write]
 *         description: "`write` returns only entities the caller may write (#829)"
 *     responses:
 *       200:
 *         description: Paginated list of connector entities
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorEntityListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (CONNECTOR_ENTITY_INVALID_QUERY)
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
connectorEntityRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = ConnectorEntityListRequestQuerySchema.safeParse(
      req.query
    );
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.CONNECTOR_ENTITY_INVALID_QUERY,
          "Invalid connector entity list query",
          parsedQuery.error
        )
      );
    }
    try {
      const {
        limit,
        offset,
        sortBy,
        sortOrder,
        search,
        connectorInstanceIds: connectorInstanceIdsRaw,
        include,
        tagIds: tagIdsRaw,
        capability,
      } = parsedQuery.data;

      const organizationId = req.application!.metadata.organizationId;
      const filters: SQL[] = [
        eq(connectorEntities.organizationId, organizationId),
      ];

      const connectorInstanceIds = connectorInstanceIdsRaw
        ?.split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (connectorInstanceIds?.length) {
        filters.push(
          inArray(connectorEntities.connectorInstanceId, connectorInstanceIds)
        );
      }

      if (search) {
        filters.push(
          or(
            ilikeContains(connectorEntities.key, search),
            ilikeContains(connectorEntities.label, search)
          )!
        );
      }

      // #599: RBAC-gate raw entity reads — members see only entities they
      // created (≈none, entities are admin/sync-provisioned); admins (`*`) all.
      const set = await PermissionService.loadSet(req.application!.metadata);
      // #1070: entities carrying any of the tags the caller can read; a tag
      // they can't read narrows nothing.
      const tagIds = await TagAssignmentService.readableTagIds(
        set,
        req.application!.metadata.organizationId,
        tagIdsRaw
      );
      if (tagIds) {
        filters.push(
          DbService.repository.entityTagAssignments.taggedWithAny(
            "entity",
            connectorEntities.id,
            tagIds
          )
        );
      }
      const visibility = set.visibilityPredicate("entity", {
        createdByCol: connectorEntities.createdBy,
        idCol: connectorEntities.id,
      });
      if (visibility) filters.push(visibility);
      // #829: `capability=write` keeps only entities the caller may write
      // (the mapping dialog's entity picker), filtered here so pages stay full.
      if (capability === "write") {
        const writable = set.visibilityPredicate(
          "entity",
          {
            createdByCol: connectorEntities.createdBy,
            idCol: connectorEntities.id,
          },
          "write"
        );
        if (writable) filters.push(writable);
      }

      const where = and(...filters);
      const column = SORTABLE_COLUMNS[sortBy];
      const include_ = include
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const listOpts = {
        limit,
        offset,
        orderBy: { column, direction: sortOrder },
        include: include_,
      };

      const [data, total] = await Promise.all([
        DbService.repository.connectorEntities.findMany(where, listOpts),
        DbService.repository.connectorEntities.count(where),
      ]).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to list connector entities"
        );
      });

      type ResponsePayload =
        | ConnectorEntityListResponsePayload
        | ConnectorEntityListWithMappingsResponsePayload
        | ConnectorEntityListWithInstanceResponsePayload
        | ConnectorEntityListWithTagsResponsePayload;
      return HttpService.success<ResponsePayload>(res, {
        // #688: each row with the caller's capabilities.
        connectorEntities: (await ObjectCapabilitiesService.attachContained(
          set,
          req.application!.metadata.organizationId,
          "entity",
          // #1070: only the tags the caller may read.
          data.map((row) =>
            "tags" in row && Array.isArray(row.tags)
              ? {
                  ...row,
                  tags: TagAssignmentService.readableTags(set, row.tags),
                }
              : row
          ) as unknown as Array<{ id: string; createdBy: string }>
        )) as unknown as ConnectorEntityListWithMappingsResponsePayload["connectorEntities"],
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error({ error }, "Failed to list connector entities");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to list connector entities"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/{id}:
 *   get:
 *     tags:
 *       - Connector Entities
 *     summary: Get a connector entity by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector entity ID
 *     responses:
 *       200:
 *         description: Connector entity found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorEntityGetResponse'
 *       404:
 *         description: Connector entity not found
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
connectorEntityRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      logger.info({ id }, "GET /api/connector-entities/:id called");

      const connectorEntity = await DbService.repository.connectorEntities
        .findById(id)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to fetch connector entity"
          );
        });

      // #692: another org's entity is absent too. The permission engine
      // doesn't see orgs, so without this an owner/admin of any org passed.
      if (
        !connectorEntity ||
        connectorEntity.organizationId !==
          req.application!.metadata.organizationId
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }
      // #599: an unreadable entity is indistinguishable from absent (404).
      const set = await PermissionService.loadSet(req.application!.metadata);
      if (
        !set.can("resource.read", {
          type: "entity",
          id,
          createdBy: connectorEntity.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }

      return HttpService.success<ConnectorEntityGetResponsePayload>(res, {
        connectorEntity: {
          // #829: a child's write/delete also need its parent writable.
          ...(
            await ObjectCapabilitiesService.attachContained(
              set,
              req.application!.metadata.organizationId,
              "entity",
              [connectorEntity]
            )
          )[0],
        } as unknown as ConnectorEntityGetResponsePayload["connectorEntity"],
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch connector entity");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch connector entity"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/{id}/running-jobs:
 *   get:
 *     tags: [Connector Entities]
 *     summary: List non-terminal jobs that would block mutations against this entity
 *     description: |
 *       Every non-terminal job whose lock scopes cover this entity or its
 *       connector (#769): a sync, import or clear on the connector, and a
 *       revalidation, bulk geocode or bulk transform (target or source) on the
 *       entity. Exactly the set the 409 `ENTITY_LOCKED_BY_JOB` guard rejects
 *       on. Drives the entity view's disabled actions and lock alert. Empty
 *       means the entity is free to change.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: List of running jobs (possibly empty)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/RunningJobsResponse'
 *       404:
 *         description: Connector entity not found
 */
connectorEntityRouter.get(
  "/:id/running-jobs",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;

      const entity = await DbService.repository.connectorEntities.findById(id);
      if (!entity || entity.organizationId !== organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }
      // #599: unreadable entity == absent (404).
      if (
        !(await PermissionService.loadSet(req.application!.metadata)).can(
          "resource.read",
          { type: "entity", id, createdBy: entity.createdBy }
        )
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }

      const runningJobs = await JobLockService.findRunning(
        [{ kind: "connectorEntity", id }],
        organizationId
      );
      return HttpService.success(res, { runningJobs });
    } catch (error) {
      logger.error(
        { error },
        "Failed to fetch running jobs for connector entity"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch running jobs"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/keys-in-use:
 *   post:
 *     tags:
 *       - Connector Entities
 *     summary: Which entity keys are already in use in the organization
 *     description: |
 *       #1480: for each requested key a live entity in the caller's
 *       organization holds, the key and its connector's id and name. With
 *       `includeNumbered`, also any `<key>_<n>` in use. Used by the
 *       spreadsheet import to propose free entity keys before Commit. Returns
 *       names only, never entity ids or records. Requires permission to
 *       create connectors.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [keys]
 *             properties:
 *               keys:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 500
 *                 items:
 *                   type: string
 *                   pattern: '^[a-z][a-z0-9_]*$'
 *                   maxLength: 58
 *               includeNumbered:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: The keys in use, with their connector
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   type: object
 *                   properties:
 *                     inUse:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           key:
 *                             type: string
 *                           connectorInstanceId:
 *                             type: string
 *                           connectorName:
 *                             type: string
 *       400:
 *         description: Invalid request body (CONNECTOR_ENTITY_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller may not create connectors (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorEntityRouter.post(
  "/keys-in-use",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ConnectorEntityKeysInUseRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD,
            "Invalid keys-in-use payload",
            parsed.error
          )
        );
      }
      const caller = req.application!.metadata;
      // Names only, so anyone who may create a connector (and so needs a
      // free key for its entities) may ask.
      await ConnectorInstanceAccessService.assertCanCreate(caller);

      const inUse = await DbService.repository.connectorEntities.findKeysInUse(
        caller.organizationId,
        [...new Set(parsed.data.keys)],
        { includeNumbered: parsed.data.includeNumbered }
      );
      return HttpService.success<ConnectorEntityKeysInUseResponsePayload>(res, {
        inUse,
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/connector-entities:
 *   post:
 *     tags:
 *       - Connector Entities
 *     summary: Create a connector entity
 *     description: Creates a new connector entity scoped to the authenticated user's organization.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - connectorInstanceId
 *               - key
 *               - label
 *             properties:
 *               connectorInstanceId:
 *                 type: string
 *                 description: ID of the parent connector instance
 *               key:
 *                 type: string
 *                 pattern: '^[a-z][a-z0-9_]*$'
 *                 description: Machine-readable key (lowercase, underscores)
 *               label:
 *                 type: string
 *                 minLength: 1
 *                 description: Human-readable label
 *     responses:
 *       403:
 *         description: The caller lacks the entity create rule (#685), or write on the connector instance (#829)
 *       201:
 *         description: Connector entity created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorEntityGetResponse'
 *       400:
 *         description: Invalid request body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Connector instance not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: CONNECTOR_ENTITY_KEY_CONFLICT, the organization already has an entity with this key; details name the connector that holds it (#1484)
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
connectorEntityRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ConnectorEntityCreateRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD,
            "Invalid connector entity payload",
            parsed.error
          )
        );
      }

      // #685: the connector instance must be in the caller's org (it wasn't
      // checked) and readable by them, else 404; creating an entity is an
      // owned write. #829: and the caller needs write on the instance.
      const caller = req.application!.metadata;
      const set = await PermissionService.loadSet(caller);
      await ParentAccessService.loadWritableContainer(
        set,
        caller.organizationId,
        "entity",
        parsed.data.connectorInstanceId
      );

      const { userId, organizationId } = caller;
      set.check("resource.write", { type: "entity", createdBy: userId });

      // #1276: no new entity on a connection whose type isn't offered.
      const instance = await DbService.repository.connectorInstances.findById(
        parsed.data.connectorInstanceId
      );
      if (instance) await ConnectorTypePolicy.assertInstanceActive(instance);

      const factory = new ConnectorEntityModelFactory();
      const model = factory.create(userId);
      model.update({
        organizationId,
        connectorInstanceId: parsed.data.connectorInstanceId,
        key: parsed.data.key,
        label: parsed.data.label,
      });

      // #769: refused while a running job holds the connector or any of its
      // entities.
      const connectorEntity = await JobLockService.withUnlocked(
        { kind: "connectorInstance", id: parsed.data.connectorInstanceId },
        { organizationId },
        (tx) => DbService.repository.connectorEntities.create(model.parse(), tx)
      ).catch(async (error) => {
        if (error instanceof ApiError) throw error;
        // #1484: the org-unique key index is the one check; no pre-lookup.
        if (isPgUniqueViolation(error, "connector_entities_org_key_unique")) {
          throw await entityKeyConflict(organizationId, parsed.data.key);
        }
        throw new ApiError(
          500,
          ApiCode.CONNECTOR_ENTITY_CREATE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to create connector entity"
        );
      });

      // Provision the wide-table for this entity. The reconciler is the
      // only path that emits DDL against `er__<id>` tables; calling
      // `ensureTable` here keeps the new entity ready for sync writes
      // even before any field-mapping is added.
      try {
        await wideTableReconcilerService.ensureTable(connectorEntity.id);
      } catch (error) {
        logger.error(
          {
            connectorEntityId: connectorEntity.id,
            error,
          },
          "Wide-table reconciliation failed after connector_entity create"
        );
        return next(
          new ApiError(
            500,
            ApiCode.WIDE_TABLE_RECONCILE_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to provision wide table"
          )
        );
      }

      logger.info(
        {
          id: connectorEntity.id,
          connectorInstanceId: parsed.data.connectorInstanceId,
        },
        "Connector entity created"
      );

      return HttpService.success<ConnectorEntityCreateResponsePayload>(
        res,
        {
          connectorEntity:
            connectorEntity as unknown as ConnectorEntityCreateResponsePayload["connectorEntity"],
        },
        201
      );
    } catch (error) {
      logger.error({ error }, "Failed to create connector entity");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_CREATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to create connector entity"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/{id}:
 *   patch:
 *     tags:
 *       - Connector Entities
 *     summary: Update a connector entity
 *     description: >
 *       Partially updates a connector entity's mutable fields (e.g. label).
 *       Requires write capability on the connector instance.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector entity ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               label:
 *                 type: string
 *                 minLength: 1
 *                 description: Human-readable label
 *     responses:
 *       200:
 *         description: Connector entity updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorEntityGetResponse'
 *       400:
 *         description: Invalid request body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller lacks write on this entity
 *       404:
 *         description: Connector entity not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: Write capability disabled on the connector instance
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
connectorEntityRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      const parsed = ConnectorEntityPatchRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD,
            "Invalid connector entity payload",
            parsed.error
          )
        );
      }

      // #685: org-scoped first. The permission engine doesn't see orgs, so
      // without this a holder of `* *` in any org could edit another org's
      // entity by id.
      // #599: RBAC write gate (in addition to connector capability) — a member
      // may edit only entities they created; owner/admin any.
      // #713: one the caller can't read answers 404, like its GET.
      // #829: editing an entity needs only its own write, not the
      // connector's (only create and delete change the connector's contents).
      const set = await PermissionService.loadSet(req.application!.metadata);
      ObjectAccessService.loadForVerb(
        set,
        req.application!.metadata.organizationId,
        "entity",
        await DbService.repository.connectorEntities.findById(id),
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
      );
      await assertWriteCapability(id);

      const { userId, organizationId } = req.application!.metadata;

      // #769: refused while a running job holds the entity or its connector.
      const updated = await JobLockService.withUnlocked(
        { kind: "connectorEntity", id },
        { organizationId },
        (tx) =>
          DbService.repository.connectorEntities.update(
            id,
            {
              ...(parsed.data.label && { label: parsed.data.label }),
              updatedBy: userId,
            },
            tx
          )
      ).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.CONNECTOR_ENTITY_UPDATE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to update connector entity"
        );
      });

      logger.info({ id }, "Connector entity updated");

      return HttpService.success<ConnectorEntityPatchResponsePayload>(res, {
        connectorEntity:
          updated as unknown as ConnectorEntityPatchResponsePayload["connectorEntity"],
      });
    } catch (error) {
      logger.error({ error }, "Failed to update connector entity");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_UPDATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to update connector entity"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/{id}/impact:
 *   get:
 *     tags:
 *       - Connector Entities
 *     summary: Get deletion impact for a connector entity
 *     description: >
 *       Returns counts of all associated objects that would be affected
 *       if this connector entity were deleted. Used for pre-flight
 *       confirmation dialogs.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector entity ID
 *     responses:
 *       200:
 *         description: Impact assessment
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   type: object
 *                   properties:
 *                     entityRecords:
 *                       type: integer
 *                     fieldMappings:
 *                       type: integer
 *                     entityTagAssignments:
 *                       type: integer
 *                     entityGroupMembers:
 *                       type: integer
 *                     refFieldMappings:
 *                       type: integer
 *                     curatedViews:
 *                       type: integer
 *                       description: Live curated views over the entity, deleted with it (#802)
 *       404:
 *         description: Connector entity not found
 *       500:
 *         description: Internal server error
 */
connectorEntityRouter.get(
  "/:id/impact",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      const existing =
        await DbService.repository.connectorEntities.findById(id);
      // #692: another org's entity is absent too (the engine doesn't see orgs).
      if (
        !existing ||
        existing.organizationId !== req.application!.metadata.organizationId
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }
      // #599: unreadable entity == absent (404).
      if (
        !(await PermissionService.loadSet(req.application!.metadata)).can(
          "resource.read",
          { type: "entity", id, createdBy: existing.createdBy }
        )
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
        );
      }

      const entityIds = [id];

      const [
        entityRecords,
        fieldMappings,
        entityTagAssignments,
        entityGroupMembers,
        refFieldMappings,
        curatedViews,
      ] = await Promise.all([
        DbService.repository.entityRecords.countByConnectorEntityIds(entityIds),
        DbService.repository.fieldMappings.countByConnectorEntityIds(entityIds),
        // #1070: the entity's and its views' tags.
        TagAssignmentService.countRemovedByDelete(existing.organizationId, {
          entityIds,
        }),
        DbService.repository.entityGroupMembers.countByConnectorEntityIds(
          entityIds
        ),
        DbService.repository.fieldMappings.countByRefEntityKey(
          existing.organizationId,
          existing.key,
          id
        ),
        // #802: every view the delete removes, readable or not — the impact
        // is an aggregate, like the other counts.
        DbService.repository.curatedViews.countByConnectorEntityIds(
          existing.organizationId,
          entityIds
        ),
      ]);

      return HttpService.success<ConnectorEntityImpactResponsePayload>(res, {
        entityRecords,
        fieldMappings,
        entityTagAssignments,
        entityGroupMembers,
        refFieldMappings,
        curatedViews,
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch connector entity impact");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch connector entity impact"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-entities/{id}:
 *   delete:
 *     tags:
 *       - Connector Entities
 *     summary: Delete a connector entity
 *     description: >
 *       Soft-deletes a connector entity after checking write capability and
 *       external references, cascading in the same request to its field
 *       mappings, tag assignments, group members and curated views (#802).
 *       Its records and wide table are removed in the background by the
 *       `entity_data_delete` job named in `recordsJobId`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector entity ID
 *     responses:
 *       200:
 *         description: Connector entity deleted
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: string
 *                     cascaded:
 *                       type: object
 *                       properties:
 *                         fieldMappings:
 *                           type: integer
 *                         entityTagAssignments:
 *                           type: integer
 *                         entityGroupMembers:
 *                           type: integer
 *                         curatedViews:
 *                           type: integer
 *                     recordsJobId:
 *                       type: string
 *                       description: The entity_data_delete job removing the records (#802)
 *       403:
 *         description: The caller lacks permission for this entity, or write on its connector instance (#829)
 *       404:
 *         description: Connector entity not found
 *       422:
 *         description: >
 *           Write capability disabled (`CONNECTOR_INSTANCE_WRITE_DISABLED`)
 *           or entity has external references (`ENTITY_HAS_EXTERNAL_REFERENCES`)
 *       500:
 *         description: Internal server error
 */
connectorEntityRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId, organizationId } = req.application!.metadata;

      // #599: RBAC delete gate — a member may delete only entities they
      // created; owner/admin any.
      // #685: org-scoped first (an owner/admin of another org passed the
      // check below, which doesn't see orgs).
      // #713: missing or unreadable answers 404, like its GET.
      const set = await PermissionService.loadSet(req.application!.metadata);
      const entity = ObjectAccessService.loadForVerb(
        set,
        organizationId,
        "entity",
        await DbService.repository.connectorEntities.findById(id),
        "delete",
        () =>
          new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          )
      );
      // #829: deleting an entity changes its connector's contents, so it
      // also needs write on the connector instance.
      await ParentAccessService.loadWritableContainer(
        set,
        organizationId,
        "entity",
        entity.connectorInstanceId
      );

      await ConnectorEntityValidationService.validateDelete(id);

      // #769: refused while a running job holds the entity or its connector.
      const outcome = await JobLockService.withUnlocked(
        { kind: "connectorEntity", id },
        { organizationId },
        (tx) =>
          ConnectorEntityValidationService.executeDelete(
            id,
            organizationId,
            userId,
            tx
          )
      ).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.CONNECTOR_ENTITY_DELETE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to delete connector entity"
        );
      });

      // #802: committed — now queue the job that removes the records.
      EntityDataDeleteService.dispatch(outcome.recordsJob);
      const { cascaded } = outcome;
      const recordsJobId = outcome.recordsJob.id;

      logger.info(
        { id, cascaded, recordsJobId },
        "Connector entity soft-deleted with cascade"
      );

      // #575: audit the data deletion (post-commit, fail-open).
      void AuditService.record({
        ...auditContextFromRequest(req),
        action: "data.delete",
        targetType: "connector_entity",
        targetId: id,
        metadata: { cascaded, recordsJobId },
      });

      return HttpService.success<ConnectorEntityDeleteResponsePayload>(res, {
        id,
        cascaded,
        recordsJobId,
      });
    } catch (error) {
      logger.error({ error }, "Failed to delete connector entity");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_ENTITY_DELETE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to delete connector entity"
            )
      );
    }
  }
);

// ── POST /api/connector-entities/:id/rows-by-id ───────────────────────
//
// rowIds write-fallback (#85 Phase 3 slice 5). When a bulk_transform
// SSE event's row payload exceeds BATCH_ROW_PAYLOAD_LIMIT, the
// processor emits rowIds instead of rows. The frontend widget calls
// this endpoint to fetch the rows by entity_record_id, then renders.
//
// Capped at MAX_ROWS_BY_ID (1000) per request to keep the response
// bounded; large batches paginate via repeated calls.

const MAX_ROWS_BY_ID = 1_000;

/**
 * @openapi
 * /api/connector-entities/{id}/rows-by-id:
 *   post:
 *     tags:
 *       - Connector Entities
 *     summary: Fetch wide-table rows by record id
 *     description: >
 *       Used by `bulk-job-progress` widgets to fetch row payloads when the
 *       per-batch SSE event carried `rowIds` instead of `rows` (#85 Phase 3
 *       slice 5; closes the Phase 2 deferral). Capped at 1000 ids per call.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RowsByIdRequestBody'
 *     responses:
 *       200:
 *         description: Rows
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/RowsByIdResponse'
 *       400:
 *         description: BULK_DISPATCH_TOO_MANY_IDS
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Connector entity not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorEntityRouter.post(
  "/:id/rows-by-id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;
      const body = req.body as { ids?: unknown };

      if (
        !Array.isArray(body?.ids) ||
        body.ids.some((x) => typeof x !== "string")
      ) {
        throw new ApiError(
          400,
          ApiCode.BULK_DISPATCH_TOO_MANY_IDS,
          "`ids` must be a non-empty string[]"
        );
      }
      const ids = body.ids as string[];
      if (ids.length === 0) {
        return HttpService.success(res, { rows: [] });
      }
      if (ids.length > MAX_ROWS_BY_ID) {
        throw new ApiError(
          400,
          ApiCode.BULK_DISPATCH_TOO_MANY_IDS,
          `Too many ids; max ${MAX_ROWS_BY_ID} per request`,
          { details: { maxIds: MAX_ROWS_BY_ID, given: ids.length } }
        );
      }

      // Scope + read-capability check.
      const entity = await DbService.repository.connectorEntities.findById(id);
      if (!entity || entity.organizationId !== organizationId) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
          "Connector entity not found"
        );
      }
      // #599: unreadable entity == absent (404).
      if (
        !(await PermissionService.loadSet(req.application!.metadata)).can(
          "resource.read",
          { type: "entity", id, createdBy: entity.createdBy }
        )
      ) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
          "Connector entity not found"
        );
      }

      // Query the wide table by record_id. The drizzle-raw shape uses
      // a parameterized array so we don't have to escape per id.
      const { wideTableRepo } =
        await import("../db/repositories/wide-table.repository.js");
      const { sql } = await import("drizzle-orm");
      const tableName = wideTableRepo.tableName(id).replace(/"/g, '""');
      const result = await db.execute(
        sql.raw(
          `SELECT * FROM "${tableName}" WHERE "entity_record_id" = ANY(ARRAY[${ids
            .map((rid) => `'${rid.replace(/'/g, "''")}'`)
            .join(",")}])`
        )
      );
      const rows = Array.isArray(result)
        ? (result as unknown as Array<Record<string, unknown>>)
        : [];

      return HttpService.success(res, { rows });
    } catch (error) {
      return next(error);
    }
  }
);
