import { Router, Response, NextFunction } from "express";
import { eq, and, inArray, sql, type SQL, type Column } from "drizzle-orm";
import {
  ConnectorInstanceModelFactory,
  RestApiInstanceConfigSchema,
} from "@portalai/core/models";
import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { DbService } from "../services/db.service.js";
import { FavoriteService } from "../services/favorite.service.js";
import {
  connectorDefinitions,
  connectorInstances,
} from "../db/schema/index.js";
import {
  ConnectorInstanceListRequestQuerySchema,
  type ConnectorInstanceListResponsePayload,
  type ConnectorInstanceListWithDefinitionResponsePayload,
  type ConnectorInstanceGetResponsePayload,
  ConnectorInstanceCreateRequestBodySchema,
  ConnectorInstancePatchRequestBodySchema,
  ConnectorInstanceSyncRequestBodySchema,
  TestConnectionRequestBodySchema,
  PreviewEndpointPageRequestBodySchema,
  ProbeEndpointDraftRequestBodySchema,
  SuggestTransformRequestBodySchema,
  type SuggestTransformResponse,
  type ConnectorInstanceCreateResponsePayload,
  type ConnectorInstanceApi,
  type ConnectorInstanceWithDefinitionApi,
  type ConnectorInstanceDeleteResponsePayload,
  type ConnectorInstanceListRequestQuery,
} from "@portalai/core/contracts";
import { encryptCredentials } from "../utils/crypto.util.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { ConnectorInstanceAccessService } from "../services/connector-instance-access.service.js";
import { ObjectCapabilitiesService } from "../services/object-capabilities.service.js";
import { AuditService } from "../services/audit.service.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { JobLockService } from "../services/job-lock.service.js";
import { CuratedViewDeleteService } from "../services/curated-view-delete.service.js";
import { EntityDataDeleteService } from "../services/entity-data-delete.service.js";
import {
  computeIdentityWarnings,
  computeSyncEligible,
  redactInstance,
  redactInstances,
} from "../services/connector-instances.service.js";
import { SyncService } from "../services/sync.service.js";
import {
  endpointNotFoundResult,
  restApiAdapter,
} from "../adapters/rest-api/rest-api.adapter.js";
import jsonata from "jsonata";
import { truncateForPrompt } from "../adapters/rest-api/jsonata-suggest.prompt.js";
import { getJsonataSuggester } from "../adapters/rest-api/jsonata-suggest.ai.js";
import { JsonataSuggestError } from "../adapters/rest-api/jsonata-suggest.types.js";
import { AI_CALL_ERROR_MESSAGES, AiCallError } from "../services/ai.service.js";

import { ilikeContains } from "../utils/filter-sql.util.js";
import { assertAllowedPort } from "../utils/allowed-port.util.js";
import { assertFlagsWithinCeiling } from "../utils/resolve-capabilities.util.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";
import type { Request } from "../types/request.js";
import { createTagAssignmentRouter } from "./tag-assignment.router.js";
import { TagAssignmentService } from "../services/tag-assignment.service.js";

const logger = createLogger({ module: "connector-instance" });

export const connectorInstanceRouter = Router();

// #1070: the object's tags (GET, POST, DELETE /:assignmentId).
connectorInstanceRouter.use(
  "/:connectorInstanceId/tags",
  createTagAssignmentRouter("connector_instance", "connectorInstanceId")
);

/** Map of sortable field names to their Drizzle columns. */
// #756: keyed by the schema's `sortBy` enum, so every value the schema
// accepts has a column and nothing else reaches the lookup.
const SORTABLE_COLUMNS: Record<
  ConnectorInstanceListRequestQuery["sortBy"],
  Column
> = {
  name: connectorInstances.name,
  status: connectorInstances.status,
  created: connectorInstances.created,
};

/**
 * @openapi
 * /api/connector-instances:
 *   get:
 *     tags:
 *       - Connector Instances
 *     summary: List connector instances
 *     description: Returns a paginated, filterable, and sortable list of connector instances.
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
 *           enum: [name, status, created]
 *           default: created
 *         description: Field to sort by
 *       - in: query
 *         name: connectorDefinitionId
 *         schema:
 *           type: string
 *         description: Filter by connector definition ID
 *       - in: query
 *         name: organizationId
 *         schema:
 *           type: string
 *         description: Filter by organization ID
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *         description: Comma-separated list of statuses to filter by (active, inactive, error, pending)
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive search on instance name
 *       - in: query
 *         name: include
 *         schema:
 *           type: string
 *         description: Comma-separated list of related data to include — connectorDefinition
 *       - in: query
 *         name: capability
 *         schema:
 *           type: string
 *         description: Comma-separated list of required capability flags (read, write, sync). Only instances where all specified flags are enabled will be returned.
 *       - { in: query, name: tagIds, required: false, schema: { type: string }, description: "#1070: comma-separated tag ids; only objects carrying any of them. A tag the caller can't read matches nothing." }
 *       - $ref: '#/components/parameters/favoriteFilterParam'
 *     responses:
 *       200:
 *         description: Paginated list of connector instances
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorInstanceListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (CONNECTOR_INSTANCE_INVALID_QUERY)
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
connectorInstanceRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = ConnectorInstanceListRequestQuerySchema.safeParse(
      req.query
    );
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.CONNECTOR_INSTANCE_INVALID_QUERY,
          "Invalid connector instance list query",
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
        connectorDefinitionId,
        status,
        search,
        include,
        capability,
        tagIds: tagIdsRaw,
        favorite,
      } = parsedQuery.data;

      const VALID_CAPABILITIES = ["sync", "read", "write", "push"] as const;

      const filters: SQL[] = [
        eq(
          connectorInstances.organizationId,
          req.application?.metadata.organizationId as string
        ),
      ];

      if (connectorDefinitionId) {
        filters.push(
          eq(connectorInstances.connectorDefinitionId, connectorDefinitionId)
        );
      }
      if (status) {
        const statuses = status
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (statuses.length === 1) {
          filters.push(eq(connectorInstances.status, statuses[0] as never));
        } else if (statuses.length > 1) {
          filters.push(inArray(connectorInstances.status, statuses as never[]));
        }
      }
      if (search) {
        filters.push(ilikeContains(connectorInstances.name, search));
      }
      if (capability) {
        const caps = capability
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const cap of caps) {
          if (
            VALID_CAPABILITIES.includes(
              cap as (typeof VALID_CAPABILITIES)[number]
            )
          ) {
            filters.push(
              sql`${connectorInstances.enabledCapabilityFlags}->>${sql.raw(`'${cap}'`)} = 'true'`
            );
            // #1276: an inactive type writes and pushes nothing, whatever
            // the connection's stored flags say (`resolveCapabilities`).
            if (cap === "write" || cap === "push") {
              filters.push(
                sql`exists (select 1 from ${connectorDefinitions} where ${connectorDefinitions.id} = ${connectorInstances.connectorDefinitionId} and ${connectorDefinitions.isActive} = true)`
              );
            }
          }
        }
      }

      // #630: filter to the connector instances the caller may `read` (a member
      // sees only their own; owner/admin see all — undefined predicate).
      const set = await PermissionService.loadSet(req.application!.metadata);
      const visibility = set.visibilityPredicate("connector_instance", {
        createdByCol: connectorInstances.createdBy,
        idCol: connectorInstances.id,
      });
      if (visibility) filters.push(visibility);
      // #1070: connectors carrying any of the tags the caller can read.
      const tagIds = await TagAssignmentService.readableTagIds(
        set,
        req.application!.metadata.organizationId,
        tagIdsRaw
      );
      if (tagIds) {
        filters.push(
          DbService.repository.entityTagAssignments.taggedWithAny(
            "connector_instance",
            connectorInstances.id,
            tagIds
          )
        );
      }
      // #1072: only the caller's favorites.
      if (favorite === "true") {
        filters.push(
          FavoriteService.onlyFavorites(
            req.application!.metadata,
            "connector_instance",
            connectorInstances.id
          )
        );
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
        DbService.repository.connectorInstances.findMany(where, listOpts),
        DbService.repository.connectorInstances.count(where),
      ]).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to list connector instances"
        );
      });

      // Resolve slug for each row's adapter lookup. When the caller asked
      // for `include=connectorDefinition`, the rows already carry the slug;
      // otherwise we batch-load it from the definition repository so the
      // redaction never falls back to "unknown adapter" on a slug that's
      // actually registered.
      const definitionIds = Array.from(
        new Set(data.map((r) => r.connectorDefinitionId))
      );
      const definitions = definitionIds.length
        ? await DbService.repository.connectorDefinitions.findMany(
            inArray(connectorDefinitions.id, definitionIds)
          )
        : [];
      const slugByDefinitionId = new Map(
        definitions.map((d) => [d.id, d.slug])
      );
      const redacted = redactInstances(
        data as unknown as Parameters<typeof redactInstances>[0],
        slugByDefinitionId
      );
      const tagsByInstance = include_?.includes("tags")
        ? await TagAssignmentService.tagsForTargets(
            set,
            "connector_instance",
            data.map((row) => row.id)
          )
        : null;
      const rows = tagsByInstance
        ? redacted.map((row) => ({
            ...row,
            tags: tagsByInstance.get(row.id) ?? [],
          }))
        : redacted;

      return HttpService.success<
        | ConnectorInstanceListResponsePayload
        | ConnectorInstanceListWithDefinitionResponsePayload
      >(res, {
        // #688: each row with the caller's capabilities.
        connectorInstances: ObjectCapabilitiesService.attach(
          set,
          "connector_instance",
          // #1072: the caller's star on each row.
          await FavoriteService.attach(
            req.application!.metadata,
            "connector_instance",
            rows as unknown as Array<{ id: string; createdBy: string }>
          )
        ) as unknown as ConnectorInstanceListWithDefinitionResponsePayload["connectorInstances"],
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error({ error }, "Failed to list connector instances");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to list connector instances"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{id}:
 *   get:
 *     tags:
 *       - Connector Instances
 *     summary: Get a connector instance by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     responses:
 *       200:
 *         description: Connector instance found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorInstanceGetResponse'
 *       404:
 *         description: Connector instance not found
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
connectorInstanceRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      logger.info({ id }, "GET /api/connector-instances/:id called");

      const connectorInstance = await DbService.repository.connectorInstances
        .findById(id)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to fetch connector instance"
          );
        });

      // #630: org-scope + per-object read. An out-of-org or unreadable instance
      // is indistinguishable from absent (404) — closing a pre-existing
      // cross-tenant read gap while wiring the object gate.
      const ctx = req.application!.metadata;
      if (
        !connectorInstance ||
        connectorInstance.organizationId !== ctx.organizationId
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }
      const set = await PermissionService.loadSet(ctx);
      if (
        !set.can("resource.read", {
          type: "connector_instance",
          id,
          createdBy: connectorInstance.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }

      // #1072: the caller's star, alongside the definition read.
      const [connectorDefinition, isFavorite] = await Promise.all([
        DbService.repository.connectorDefinitions
          .findById(connectorInstance.connectorDefinitionId)
          .catch(() => null),
        FavoriteService.isFavorite(ctx, "connector_instance", id),
      ]);

      // Only resolve syncEligible / identityWarnings for sync-capable
      // connectors. For sandbox/file-upload (and anything else without
      // `sync` in `capabilityFlags`), the detail view has no sync button
      // so the fields stay `undefined` and we skip the adapter calls.
      const supportsSync = connectorDefinition?.capabilityFlags?.sync === true;
      const [syncEligible, identityWarnings] =
        supportsSync && connectorDefinition
          ? await Promise.all([
              computeSyncEligible(
                connectorInstance as unknown as Parameters<
                  typeof computeSyncEligible
                >[0],
                connectorDefinition.slug
              ),
              computeIdentityWarnings(
                connectorInstance as unknown as Parameters<
                  typeof computeIdentityWarnings
                >[0],
                connectorDefinition.slug
              ),
            ])
          : [undefined, undefined];

      return HttpService.success<ConnectorInstanceGetResponsePayload>(res, {
        connectorInstance: {
          ...(redactInstance({
            instance: connectorInstance as unknown as Parameters<
              typeof redactInstance
            >[0]["instance"],
            slug: connectorDefinition?.slug ?? "",
            connectorDefinition: connectorDefinition ?? null,
            syncEligible,
            identityWarnings,
          }) as unknown as ConnectorInstanceWithDefinitionApi),
          // #688: the caller's capabilities on the instance.
          capabilities: ObjectCapabilitiesService.for(
            set,
            "connector_instance",
            connectorInstance
          ),
          isFavorite,
        },
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch connector instance");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch connector instance"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{id}/impact:
 *   get:
 *     tags:
 *       - Connector Instances
 *     summary: Get deletion impact for a connector instance
 *     description: >
 *       Returns counts of all associated objects that would be affected
 *       if this connector instance were deleted — including the curated
 *       views over its entities, which the delete removes (#802). Used for
 *       pre-flight confirmation in the delete dialog.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     responses:
 *       200:
 *         description: Impact counts
 *       404:
 *         description: Connector instance not found
 *       500:
 *         description: Internal server error
 */
connectorInstanceRouter.get(
  "/:id/impact",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;

      const existing =
        await DbService.repository.connectorInstances.findById(id);
      // #630: org-scope + per-object read — the impact counts are as sensitive
      // as the detail, so an out-of-org or unreadable instance is 404.
      if (!existing || existing.organizationId !== ctx.organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }
      if (
        !(await PermissionService.loadSet(ctx)).can("resource.read", {
          type: "connector_instance",
          id,
          createdBy: existing.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }

      const entities =
        await DbService.repository.connectorEntities.findByConnectorInstanceId(
          id
        );
      const entityIds = entities.map((e) => e.id);

      const [
        entityRecords,
        fieldMappings,
        entityTagAssignments,
        entityGroupMembers,
        stations,
        curatedViews,
      ] = await Promise.all([
        DbService.repository.entityRecords.countByConnectorEntityIds(entityIds),
        DbService.repository.fieldMappings.countByConnectorEntityIds(entityIds),
        // #1070: the entities', the connector's own and its views' tags.
        TagAssignmentService.countRemovedByDelete(ctx.organizationId, {
          entityIds,
          connectorInstanceIds: [id],
        }),
        DbService.repository.entityGroupMembers.countByConnectorEntityIds(
          entityIds
        ),
        DbService.repository.stationInstances.countByConnectorInstanceId(id),
        // #802: every view the delete removes, readable or not.
        DbService.repository.curatedViews.countByConnectorEntityIds(
          ctx.organizationId,
          entityIds
        ),
      ]);

      return HttpService.success(res, {
        connectorEntities: entities.length,
        entityRecords,
        fieldMappings,
        entityTagAssignments,
        entityGroupMembers,
        stations,
        curatedViews,
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch connector instance impact");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch connector instance impact"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{id}/running-jobs:
 *   get:
 *     tags: [Connector Instances]
 *     summary: List non-terminal jobs locking this connector instance
 *     description: |
 *       Returns every `connector_sync` / `layout_plan_commit` job whose
 *       metadata references this instance and is in a non-terminal status
 *       (`pending` / `active` / `awaiting_confirmation` / `stalled`). Drives
 *       the connector-instance lock chip + disabled mutation buttons.
 *       Empty array means the instance is free to mutate.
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
 *       404:
 *         description: Connector instance not found
 */
connectorInstanceRouter.get(
  "/:id/running-jobs",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;

      const existing =
        await DbService.repository.connectorInstances.findById(id);
      if (!existing || existing.organizationId !== organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }
      // #630: a member sees running jobs only for an instance they can read.
      if (
        !(await PermissionService.loadSet(req.application!.metadata)).can(
          "resource.read",
          {
            type: "connector_instance",
            id,
            createdBy: existing.createdBy,
          }
        )
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }

      const runningJobs = await JobLockService.findRunning(
        [{ kind: "connectorInstance", id }],
        organizationId
      );
      return HttpService.success(res, { runningJobs });
    } catch (error) {
      logger.error(
        { error },
        "Failed to fetch running jobs for connector instance"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_FETCH_FAILED,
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
 * /api/connector-instances:
 *   post:
 *     tags:
 *       - Connector Instances
 *     summary: Create a connector instance
 *     description: Creates a new connector instance for a given definition and organization.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - connectorDefinitionId
 *               - organizationId
 *               - name
 *             properties:
 *               connectorDefinitionId:
 *                 type: string
 *               organizationId:
 *                 type: string
 *               name:
 *                 type: string
 *               config:
 *                 type: [object, "null"]
 *               credentials:
 *                 type: [object, "null"]
 *     responses:
 *       403:
 *         description: The caller can't create connector instances, or the body names an organization other than the caller's (#685)
 *       201:
 *         description: Connector instance created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ConnectorInstanceCreateResponse'
 *       400:
 *         description: Invalid request body, a REST `config.baseUrl` that isn't a URL (REST_API_INVALID_CONFIG), or one on a port other than 80 or 443 (REST_API_URL_PORT_NOT_ALLOWED, #1163)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Connector definition not found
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
connectorInstanceRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ConnectorInstanceCreateRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD,
            "Invalid connector instance payload",
            parsed.error
          )
        );
      }

      const {
        connectorDefinitionId,
        organizationId,
        name,
        status,
        enabledCapabilityFlags,
        config,
        credentials,
      } = parsed.data;

      // #685: the instance is created in the caller's org. This handler used
      // to write to whatever organizationId the body named, so any
      // authenticated user could plant an instance (credentials included) in
      // another org. A body org that isn't the caller's is refused, and
      // creating is an owned write.
      const caller = req.application!.metadata;
      if (organizationId !== caller.organizationId) {
        return next(
          new ApiError(
            403,
            // #711: a tenancy refusal, not a missing permission.
            ApiCode.ORGANIZATION_MISMATCH,
            "You can only create connector instances in your current organization"
          )
        );
      }
      await ConnectorInstanceAccessService.assertCanCreate(caller);

      // #1163: a REST base URL is a URL on port 80 or 443, refused before the
      // instance is written. Other connectors carry no baseUrl. The port rule
      // skips a URL it can't parse, so the URL itself is checked first: one
      // that isn't a URL would otherwise be stored and fail every sync.
      if (config && typeof config === "object" && "baseUrl" in config) {
        const baseUrlParsed = RestApiInstanceConfigSchema.pick({
          baseUrl: true,
        }).safeParse(config);
        if (!baseUrlParsed.success) {
          return next(
            invalidPayload(
              ApiCode.REST_API_INVALID_CONFIG,
              "Invalid REST connection config",
              baseUrlParsed.error
            )
          );
        }
        assertAllowedPort(
          baseUrlParsed.data.baseUrl,
          ApiCode.REST_API_URL_PORT_NOT_ALLOWED
        );
      }

      // Verify the connector definition exists
      const definition = await DbService.repository.connectorDefinitions
        .findById(connectorDefinitionId)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.CONNECTOR_DEFINITION_FETCH_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to fetch connector definition"
          );
        });
      if (!definition) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_DEFINITION_NOT_FOUND,
            "Connector definition not found"
          )
        );
      }

      const auth0Id = req.auth?.payload.sub as string;
      const user = await DbService.repository.users
        .findByAuth0Id(auth0Id)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.CONNECTOR_INSTANCE_USER_NOT_FOUND,
            error instanceof Error ? error.message : "Failed to fetch user"
          );
        });
      if (!user) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_USER_NOT_FOUND,
            "User not found"
          )
        );
      }

      // #1276: no new connection of a type the install doesn't offer.
      ConnectorTypePolicy.assertActive(definition);

      // #1276: a flag above the type's ceiling is refused, as on edit.
      assertFlagsWithinCeiling(
        definition.capabilityFlags,
        enabledCapabilityFlags
      );

      // Inherit capability flags from the definition by default. Callers
      // can opt out of one or more capabilities by sending an explicit
      // `enabledCapabilityFlags` object — anything they omit then falls
      // back to the definition's value here, NOT to `false`. This keeps
      // the typical create call flag-free while still allowing partial
      // overrides at creation time.
      const inheritedCapabilityFlags = {
        ...definition.capabilityFlags,
        ...(enabledCapabilityFlags ?? {}),
      };

      const factory = new ConnectorInstanceModelFactory();
      const model = factory.create(user.id);
      model.update({
        connectorDefinitionId,
        organizationId,
        name,
        status,
        config: config ?? null,
        credentials: credentials ? encryptCredentials(credentials) : null,
        lastSyncAt: null,
        lastErrorMessage: null,
        enabledCapabilityFlags: inheritedCapabilityFlags,
      });

      const connectorInstance = await DbService.repository.connectorInstances
        .create(model.parse())
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.CONNECTOR_INSTANCE_CREATE_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to create connector instance"
          );
        });

      logger.info(
        { id: connectorInstance.id, connectorDefinitionId, organizationId },
        "Connector instance created"
      );

      // #575: audit credential provisioning (only when credentials were set;
      // post-commit, fail-open). The secret value is never recorded.
      if (credentials) {
        void AuditService.record({
          ...auditContextFromRequest(req),
          action: "connector.credential.create",
          targetType: "connector_instance",
          targetId: connectorInstance.id,
        });
      }

      return HttpService.success<ConnectorInstanceCreateResponsePayload>(
        res,
        {
          connectorInstance: redactInstance({
            instance: connectorInstance as unknown as Parameters<
              typeof redactInstance
            >[0]["instance"],
            slug: definition?.slug ?? "",
          }) as unknown as ConnectorInstanceApi,
        },
        201
      );
    } catch (error) {
      logger.error({ error }, "Failed to create connector instance");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_CREATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to create connector instance"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/probe-endpoint-draft:
 *   post:
 *     tags:
 *       - REST API Endpoints
 *     summary: Probe + infer columns for a draft (pre-commit) endpoint
 *     description: >
 *       Pure-compute pre-commit probe used by the REST API workflow's
 *       step 3 ("Probe & review"). Synthesizes a ProbeContext from the
 *       request body (no persisted ConnectorInstance or ApiEndpoint
 *       row) and runs the same inner pipeline as the post-commit
 *       discoverColumns route — fetch page 1, slice to 25 records,
 *       heuristic inference, optional AI-assist classifier, optional
 *       JSONata transform. Credentials live for the request duration
 *       only and are never persisted. The 60-second in-process probe
 *       cache is keyed on a canonical hash of all probe-relevant
 *       inputs so back / forward navigation in the workflow within
 *       the cache window is free.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ProbeEndpointDraftRequestBody'
 *     responses:
 *       409:
 *         description: The install doesn't offer the REST API connector type (CONNECTOR_TYPE_NOT_OFFERED, #1276)
 *       403:
 *         description: The caller can't create connector instances, or the body names an organization other than the caller's (#685)
 *       200:
 *         description: Probe completed (possibly with degradation)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, payload]
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/DiscoverColumnsResult'
 *       400:
 *         description: Invalid body (Zod validation failure), or a `baseUrl` on a port other than 80 or 443 (REST_API_URL_PORT_NOT_ALLOWED, #1163)
 *       500:
 *         description: Internal server error
 */
connectorInstanceRouter.post(
  "/probe-endpoint-draft",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // #685: drafting an endpoint is part of creating a connector
      // instance, so it needs the same owned create.
      await PermissionService.check(
        req.application!.metadata,
        "resource.write",
        {
          type: "connector_instance",
          createdBy: req.application!.metadata.userId,
        }
      );
      // #1276: drafting reaches the customer's host (and the AI model), so
      // an install that doesn't offer REST APIs makes no such call.
      await ConnectorTypePolicy.assertSlugActive("rest-api");
      const { organizationId } = req.application!.metadata;

      const parsed = ProbeEndpointDraftRequestBodySchema.safeParse(
        req.body ?? {}
      );
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid probe-endpoint-draft body",
          parsed.error
        );
      }
      // #1163: the draft's base URL uses port 80 or 443, before any fetch.
      assertAllowedPort(
        parsed.data.baseUrl,
        ApiCode.REST_API_URL_PORT_NOT_ALLOWED
      );

      const result = await restApiAdapter.probeEndpointDraft(
        organizationId,
        parsed.data,
        await PermissionService.loadSet(req.application!.metadata)
      );
      return HttpService.success(res, result, 200);
    } catch (error) {
      logger.error({ error }, "probe-endpoint-draft failed");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to probe endpoint draft: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/preview-endpoint-page:
 *   post:
 *     tags:
 *       - REST API Endpoints
 *     summary: Fetch the raw first-page response for a draft endpoint
 *     description: >
 *       Companion to probe-endpoint-draft for the Add-endpoint form's
 *       Preview pane. Fetches page 1 against the draft endpoint config
 *       and returns the raw response body (capped at 256 KB) so the
 *       form can render formatted JSON + drive client-side feedback
 *       on the records-path / JSONata-transform configuration. Skips
 *       inference and classification — strict subset of the probe
 *       pipeline. Credentials live for the request duration only.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PreviewEndpointPageRequestBody'
 *     responses:
 *       409:
 *         description: The install doesn't offer the REST API connector type (CONNECTOR_TYPE_NOT_OFFERED, #1276)
 *       403:
 *         description: The caller can't create connector instances, or the body names an organization other than the caller's (#685)
 *       200:
 *         description: Page 1 fetched
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, payload]
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PreviewEndpointPageResponse'
 *       400:
 *         description: Invalid body (Zod validation failure), or a `baseUrl` on a port other than 80 or 443 (REST_API_URL_PORT_NOT_ALLOWED, #1163)
 *       500:
 *         description: Internal server error
 */
connectorInstanceRouter.post(
  "/preview-endpoint-page",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // #685: drafting an endpoint is part of creating a connector
      // instance, so it needs the same owned create.
      await PermissionService.check(
        req.application!.metadata,
        "resource.write",
        {
          type: "connector_instance",
          createdBy: req.application!.metadata.userId,
        }
      );
      // #1276: drafting reaches the customer's host (and the AI model), so
      // an install that doesn't offer REST APIs makes no such call.
      await ConnectorTypePolicy.assertSlugActive("rest-api");
      const { organizationId } = req.application!.metadata;

      const parsed = PreviewEndpointPageRequestBodySchema.safeParse(
        req.body ?? {}
      );
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid preview-endpoint-page body",
          parsed.error
        );
      }
      // #1163: the draft's base URL uses port 80 or 443, before any fetch.
      assertAllowedPort(
        parsed.data.baseUrl,
        ApiCode.REST_API_URL_PORT_NOT_ALLOWED
      );

      const result = await restApiAdapter.previewEndpointPage(
        organizationId,
        parsed.data
      );
      return HttpService.success(res, result, 200);
    } catch (error) {
      logger.error({ error }, "preview-endpoint-page failed");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to preview endpoint: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/suggest-transform:
 *   post:
 *     tags:
 *       - REST API Endpoints
 *     summary: AI-suggest a JSONata transform expression for a sample response
 *     description: >
 *       Single-shot AI-assist for the JSONata transform editor in the
 *       Add-endpoint form. Takes a sample HTTP response (already captured
 *       via preview-endpoint-page) plus an optional natural-language
 *       hint, and returns a JSONata expression that produces flat record
 *       objects from that sample. The route never makes an upstream HTTP
 *       call — credentials are not in the body.
 *
 *       Validate-then-retry orchestration: the server runs the suggested
 *       expression through `applyTransform` against the full sample and
 *       checks that the result is a non-empty array of plain objects.
 *       If validation fails, the suggester is invoked once more with
 *       the prior failure injected into the prompt. If both attempts
 *       fail, the second expression is returned with a `warning` field
 *       populated; the textarea is still populated on the client and
 *       the warning surfaces inline.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/SuggestTransformRequestBody'
 *     responses:
 *       409:
 *         description: The install doesn't offer the REST API connector type (CONNECTOR_TYPE_NOT_OFFERED, #1276)
 *       403:
 *         description: The caller can't create connector instances, or the body names an organization other than the caller's (#685)
 *       200:
 *         description: Suggestion returned (with or without a warning).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, payload]
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/SuggestTransformResponse'
 *       400:
 *         description: Invalid body (Zod validation failure) — REST_API_INVALID_CONFIG.
 *       401:
 *         description: Auth missing or invalid.
 *       502:
 *         description: Haiku suggester failed — REST_API_TRANSFORM_SUGGEST_FAILED.
 *       500:
 *         description: Internal server error.
 */
connectorInstanceRouter.post(
  "/suggest-transform",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // #685: drafting an endpoint is part of creating a connector
      // instance, so it needs the same owned create.
      await PermissionService.check(
        req.application!.metadata,
        "resource.write",
        {
          type: "connector_instance",
          createdBy: req.application!.metadata.userId,
        }
      );
      // #1276: drafting reaches the customer's host (and the AI model), so
      // an install that doesn't offer REST APIs makes no such call.
      await ConnectorTypePolicy.assertSlugActive("rest-api");
      const parsed = SuggestTransformRequestBodySchema.safeParse(
        req.body ?? {}
      );
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid suggest-transform body",
          parsed.error
        );
      }
      const { promptHint, sampleResponse } = parsed.data;

      const { organizationId } = req.application!.metadata;
      const truncated = truncateForPrompt(sampleResponse);
      const suggester = getJsonataSuggester();
      const started = Date.now();

      // Attempt 1
      const first = await suggester.suggest({
        sampleResponse: truncated,
        organizationId,
        promptHint,
      });
      const v1 = await validateSuggestion(first.expression, sampleResponse);
      if (v1.valid) {
        logger.info(
          {
            event: "rest-api.transform-suggest",
            attempts: 1,
            validatedFirstAttempt: true,
            warningReturned: false,
            latencyMs: Date.now() - started,
            hadHint: !!promptHint,
          },
          "transform suggestion succeeded on first attempt"
        );
        const payload: SuggestTransformResponse = {
          expression: first.expression,
          warning: null,
          model: first.model,
        };
        return HttpService.success(res, payload, 200);
      }

      // Attempt 2 — feed the failure back through the prompt.
      const second = await suggester.suggest({
        sampleResponse: truncated,
        organizationId,
        promptHint,
        previousAttempt: {
          expression: first.expression,
          error: v1.reason,
        },
      });
      const v2 = await validateSuggestion(second.expression, sampleResponse);
      if (v2.valid) {
        logger.info(
          {
            event: "rest-api.transform-suggest",
            attempts: 2,
            validatedFirstAttempt: false,
            warningReturned: false,
            latencyMs: Date.now() - started,
            hadHint: !!promptHint,
          },
          "transform suggestion succeeded on retry"
        );
        const payload: SuggestTransformResponse = {
          expression: second.expression,
          warning: null,
          model: second.model,
        };
        return HttpService.success(res, payload, 200);
      }

      // Both attempts produced an expression that failed validation.
      // Return the second expression with the validation warning; the
      // client still populates the textarea and surfaces the warning
      // inline.
      const validationMessage = v2.reason;
      logger.info(
        {
          event: "rest-api.transform-suggest",
          attempts: 2,
          validatedFirstAttempt: false,
          warningReturned: true,
          latencyMs: Date.now() - started,
          hadHint: !!promptHint,
          warningMessage: validationMessage,
        },
        "transform suggestion returned a warning after retry"
      );
      const payload: SuggestTransformResponse = {
        expression: second.expression,
        warning: { kind: "validation-failed", message: validationMessage },
        model: second.model,
      };
      return HttpService.success(res, payload, 200);
    } catch (error) {
      if (error instanceof JsonataSuggestError) {
        logger.warn(
          {
            event: "rest-api.transform-suggest.error",
            reason: error.reason,
            cause: error.message,
          },
          "jsonata suggester failed"
        );
        // #1172: the client gets the AI service's fixed copy, never the
        // provider's text. A response that failed our own schema check is
        // an unusable answer.
        const message =
          error.cause instanceof AiCallError
            ? error.cause.message
            : AI_CALL_ERROR_MESSAGES.invalid_output;
        return next(
          new ApiError(
            502,
            ApiCode.REST_API_TRANSFORM_SUGGEST_FAILED,
            message,
            { reason: error.reason }
          )
        );
      }
      logger.error({ error }, "suggest-transform failed");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to suggest transform: ${(error as Error).message}`
            )
      );
    }
  }
);

type SuggestionValidation = { valid: true } | { valid: false; reason: string };

/**
 * Strict validation for a suggested JSONata expression against the
 * full (untruncated) sample response.
 *
 * Does NOT go through `applyTransform`: that utility's wrap-to-array
 * coercion (`primitive → [{value: prim}]`) would mask the very
 * failure mode this validator is meant to catch (an expression like
 * `$count(data)` returns a primitive, which is useless as a transform
 * but would pass the strict-array-of-objects check on the *coerced*
 * shape). Calls JSONata directly so the validator sees the raw
 * evaluation result.
 *
 * Returns a discriminated result so the route can both gate the
 * happy-path and inject the failure reason into the retry prompt /
 * the response warning.
 */
async function validateSuggestion(
  expression: string,
  response: unknown
): Promise<SuggestionValidation> {
  let compiled: ReturnType<typeof jsonata>;
  try {
    compiled = jsonata(expression);
  } catch (err) {
    return {
      valid: false,
      reason: `JSONata parse error: ${(err as Error).message}`,
    };
  }
  let evaluated: unknown;
  try {
    evaluated = await compiled.evaluate(response);
  } catch (err) {
    return {
      valid: false,
      reason: `JSONata runtime error: ${(err as Error).message}`,
    };
  }
  if (!Array.isArray(evaluated)) {
    return {
      valid: false,
      reason: `the expression returned a non-array result (got ${
        evaluated === null ? "null" : typeof evaluated
      }); each suggestion must produce an array of plain objects`,
    };
  }
  if (evaluated.length === 0) {
    return {
      valid: false,
      reason:
        "the expression returned 0 records; the response shape needs an expression that produces at least one record",
    };
  }
  if (
    !evaluated.every(
      (r) => typeof r === "object" && r !== null && !Array.isArray(r)
    )
  ) {
    return {
      valid: false,
      reason:
        "the expression returned non-object records (got primitives or nested arrays); each record must be a plain object",
    };
  }
  return { valid: true };
}

/**
 * @openapi
 * /api/connector-instances/{id}:
 *   delete:
 *     tags:
 *       - Connector Instances
 *     summary: Delete a connector instance
 *     description: >
 *       Soft-deletes a connector instance and, in the same request, its
 *       connector entities, field mappings, tag assignments, group members
 *       and the curated views over its entities (#802); hard-deletes its
 *       station_instances join rows. The records and wide tables are removed
 *       in the background by the `entity_data_delete` job named in
 *       `recordsJobId`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     responses:
 *       200:
 *         description: Connector instance deleted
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
 *                     recordsJobId:
 *                       type: [string, "null"]
 *                       description: The entity_data_delete job removing the records; null when the instance had no entities (#802)
 *       404:
 *         description: Connector instance not found
 *       500:
 *         description: Internal server error
 */
connectorInstanceRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId, organizationId } = req.application!.metadata;

      // #630: a member may delete only their own instance; owner/admin any.
      // #713: one the caller can't read answers 404, like its GET.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        organizationId,
        "connector_instance",
        await DbService.repository.connectorInstances.findById(id),
        "delete",
        () =>
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
      );

      // #769: refused while a running job holds the connector or any of its
      // entities.
      const recordsJob = await JobLockService.withUnlocked(
        { kind: "connectorInstance", id },
        { organizationId },
        async (tx) => {
          // #802: claim the instance first (its soft delete, with its layout
          // plans). Its row lock makes a concurrent delete of the same
          // instance wait here, and once this commits that delete finds it
          // already deleted: a 404 that rolls back, instead of a second
          // cascade and a second records job.
          const claimed =
            await DbService.repository.connectorInstances.softDelete(
              id,
              userId,
              tx
            );
          if (!claimed) {
            throw new ApiError(
              404,
              ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
              "Connector instance not found"
            );
          }

          // Hard-delete station_instances join rows (unlink from stations)
          await DbService.repository.stationInstances.hardDeleteByConnectorInstanceId(
            id,
            tx
          );

          // #1070: the instance's own tags go with it (its entities' and
          // views' tags go with them below).
          await DbService.repository.entityTagAssignments.softDeleteByTargets(
            "connector_instance",
            [id],
            userId,
            tx
          );
          // #1072: every user's favorites of it (its views' go with them
          // below, through CuratedViewDeleteService).
          await DbService.repository.favorites.hardDeleteByTargets(
            "connector_instance",
            [id],
            tx
          );

          // Find all connector entities for this instance
          const entities =
            await DbService.repository.connectorEntities.findByConnectorInstanceId(
              id,
              tx
            );
          const entityIds = entities.map((e) => e.id);

          if (entityIds.length > 0) {
            // #802: the views over every entity go too — with their
            // projection rows, station attachments and grants — or they'd
            // stay listed, stay on their stations, and 500 on open.
            const viewIds =
              await CuratedViewDeleteService.findIdsByConnectorEntityIds(
                organizationId,
                entityIds,
                tx
              );
            await CuratedViewDeleteService.deleteByIds(
              organizationId,
              viewIds,
              userId,
              tx
            );

            // Soft-delete leaf records first, then entities
            await Promise.all([
              DbService.repository.entityGroupMembers.softDeleteByConnectorEntityIds(
                entityIds,
                userId,
                tx
              ),
              DbService.repository.entityTagAssignments.softDeleteByTargets(
                "entity",
                entityIds,
                userId,
                tx
              ),
              DbService.repository.fieldMappings.softDeleteByConnectorEntityIds(
                entityIds,
                userId,
                tx
              ),
            ]);

            await DbService.repository.connectorEntities.softDeleteByConnectorInstanceId(
              id,
              userId,
              tx
            );
          }

          // #802: the records and each entity's er__<id> wide table (#423)
          // go off-request — 400K+ records took longer than a request may.
          // The job row lands in this transaction; it's queued after commit.
          if (entityIds.length === 0) return null;
          return EntityDataDeleteService.insertJob(
            {
              organizationId,
              userId,
              connectorEntityIds: entityIds,
              connectorInstanceId: id,
            },
            tx
          );
        }
      );
      if (recordsJob) EntityDataDeleteService.dispatch(recordsJob);

      logger.info(
        { id, recordsJobId: recordsJob?.id ?? null },
        "Connector instance deleted"
      );
      return HttpService.success<ConnectorInstanceDeleteResponsePayload>(res, {
        id,
        recordsJobId: recordsJob?.id ?? null,
      });
    } catch (error) {
      logger.error({ error }, "Failed to delete connector instance");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_DELETE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to delete connector instance"
            )
      );
    }
  }
);

/** @see ConnectorInstancePatchRequestBodySchema in @portalai/core/contracts */

/**
 * @openapi
 * /api/connector-instances/{id}:
 *   patch:
 *     tags:
 *       - Connector Instances
 *     summary: Update a connector instance
 *     description: Partially updates a connector instance (e.g. rename).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *                 minLength: 1
 *               enabledCapabilityFlags:
 *                 type: [object, "null"]
 *                 properties:
 *                   read:
 *                     type: boolean
 *                   write:
 *                     type: boolean
 *     responses:
 *       200:
 *         description: Connector instance updated
 *       400:
 *         description: Invalid request body
 *       404:
 *         description: Connector instance not found
 *       500:
 *         description: Internal server error
 */
connectorInstanceRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId, organizationId } = req.application!.metadata;

      const parsed = ConnectorInstancePatchRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD,
            "Invalid connector instance payload",
            parsed.error
          )
        );
      }

      // #630: a member may edit only their own instance; owner/admin any.
      // #713: one the caller can't read answers 404, like its GET.
      const existing = ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        organizationId,
        "connector_instance",
        await DbService.repository.connectorInstances.findById(id),
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
      );

      // #1276: a connection of a type the install doesn't offer can't be
      // changed (deleting it stays open).
      const definition =
        await DbService.repository.connectorDefinitions.findById(
          existing.connectorDefinitionId
        );
      if (definition) ConnectorTypePolicy.assertActive(definition);

      // Validate enabledCapabilityFlags against the definition's ceiling
      // (#1276: the same check create runs).
      if (parsed.data.enabledCapabilityFlags) {
        assertFlagsWithinCeiling(
          definition?.capabilityFlags ?? {},
          parsed.data.enabledCapabilityFlags
        );
      }

      const updateData: Record<string, unknown> = {
        name: parsed.data.name,
        updatedBy: userId,
      };
      if (parsed.data.enabledCapabilityFlags !== undefined) {
        updateData.enabledCapabilityFlags = parsed.data.enabledCapabilityFlags;
      }

      // #769: refused while a running job holds the connector or any of its
      // entities.
      const updated = await JobLockService.withUnlocked(
        { kind: "connectorInstance", id },
        { organizationId },
        (tx) =>
          DbService.repository.connectorInstances.update(id, updateData, tx)
      );

      logger.info({ id }, "Connector instance updated");
      const updatedDefinition = updated
        ? await DbService.repository.connectorDefinitions.findById(
            updated.connectorDefinitionId
          )
        : null;
      return HttpService.success(res, {
        connectorInstance: updated
          ? (redactInstance({
              instance: updated as unknown as Parameters<
                typeof redactInstance
              >[0]["instance"],
              slug: updatedDefinition?.slug ?? "",
            }) as unknown as ConnectorInstanceApi)
          : null,
      });
    } catch (error) {
      logger.error({ error }, "Failed to update connector instance");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_UPDATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to update connector instance"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{id}/sync:
 *   post:
 *     tags:
 *       - Connector Instances
 *     summary: Trigger a manual sync for a connector instance
 *     description: >
 *       Enqueues a `connector_sync` BullMQ job. The processor resolves
 *       the appropriate adapter (gsheets, future SQL, etc.) via the
 *       connector definition's slug and dispatches its `syncInstance`
 *       pipeline. Returns the jobId so the client can subscribe to its
 *       SSE stream for progress.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ConnectorInstanceSyncRequestBody'
 *     responses:
 *       202:
 *         description: Sync job enqueued
 *       400:
 *         description: >
 *           CONNECTOR_INSTANCE_INVALID_PAYLOAD (the body carries a key; the
 *           route takes none), or the connector type does not support sync
 *       404:
 *         description: Instance not found, or eligibility prerequisites missing
 *       409:
 *         description: >
 *           Sync already running for this instance, or the adapter's
 *           eligibility gate refused the sync
 *       500:
 *         description: Internal server error
 */
/**
 * @openapi
 * /api/connector-instances/{id}/test-connection:
 *   post:
 *     tags:
 *       - Connector Instances
 *     summary: Run an adapter-specific dry-run / reachability check
 *     description: >
 *       Delegates to `ConnectorAdapter.testConnection` when the
 *       instance's adapter implements it (REST API today). Read-only —
 *       enqueues no job and writes no records. Returns the adapter's
 *       `TestConnectionResult` verbatim as the 200 body; `ok: false`
 *       indicates a successful check that itself reported failure. An
 *       endpoint the caller can't read (#780) answers exactly like one that
 *       isn't on the instance: `ok: false`, REST_API_ENDPOINT_NOT_FOUND.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TestConnectionRequestBody'
 *     responses:
 *       200:
 *         description: >
 *           Adapter `TestConnectionResult` — `ok: true` carries the
 *           first 5 sample records; `ok: false` carries an error code
 *           + message + optional details so the user can fix the
 *           config. Both shapes arrive as HTTP 200 — `ok: false` is
 *           the check reporting failure, not the route failing.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, payload]
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/TestConnectionResult'
 *       400:
 *         description: >
 *           CONNECTOR_INSTANCE_INVALID_PAYLOAD — the body carries a key
 *           the schema doesn't define (#775)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: >
 *           CONNECTOR_INSTANCE_NOT_FOUND (no such instance for this org)
 *           or TEST_CONNECTION_NOT_SUPPORTED (adapter doesn't implement
 *           the method).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Unexpected error in the adapter
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
connectorInstanceRouter.post(
  "/:id/test-connection",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;

      // #630: test-connection exercises the instance's stored config — gate it
      // on object read (a member can test only an instance they can see).
      const existing =
        await DbService.repository.connectorInstances.findById(id);
      if (!existing || existing.organizationId !== organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }
      const permissions = await PermissionService.loadSet(
        req.application!.metadata
      );
      if (
        !permissions.can("resource.read", {
          type: "connector_instance",
          id,
          createdBy: existing.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
        );
      }

      // #775: strict, so an unknown key is a 400 naming it rather than a
      // parameter the adapter silently ignores. Checked after the read
      // check (404 first) and before any adapter work.
      const parsed = TestConnectionRequestBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD,
          "Invalid test-connection payload",
          parsed.error
        );
      }

      const { instance, slug, adapter } = await SyncService.resolveAdapter(
        id,
        organizationId
      );

      if (!adapter?.testConnection) {
        throw new ApiError(
          404,
          ApiCode.TEST_CONNECTION_NOT_SUPPORTED,
          `Connector type "${slug}" does not support test-connection`
        );
      }

      // #780: an endpoint is an entity with its own read permission, and the
      // test returns its live records. One the caller can't read is answered
      // exactly as one that isn't on the instance.
      const { endpointEntityId } = parsed.data;
      if (endpointEntityId) {
        const entity =
          await DbService.repository.connectorEntities.findById(
            endpointEntityId
          );
        if (
          entity &&
          entity.organizationId === organizationId &&
          entity.connectorInstanceId === id &&
          !permissions.can("resource.read", {
            type: "entity",
            id: entity.id,
            createdBy: entity.createdBy,
          })
        ) {
          return HttpService.success(
            res,
            endpointNotFoundResult(endpointEntityId, id),
            200
          );
        }
      }

      const result = await adapter.testConnection(
        instance as never,
        parsed.data
      );

      return HttpService.success(res, result, 200);
    } catch (error) {
      // A refusal (an ApiError) is logged by the app's error handler; only
      // an unexpected failure is this route's to report (#772).
      if (!(error instanceof ApiError)) {
        logger.error({ error }, "Failed to run test-connection");
      }
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.CONNECTOR_INSTANCE_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to run test-connection"
            )
      );
    }
  }
);

connectorInstanceRouter.post(
  "/:id/sync",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId, organizationId } = req.application!.metadata;

      // #630: a sync mutates the instance's records — gate on object write (a
      // member may sync only an instance they created).
      // #713: one the caller can't read answers 404, like its GET.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        organizationId,
        "connector_instance",
        await DbService.repository.connectorInstances.findById(id),
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
            "Connector instance not found"
          )
      );

      // #775: the route takes no body; an unknown key is a 400 naming it.
      // Checked after the access check, so a caller who can't read the
      // instance hears only its 404, whatever the body.
      const parsed = ConnectorInstanceSyncRequestBodySchema.safeParse(
        req.body ?? {}
      );
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD,
          "Invalid sync payload",
          parsed.error
        );
      }

      // Resolve adapter, run ownership + adapter eligibility checks in one
      // pass. Predictable refusals (no plan, rowPosition, sync-not-supported)
      // surface here as ApiErrors so they stay out of the SSE event stream.
      await SyncService.assertEligibleForSync(id, organizationId);

      // Single-flight: refuse if a sync is already running for this
      // instance. The 409 carries the in-flight jobId so the UI can
      // latch onto its SSE stream instead of erroring. Kept ahead of the
      // enqueue so the sync-specific code stays available for the UI's
      // latch-on path (the job lock would otherwise answer it with the
      // less-actionable ENTITY_LOCKED_BY_JOB).
      await SyncService.assertNoActiveSyncJob(id, organizationId);

      // #769: enqueued exclusively, so any other job holding the connector
      // or one of its entities refuses it with ENTITY_LOCKED_BY_JOB. A sync
      // that won the race with this one (two clicks) is still reported as
      // SYNC_ALREADY_RUNNING with its jobId, so the UI latches onto it.
      const job = await SyncService.enqueueSync(
        id,
        organizationId,
        userId
      ).catch((err) => {
        const running =
          err instanceof ApiError && err.code === ApiCode.ENTITY_LOCKED_BY_JOB
            ? ((err.details as { runningJobs?: { id: string; type: string }[] })
                ?.runningJobs ?? [])
            : [];
        const sync = running.find((j) => j.type === "connector_sync");
        if (!sync) throw err;
        throw new ApiError(
          409,
          ApiCode.SYNC_ALREADY_RUNNING,
          `A sync is already running for this connector instance (job ${sync.id}).`,
          { jobId: sync.id }
        );
      });

      logger.info(
        { connectorInstanceId: id, jobId: job.id },
        "connector_sync job enqueued"
      );

      return HttpService.success(res, { jobId: job.id }, 202);
    } catch (error) {
      // A refusal (an ApiError) is logged by the app's error handler; only
      // an unexpected failure is this route's to report (#772).
      if (!(error instanceof ApiError)) {
        logger.error({ error }, "Failed to enqueue sync job");
      }
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.JOB_ENQUEUE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to enqueue sync job"
            )
      );
    }
  }
);
