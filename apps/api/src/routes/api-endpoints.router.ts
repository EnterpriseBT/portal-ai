import type { Request } from "../types/request.js";
/**
 * REST API connector — endpoint CRUD router.
 *
 * Mounted at `/api/connector-instances/:instanceId/api-endpoints`.
 * Manages the per-entity `api_endpoint_configs` rows belonging to a
 * `rest-api` connector instance. Sync invocation goes through the
 * shared `POST /api/connector-instances/:id/sync` route — this router
 * only handles configuration.
 *
 * All mutating routes (POST/PATCH/DELETE) gate on the existing
 * `ENTITY_LOCKED_BY_JOB` lock model via `JobLockService` so an
 * in-flight `connector_sync` job can't race a config change.
 */

import { Router, Response, NextFunction } from "express";

import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { DbService } from "../services/db.service.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { ParentAccessService } from "../services/parent-access.service.js";
import type { PermissionSet } from "../services/permission-set.js";
import { JobLockService } from "../services/job-lock.service.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import {
  ConnectorInstanceAccessService,
  type ConnectorInstanceVerb,
} from "../services/connector-instance-access.service.js";
import { createLogger } from "../utils/logger.util.js";
import {
  ApiEndpointConfigSchema,
  FieldMappingModelFactory,
  type ApiEndpointConfig,
  type ApiEndpointMethod,
  type PaginationConfig,
} from "@portalai/core/models";
import {
  CreateApiEndpointRequestBodySchema,
  DiscoverColumnsRequestBodySchema,
  PatchApiEndpointRequestBodySchema,
  type CreateApiEndpointColumnDraft,
} from "@portalai/core/contracts";
import type { ApiEndpoint } from "../db/repositories/api-endpoints.repository.js";
import { reconstructPagination } from "../adapters/rest-api/pagination/index.js";
import { restApiAdapter } from "../adapters/rest-api/rest-api.adapter.js";
import { wideTableReconcilerService } from "../services/wide-table-reconciler.service.js";

const logger = createLogger({ module: "api-endpoints" });

// The router is mounted with `mergeParams: true` under
// `/api/connector-instances/:instanceId/api-endpoints` so it can read
// `req.params.instanceId` from the parent path.
export const apiEndpointsRouter = Router({ mergeParams: true });

// ── Validation schemas ────────────────────────────────────────────────
//
// The create and patch body schemas are sourced from
// `@portalai/core/contracts` so the wire shape stays in lockstep with
// the SDK + swagger + the rest of the codebase. The patch body is a
// partial of the *base* config shape: refines (e.g. bodyTemplate vs
// method) can't survive `.partial()`, so cross-field consistency on edit
// is enforced at the adapter layer.

// ── Pagination flatten / reconstruct helpers ─────────────────────────
//
// The table stores `pagination` as a discriminator string + a free-form
// `paginationConfig` jsonb for the rest of the union arm. The contract
// model surfaces both as a single `PaginationConfig` discriminated
// union. These helpers do the bridge.

function flattenPaginationForTable(pagination: PaginationConfig): {
  pagination: string;
  paginationConfig: Record<string, unknown> | null;
} {
  const { strategy, ...rest } = pagination as Record<string, unknown> & {
    strategy: string;
  };
  return {
    pagination: strategy,
    paginationConfig: Object.keys(rest).length > 0 ? rest : null,
  };
}

/**
 * #1164: the config a PATCH would leave behind, validated with the full
 * (refined) schema, so an edit can't leave an endpoint the create route
 * would refuse (a GRAPHQL endpoint with no query, relay on GET, …).
 *
 * Changing the method clears what the new method can't use: a body
 * template off POST, the GraphQL request off GRAPHQL, and the record-count
 * probe on GRAPHQL. A partial patch can't send `null`, so without this a
 * method switch would be refused for a field the client never sent.
 * Returns the row-level fields the clear sets to null.
 */
function patchedConfigCleared(
  current: ApiEndpointConfig,
  patch: Partial<ApiEndpointConfig>
): {
  merged: ApiEndpointConfig;
  cleared: { bodyTemplate?: null; graphql?: null; totalCount?: null };
} {
  const merged = { ...current, ...patch } as ApiEndpointConfig;
  const cleared: { bodyTemplate?: null; graphql?: null; totalCount?: null } =
    {};
  if (patch.method !== undefined && patch.method !== current.method) {
    if (merged.method !== "POST" && patch.bodyTemplate === undefined) {
      delete merged.bodyTemplate;
      if (current.bodyTemplate !== undefined) cleared.bodyTemplate = null;
    }
    if (merged.method !== "GRAPHQL" && patch.graphql === undefined) {
      delete merged.graphql;
      if (current.graphql !== undefined) cleared.graphql = null;
    }
    if (merged.method === "GRAPHQL" && patch.totalCount === undefined) {
      delete merged.totalCount;
      if (current.totalCount !== undefined) cleared.totalCount = null;
    }
  }
  return { merged, cleared };
}

// ── Wire-shape mapping ────────────────────────────────────────────────

function toWire(pair: ApiEndpoint): {
  entity: { id: string; key: string; label: string };
  config: ApiEndpointConfig;
} {
  return {
    entity: {
      id: pair.entity.id,
      key: pair.entity.key,
      label: pair.entity.label,
    },
    config: {
      path: pair.config.path,
      method: pair.config.method as ApiEndpointMethod,
      recordsPath: pair.config.recordsPath,
      transform: pair.config.transform ?? undefined,
      idField: pair.config.idField ?? null,
      headers:
        (pair.config.headers as Record<string, string> | null) ?? undefined,
      queryParams:
        (pair.config.queryParams as Record<string, string> | null) ?? undefined,
      bodyTemplate: pair.config.bodyTemplate ?? undefined,
      graphql: pair.config.graphql ?? undefined,
      totalCount: pair.config.totalCount ?? undefined,
      pagination: reconstructPagination(
        pair.config.pagination,
        (pair.config.paginationConfig as Record<string, unknown> | null) ?? null
      ),
    },
  };
}

// ── Shared instance guard ─────────────────────────────────────────────
//
// Loads the instance + its definition and verifies the definition's
// slug is `rest-api`. Returns the resolved instance (already org-
// scoped) so the route handlers can use its organizationId. Throws
// `INSTANCE_NOT_FOUND` for missing or non-rest-api instances — the
// 404 is uniform from the client's perspective.

async function requireRestApiInstance(
  req: Request,
  instanceId: string,
  verb: ConnectorInstanceVerb
): Promise<{ id: string; organizationId: string }> {
  // #685: in the caller's org and readable by them (404), with the verb the
  // route needs (403). This used to check the org only, so a member could add
  // endpoints to, change, or drive the credentials of another member's
  // instance.
  const { instance } = await ConnectorInstanceAccessService.load(
    req.application!.metadata,
    instanceId,
    verb
  );
  const definition = await DbService.repository.connectorDefinitions.findById(
    instance.connectorDefinitionId
  );
  if (!definition || definition.slug !== "rest-api") {
    throw new ApiError(
      404,
      ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
      `Connector instance ${instanceId} is not a rest-api instance`
    );
  }
  // #1276: endpoints can be read but not changed while the install doesn't
  // offer REST APIs.
  if (verb === "write") ConnectorTypePolicy.assertActive(definition);
  return { id: instance.id, organizationId: instance.organizationId };
}

// ── Column materialization (used by POST when `columns` is sent) ─────

/**
 * #838: every draft column names the existing column definition it maps
 * (an endpoint never creates one). Each is a reference, so it must be in the
 * org and readable (#832), else `404 COLUMN_DEFINITION_NOT_FOUND`. Checked
 * before anything is written (#834), so a refusal leaves no half-configured
 * connector.
 */
async function assertColumnDefinitionsReadable(
  permissions: PermissionSet,
  organizationId: string,
  columns: CreateApiEndpointColumnDraft[]
): Promise<void> {
  const refusal = await ParentAccessService.firstRefusal(
    permissions,
    organizationId,
    "column_definition",
    columns.map((c) => c.columnDefinitionId),
    "read"
  );
  if (refusal) {
    throw new ApiError(
      404,
      ApiCode.COLUMN_DEFINITION_NOT_FOUND,
      `Column definition ${refusal.id} not found`
    );
  }
}

/**
 * Materialize the column drafts as field_mapping rows on their existing
 * column definitions, so the user lands on a connector that's ready to sync
 * without a second pass through the field-mapping UI. Then reconciles the
 * wide table once so the `c_<key>` columns appear in `er__<entityId>`.
 */
async function materializeColumns(
  organizationId: string,
  connectorEntityId: string,
  columns: CreateApiEndpointColumnDraft[],
  userId: string
): Promise<void> {
  if (columns.length === 0) return;

  for (const col of columns) {
    const fmFactory = new FieldMappingModelFactory();
    const fmModel = fmFactory.create(userId);
    fmModel.update({
      organizationId,
      connectorEntityId,
      columnDefinitionId: col.columnDefinitionId,
      sourceField: col.sourceField,
      isPrimaryKey: false,
      normalizedKey: col.normalizedKey,
      required: col.required,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
    });
    await DbService.repository.fieldMappings.create(fmModel.parse());
  }

  // Reconcile the wide table once at the end — adds the `c_<key>`
  // columns to `er__<entityId>` so the sync writes will land + the
  // entity-record route's JOIN succeeds.
  await wideTableReconcilerService.reconcileEntity(connectorEntityId);
}

// ── Routes ────────────────────────────────────────────────────────────

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints:
 *   get:
 *     tags:
 *       - REST API Endpoints
 *     summary: List endpoints for a REST API connector instance
 *     description: >
 *       Returns every `api_endpoint_config` row attached to the given
 *       REST API connector instance, joined with the matching
 *       `connector_entity`. Soft-deleted rows are excluded.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector instance ID
 *     responses:
 *       200:
 *         description: Endpoints list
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
 *                   $ref: '#/components/schemas/ApiEndpointListResponse'
 *       404:
 *         description: Instance not found or is not a REST API connector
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
apiEndpointsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId } = req.params as { instanceId: string };
      const instance = await requireRestApiInstance(req, instanceId, "read");

      const rows = await DbService.repository.apiEndpoints.findByInstance(
        instance.id
      );
      // #780: each endpoint is an entity with its own read permission; list
      // only the ones the caller can read, like the entity list does.
      const permissions = await PermissionService.loadSet(
        req.application!.metadata
      );
      return HttpService.success(res, {
        endpoints: rows
          .filter((row) =>
            permissions.can("resource.read", {
              type: "entity",
              id: row.entity.id,
              createdBy: row.entity.createdBy,
            })
          )
          .map(toWire),
      });
    } catch (error) {
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to list api endpoints: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints/{entityId}:
 *   get:
 *     tags:
 *       - REST API Endpoints
 *     summary: Fetch a single endpoint
 *     description: >
 *       Returns the joined `connector_entity` + `api_endpoint_config`
 *       row for the given entity ID, scoped to the instance.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: entityId
 *         required: true
 *         schema:
 *           type: string
 *         description: Connector entity ID
 *     responses:
 *       200:
 *         description: Endpoint payload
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
 *                   $ref: '#/components/schemas/ApiEndpoint'
 *       404:
 *         description: Instance or endpoint not found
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
apiEndpointsRouter.get(
  "/:entityId",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId, entityId } = req.params as {
        instanceId: string;
        entityId: string;
      };
      const { organizationId } = req.application!.metadata;
      const instance = await requireRestApiInstance(req, instanceId, "read");

      // #685: in the caller's org and on the URL's instance (the lookup is by
      // entity id alone, so this returned another org's endpoint config).
      const found =
        await DbService.repository.apiEndpoints.findByEntityId(entityId);
      // #780: and readable by the caller (unreadable == absent).
      if (
        !found ||
        found.entity.organizationId !== organizationId ||
        found.entity.connectorInstanceId !== instance.id ||
        !(await PermissionService.loadSet(req.application!.metadata)).can(
          "resource.read",
          {
            type: "entity",
            id: found.entity.id,
            createdBy: found.entity.createdBy,
          }
        )
      ) {
        throw new ApiError(
          404,
          ApiCode.REST_API_ENDPOINT_NOT_FOUND,
          `Api endpoint for entity ${entityId} not found`
        );
      }
      return HttpService.success(res, toWire(found));
    } catch (error) {
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to get api endpoint: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints:
 *   post:
 *     tags:
 *       - REST API Endpoints
 *     summary: Create an endpoint (and its connector_entity)
 *     description: >
 *       Inserts a `connector_entity` + matching `api_endpoint_config`
 *       pair in one transaction. The `config.pagination` discriminated
 *       union is flattened into the table's `pagination` (string) +
 *       `pagination_config` (jsonb) columns. Org-wide entity-key
 *       uniqueness is enforced — 409 on conflict. Optional `columns`
 *       become field mappings on the existing column definitions they
 *       name; the route never creates a column definition (#838).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateApiEndpointRequestBody'
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       201:
 *         description: Endpoint created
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
 *                   $ref: '#/components/schemas/ApiEndpoint'
 *       400:
 *         description: Invalid payload (Zod schema failure)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: >
 *           Instance not found or is not a REST API connector, or
 *           `COLUMN_DEFINITION_NOT_FOUND` (a column names a definition
 *           outside the org or one the caller can't read)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: >
 *           `CONNECTOR_ENTITY_KEY_CONFLICT` (the org already has an
 *           entity with this `key`) or `ENTITY_LOCKED_BY_JOB`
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
apiEndpointsRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId } = req.params as { instanceId: string };
      const { organizationId, userId } = req.application!.metadata;
      const instance = await requireRestApiInstance(req, instanceId, "write");

      const parsedBody = CreateApiEndpointRequestBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid api endpoint payload",
          parsedBody.error
        );
      }
      const body = parsedBody.data;

      // #834/#838: check every column's definition before the entity is
      // written, so a refused reference leaves nothing behind.
      const columns = body.columns ?? [];
      await assertColumnDefinitionsReadable(
        await PermissionService.loadSet(req.application!.metadata),
        instance.organizationId,
        columns
      );

      const flattened = flattenPaginationForTable(body.config.pagination);
      // #769: refused while a running job holds the connector or any of its
      // entities.
      const result = await JobLockService.withUnlocked(
        { kind: "connectorInstance", id: instance.id },
        { organizationId },
        (tx) =>
          DbService.repository.apiEndpoints.createWithEntity(
            {
              organizationId: instance.organizationId,
              connectorInstanceId: instance.id,
              key: body.key,
              label: body.label,
              config: {
                path: body.config.path,
                method: body.config.method,
                recordsPath: body.config.recordsPath ?? "",
                transform: body.config.transform ?? null,
                idField: body.config.idField ?? null,
                headers: body.config.headers ?? null,
                queryParams: body.config.queryParams ?? null,
                bodyTemplate: body.config.bodyTemplate ?? null,
                graphql: body.config.graphql ?? null,
                totalCount: body.config.totalCount ?? null,
                pagination: flattened.pagination,
                paginationConfig: flattened.paginationConfig,
              },
            },
            userId,
            tx
          )
      ).catch(
        (
          err: Error & {
            code?: string;
            constraint_name?: string;
            cause?: unknown;
          }
        ) => {
          // Drizzle wraps the postgres-driver error inside `err.cause`.
          // The driver populates `.code` (SQLSTATE) and `.constraint_name`.
          const cause = err.cause as
            | { code?: string; constraint_name?: string; message?: string }
            | undefined;
          const code = cause?.code ?? err.code;
          const constraint = cause?.constraint_name ?? err.constraint_name;
          const message = cause?.message ?? err.message ?? "";
          const isOrgKeyConflict =
            code === "23505" &&
            (constraint === "connector_entities_org_key_unique" ||
              message.includes("connector_entities_org_key_unique"));
          if (isOrgKeyConflict) {
            throw new ApiError(
              409,
              ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT,
              `An entity with key "${body.key}" already exists for this organization`,
              { key: body.key }
            );
          }
          throw err;
        }
      );

      // Provision the wide-table partition for the new connector_entity.
      // The reconciler owns DDL on `er__<id>` tables; calling
      // `ensureTable` here keeps the entity ready for sync writes +
      // record-fetch reads even before any field_mapping is added.
      // Mirrors the direct connector-entity POST route.
      try {
        await wideTableReconcilerService.ensureTable(result.entity.id);
      } catch (error) {
        logger.error(
          {
            connectorEntityId: result.entity.id,
            error,
          },
          "Wide-table provisioning failed after api-endpoint create"
        );
        throw new ApiError(
          500,
          ApiCode.WIDE_TABLE_RECONCILE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to provision wide table"
        );
      }

      // Materialize the workflow's per-endpoint column drafts as
      // field_mappings + a reconcile pass.
      // No-op when `columns` is absent (legacy callers / unconfigured
      // endpoints).
      if (columns.length > 0) {
        try {
          await materializeColumns(
            instance.organizationId,
            result.entity.id,
            columns,
            userId
          );
        } catch (error) {
          logger.error(
            {
              connectorEntityId: result.entity.id,
              error,
            },
            "Column materialization failed after api-endpoint create"
          );
          throw error instanceof ApiError
            ? error
            : new ApiError(
                500,
                ApiCode.FIELD_MAPPING_CREATE_FAILED,
                error instanceof Error
                  ? error.message
                  : "Failed to materialize field mappings"
              );
        }
      }

      logger.info(
        {
          event: "api-endpoints.created",
          connectorInstanceId: instance.id,
          connectorEntityId: result.entity.id,
          columnsMaterialized: body.columns?.length ?? 0,
        },
        "API endpoint created"
      );

      return HttpService.success(res, toWire(result), 201);
    } catch (error) {
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to create api endpoint: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints/{entityId}:
 *   patch:
 *     tags:
 *       - REST API Endpoints
 *     summary: Patch endpoint config (and/or label)
 *     description: >
 *       Updates a subset of `connector_entity.label` and/or
 *       `api_endpoint_config.*` fields. Cross-field refinements
 *       (bodyTemplate-vs-method) are NOT re-checked on PATCH — that
 *       only fires on full-create payloads. The adapter layer
 *       enforces consistency at sync/probe time.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: entityId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PatchApiEndpointRequestBody'
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: Endpoint patched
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
 *                   $ref: '#/components/schemas/ApiEndpoint'
 *       400:
 *         description: Invalid patch payload
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Instance or endpoint not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: "ENTITY_LOCKED_BY_JOB — a connector_sync job is in flight against this instance"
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
apiEndpointsRouter.patch(
  "/:entityId",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId, entityId } = req.params as {
        instanceId: string;
        entityId: string;
      };
      const { organizationId, userId } = req.application!.metadata;
      const instance = await requireRestApiInstance(req, instanceId, "write");

      const parsedBody = PatchApiEndpointRequestBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid api endpoint patch",
          parsedBody.error
        );
      }
      const body = parsedBody.data;
      // #1164: `.partial()` still fills a field's schema default
      // (`recordsPath: ""`), so a patch that left a field out reset it.
      // Keep only the fields the client sent.
      if (body.config) {
        const sent = new Set(
          Object.keys((req.body as { config?: object }).config ?? {})
        );
        body.config = Object.fromEntries(
          Object.entries(body.config).filter(([key]) => sent.has(key))
        ) as typeof body.config;
      }

      // #685: the endpoint's entity must be in the caller's org and on the
      // instance in the URL. It was looked up by entity id alone, so another
      // org's endpoint could be rewritten or deleted.
      const existing =
        await DbService.repository.apiEndpoints.findByEntityId(entityId);
      if (
        !existing ||
        existing.entity.organizationId !== organizationId ||
        existing.entity.connectorInstanceId !== instance.id
      ) {
        throw new ApiError(
          404,
          ApiCode.REST_API_ENDPOINT_NOT_FOUND,
          `Api endpoint for entity ${entityId} not found`
        );
      }

      // #782: and write on the endpoint's entity, which has its own
      // permissions: unreadable answers the 404 above, readable but not writable is a 403. Checked before
      // the job lock, so a refusal never takes it.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        organizationId,
        "entity",
        existing.entity,
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.REST_API_ENDPOINT_NOT_FOUND,
            `Api endpoint for entity ${entityId} not found`
          )
      );

      // #1164: the edited config must still be one the create route accepts.
      const { cleared } = (() => {
        if (!body.config || Object.keys(body.config).length === 0) {
          return { cleared: {} };
        }
        const result = patchedConfigCleared(
          toWire(existing).config,
          body.config as Partial<ApiEndpointConfig>
        );
        const check = ApiEndpointConfigSchema.safeParse(result.merged);
        if (!check.success) {
          throw invalidPayload(
            ApiCode.REST_API_INVALID_CONFIG,
            "Invalid api endpoint patch",
            check.error
          );
        }
        return result;
      })();

      // #769: refused while a running job holds the entity or its
      // connector. The label and the config change together or not at all.
      const updated = await JobLockService.withUnlocked(
        { kind: "connectorEntity", id: entityId },
        { organizationId },
        async (tx) => {
          // Update the entity row's label if provided (separate from config).
          if (
            body.label !== undefined &&
            body.label !== existing.entity.label
          ) {
            await DbService.repository.connectorEntities.update(
              entityId,
              {
                label: body.label,
                updated: Date.now(),
                updatedBy: userId,
              },
              tx
            );
          }
          // Update the config row if any config fields were sent.
          if (!body.config || Object.keys(body.config).length === 0) {
            return undefined;
          }
          const { pagination, ...rest } = body.config;
          const patch = {
            ...rest,
            ...cleared,
            ...(pagination !== undefined
              ? flattenPaginationForTable(pagination as PaginationConfig)
              : {}),
          };
          return (
            (await DbService.repository.apiEndpoints.updateConfig(
              entityId,
              patch as never,
              userId,
              tx
            )) ?? null
          );
        }
      );

      if (updated !== undefined) {
        if (!updated) {
          throw new ApiError(
            404,
            ApiCode.REST_API_ENDPOINT_NOT_FOUND,
            `Api endpoint for entity ${entityId} not found`
          );
        }
        return HttpService.success(res, toWire(updated));
      }

      // Label-only change — re-read joined pair.
      const refreshed =
        await DbService.repository.apiEndpoints.findByEntityId(entityId);
      return HttpService.success(res, toWire(refreshed!));
    } catch (error) {
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to patch api endpoint: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints/{entityId}:
 *   delete:
 *     tags:
 *       - REST API Endpoints
 *     summary: Soft-delete an endpoint
 *     description: >
 *       Soft-deletes the `connector_entity` + matching
 *       `api_endpoint_config` pair in one transaction. The entity_records
 *       attached to this entity remain — entity-records cascade deletion
 *       is a separate concern that the connector-entity delete route
 *       handles.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: entityId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: Endpoint deleted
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
 *                   $ref: '#/components/schemas/DeleteApiEndpointResponse'
 *       404:
 *         description: Instance or endpoint not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: "ENTITY_LOCKED_BY_JOB — a connector_sync job is in flight against this instance"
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
apiEndpointsRouter.delete(
  "/:entityId",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId, entityId } = req.params as {
        instanceId: string;
        entityId: string;
      };
      const { organizationId, userId } = req.application!.metadata;
      const instance = await requireRestApiInstance(req, instanceId, "write");

      // #685: the endpoint's entity must be in the caller's org and on the
      // instance in the URL. It was looked up by entity id alone, so another
      // org's endpoint could be rewritten or deleted.
      const existing =
        await DbService.repository.apiEndpoints.findByEntityId(entityId);
      if (
        !existing ||
        existing.entity.organizationId !== organizationId ||
        existing.entity.connectorInstanceId !== instance.id
      ) {
        throw new ApiError(
          404,
          ApiCode.REST_API_ENDPOINT_NOT_FOUND,
          `Api endpoint for entity ${entityId} not found`
        );
      }

      // #782: and delete on the endpoint's entity, which has its own
      // permissions: unreadable answers the 404 above, readable but not deletable is a 403. Checked before
      // the job lock, so a refusal never takes it.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        organizationId,
        "entity",
        existing.entity,
        "delete",
        () =>
          new ApiError(
            404,
            ApiCode.REST_API_ENDPOINT_NOT_FOUND,
            `Api endpoint for entity ${entityId} not found`
          )
      );

      // #769: refused while a running job holds the entity or its connector.
      const ok = await JobLockService.withUnlocked(
        { kind: "connectorEntity", id: entityId },
        { organizationId },
        (tx) =>
          DbService.repository.apiEndpoints.softDeleteWithEntity(
            entityId,
            userId,
            tx
          )
      );
      if (!ok) {
        throw new ApiError(
          404,
          ApiCode.REST_API_ENDPOINT_NOT_FOUND,
          `Api endpoint for entity ${entityId} not found`
        );
      }

      logger.info(
        {
          event: "api-endpoints.deleted",
          connectorInstanceId: instance.id,
          connectorEntityId: entityId,
        },
        "API endpoint soft-deleted"
      );

      return HttpService.success(res, { ok: true });
    } catch (error) {
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to delete api endpoint: ${(error as Error).message}`
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/connector-instances/{instanceId}/api-endpoints/{entityId}/discover-columns:
 *   post:
 *     tags:
 *       - REST API Endpoints
 *     summary: Probe + infer columns for a configured endpoint
 *     description: >
 *       Phase-4 probe entry point. Drives a single page-1 fetch
 *       against the endpoint, runs heuristic type inference over up
 *       to 25 records, and optionally enriches each column with an
 *       AI-assist suggestion (Haiku 4.5) when the classifier dep is
 *       wired. Results are cached for 60 seconds per `connectorEntityId`.
 *       `forceRefresh: true` invalidates the cache and re-runs both
 *       layers. The response's `degradation` field communicates
 *       AI-assist availability — `null` is fully successful,
 *       `"llm-disabled"` means no classifier wired, `"llm-failed"`
 *       means the classifier errored and the heuristic-only result is
 *       returned.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: instanceId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: entityId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/DiscoverColumnsRequestBody'
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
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
 *         description: Invalid body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Instance or endpoint not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       502:
 *         description: >
 *           Upstream fetch failed — REST_API_FETCH_FAILED on 5xx,
 *           REST_API_AUTH_FAILED on 401/403, REST_API_INVALID_JSON on
 *           non-JSON bodies, REST_API_RECORDS_PATH_NOT_FOUND /
 *           REST_API_RECORDS_PATH_NOT_ARRAY on misconfigured
 *           recordsPath, REST_API_RATE_LIMITED on a 429 (never waited
 *           on here; the message names the upstream's Retry-After).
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
apiEndpointsRouter.post(
  "/:entityId/discover-columns",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { instanceId, entityId } = req.params as {
        instanceId: string;
        entityId: string;
      };
      await requireRestApiInstance(req, instanceId, "write");

      // Parse optional body. Empty body is fine — `forceRefresh`
      // defaults to false.
      const parsedBody = DiscoverColumnsRequestBodySchema.safeParse(
        req.body ?? {}
      );
      if (!parsedBody.success) {
        throw invalidPayload(
          ApiCode.REST_API_INVALID_CONFIG,
          "Invalid discover-columns body",
          parsedBody.error
        );
      }
      const body = parsedBody.data;

      // Load the full instance row (config + decrypted credentials)
      // so the adapter can read `baseUrl` + `auth`. requireRestApiInstance
      // returns only an id-pair for the guard.
      const fullInstance =
        await DbService.repository.connectorInstances.findById(instanceId);
      if (!fullInstance) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
          `Connector instance ${instanceId} not found`
        );
      }

      const endpoint =
        await DbService.repository.apiEndpoints.findByEntityId(entityId);
      // #782: the sample is the entity's live data, so the caller must be
      // able to read the entity itself. Unreadable answers like absent, and
      // nothing is fetched upstream.
      const permissions = await PermissionService.loadSet(
        req.application!.metadata
      );
      if (
        !endpoint ||
        endpoint.entity.connectorInstanceId !== instanceId ||
        !ObjectAccessService.readableInOrg(
          permissions,
          req.application!.metadata.organizationId,
          "entity",
          endpoint.entity
        )
      ) {
        throw new ApiError(
          404,
          ApiCode.REST_API_ENDPOINT_NOT_FOUND,
          `Api endpoint for entity ${entityId} not configured on instance ${instanceId}`
        );
      }

      const result = await restApiAdapter.discoverColumnsWithSamples(
        fullInstance as never,
        endpoint.entity.key,
        { forceRefresh: body.forceRefresh ?? false, permissions }
      );

      return HttpService.success(res, result, 200);
    } catch (error) {
      logger.error({ error }, "Failed to discover columns");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.REST_API_OPERATION_FAILED,
              `Failed to discover columns: ${(error as Error).message}`
            )
      );
    }
  }
);
