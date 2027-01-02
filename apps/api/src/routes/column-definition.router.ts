import { Router, Response, NextFunction } from "express";
import { eq, and, or, inArray, type SQL, type Column } from "drizzle-orm";

import { ColumnDefinitionModelFactory } from "@portalai/core/models";
import {
  ColumnDefinitionListRequestQuerySchema,
  type ColumnDefinitionListResponsePayload,
  type ColumnDefinitionGetResponsePayload,
  ColumnDefinitionCreateRequestBodySchema,
  type ColumnDefinitionCreateResponsePayload,
  ColumnDefinitionUpdateRequestBodySchema,
  type ColumnDefinitionUpdateResponsePayload,
  type ColumnDefinitionListRequestQuery,
} from "@portalai/core/contracts";
import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import {
  ALLOWED_TYPE_TRANSITIONS,
  BLOCKED_TYPES,
} from "../constants/column-definition-transitions.constants.js";
import { DbService } from "../services/db.service.js";
import { columnDefinitions } from "../db/schema/index.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { ObjectCapabilitiesService } from "../services/object-capabilities.service.js";
import { ColumnDefinitionValidationService } from "../services/column-definition-validation.service.js";
import { JobLockService } from "../services/job-lock.service.js";
import { RevalidationService } from "../services/revalidation.service.js";
import { wideTableReconcilerService } from "../services/wide-table-reconciler.service.js";

import { ilikeContains } from "../utils/filter-sql.util.js";
import { isPgUniqueViolation } from "../utils/pg-error.util.js";
import type { Request } from "../types/request.js";

/** #316: bounded sample of offending sourceIds surfaced on a failed conversion. */
const GEOMETRY_CONVERSION_SAMPLE_CAP = 20;

const logger = createLogger({ module: "column-definition" });

export const columnDefinitionRouter = Router();

// #756: keyed by the schema's `sortBy` enum, so every value the schema
// accepts has a column and nothing else reaches the lookup.
const SORTABLE_COLUMNS: Record<
  ColumnDefinitionListRequestQuery["sortBy"],
  Column
> = {
  key: columnDefinitions.key,
  label: columnDefinitions.label,
  type: columnDefinitions.type,
  created: columnDefinitions.created,
};

/**
 * @openapi
 * /api/column-definitions:
 *   get:
 *     tags:
 *       - Column Definitions
 *     summary: List column definitions
 *     description: Returns a paginated, filterable, and sortable list of column definitions scoped to the authenticated user's organization.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/offsetParam'
 *       - $ref: '#/components/parameters/sortOrderParam'
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive search on label or key
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [key, label, type, created]
 *           default: created
 *         description: Field to sort by
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *         description: Comma-separated list of column data types to filter by (string, number, boolean, date, datetime, enum, json, array, reference, reference-array, geometry)
 *       - in: query
 *         name: system
 *         schema:
 *           type: string
 *           enum: [true, false]
 *         description: Filter by origin — "true" returns system-seeded column definitions, "false" returns user-created (custom) column definitions
 *     responses:
 *       200:
 *         description: Paginated list of column definitions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ColumnDefinitionListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (COLUMN_DEFINITION_INVALID_QUERY)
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
columnDefinitionRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = ColumnDefinitionListRequestQuerySchema.safeParse(
      req.query
    );
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.COLUMN_DEFINITION_INVALID_QUERY,
          "Invalid column definition list query",
          parsedQuery.error
        )
      );
    }
    try {
      const { limit, offset, sortBy, sortOrder, search, type, system } =
        parsedQuery.data;

      const organizationId = req.application!.metadata.organizationId;
      const filters: SQL[] = [
        eq(columnDefinitions.organizationId, organizationId),
      ];

      if (search) {
        filters.push(
          or(
            ilikeContains(columnDefinitions.label, search),
            ilikeContains(columnDefinitions.key, search)
          )!
        );
      }
      if (type) {
        const types = type
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        if (types.length === 1) {
          filters.push(eq(columnDefinitions.type, types[0] as never));
        } else if (types.length > 1) {
          filters.push(inArray(columnDefinitions.type, types as never[]));
        }
      }
      if (system !== undefined) {
        filters.push(eq(columnDefinitions.system, system === "true"));
      }

      // #630: filter to the column definitions the caller may `read` (system
      // rows surface via a `created_by_system` grant; members hold neither and
      // see an empty catalog — the catalog is an admin page, Decision A).
      const set = await PermissionService.loadSet(req.application!.metadata);
      const visibility = set.visibilityPredicate("column_definition", {
        createdByCol: columnDefinitions.createdBy,
        idCol: columnDefinitions.id,
      });
      if (visibility) filters.push(visibility);

      const where = and(...filters);
      const column = SORTABLE_COLUMNS[sortBy];

      const [data, total] = await Promise.all([
        DbService.repository.columnDefinitions.findMany(where, {
          limit,
          offset,
          orderBy: { column, direction: sortOrder },
        }),
        DbService.repository.columnDefinitions.count(where),
      ]).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to list column definitions"
        );
      });

      return HttpService.success<ColumnDefinitionListResponsePayload>(res, {
        // #688: each row with the caller's capabilities.
        columnDefinitions: ObjectCapabilitiesService.attach(
          set,
          "column_definition",
          data
        ) as unknown as ColumnDefinitionListResponsePayload["columnDefinitions"],
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error({ error }, "Failed to list column definitions");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to list column definitions"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/column-definitions/{id}:
 *   get:
 *     tags:
 *       - Column Definitions
 *     summary: Get a column definition by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Column definition ID
 *     responses:
 *       200:
 *         description: Column definition found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ColumnDefinitionGetResponse'
 *       404:
 *         description: Column definition not found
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
columnDefinitionRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      logger.info({ id }, "GET /api/column-definitions/:id called");

      const columnDefinition = await DbService.repository.columnDefinitions
        .findById(id)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
            error instanceof Error
              ? error.message
              : "Failed to fetch column definition"
          );
        });

      const ctx = req.application!.metadata;
      if (
        !columnDefinition ||
        columnDefinition.organizationId !== ctx.organizationId
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
        );
      }
      // #630: an unreadable definition is indistinguishable from absent (404).
      const set = await PermissionService.loadSet(ctx);
      if (
        !set.can("resource.read", {
          type: "column_definition",
          id,
          createdBy: columnDefinition.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
        );
      }

      return HttpService.success<ColumnDefinitionGetResponsePayload>(res, {
        columnDefinition: {
          ...columnDefinition,
          capabilities: ObjectCapabilitiesService.for(
            set,
            "column_definition",
            columnDefinition
          ),
        } as unknown as ColumnDefinitionGetResponsePayload["columnDefinition"],
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch column definition");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch column definition"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/column-definitions:
 *   post:
 *     tags:
 *       - Column Definitions
 *     summary: Create a column definition
 *     description: Creates a new column definition scoped to the authenticated user's organization.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - key
 *               - label
 *               - type
 *             properties:
 *               key:
 *                 type: string
 *                 pattern: '^[a-z][a-z0-9_]*$'
 *                 description: Machine-readable key (lowercase, underscores)
 *               label:
 *                 type: string
 *                 minLength: 1
 *                 description: Human-readable label
 *               type:
 *                 type: string
 *                 enum: [string, number, boolean, date, datetime, enum, json, array, reference, reference-array]
 *               description:
 *                 type: [string, "null"]
 *               validationPattern:
 *                 type: [string, "null"]
 *               validationMessage:
 *                 type: [string, "null"]
 *               canonicalFormat:
 *                 type: [string, "null"]
 *                 description: Not for number columns, which set scale and a unit instead (#1349)
 *               scale:
 *                 type: [integer, "null"]
 *                 minimum: 0
 *                 maximum: 12
 *                 description: Number columns only. Decimal places stored, rounded half-even; null keeps values as given
 *               unitCurrency:
 *                 type: [string, "null"]
 *                 description: Number columns only. An ISO 4217 code, such as USD
 *               unitBuiltin:
 *                 type: [string, "null"]
 *                 description: Number columns only. A built-in unit key, such as sqft
 *               unitOrgUnitId:
 *                 type: [string, "null"]
 *                 description: Number columns only. One of the organization's units; not with unitBuiltin
 *     responses:
 *       403:
 *         description: The caller lacks permission for this change (#685)
 *       201:
 *         description: Column definition created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ColumnDefinitionGetResponse'
 *       400:
 *         description: Invalid request body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: COLUMN_DEFINITION_KEY_TAKEN, the organization already has a column definition with this key (#1484)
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
columnDefinitionRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ColumnDefinitionCreateRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.COLUMN_DEFINITION_INVALID_PAYLOAD,
            "Invalid column definition payload",
            parsed.error
          )
        );
      }

      ColumnDefinitionValidationService.validatePattern(
        parsed.data.validationPattern
      );

      const { organizationId, userId } = req.application!.metadata;

      // #685: creating one is owner/admin only (class write on column_definition).
      // MemberAccess holds nothing on this type, so members can't create
      // what they couldn't then edit or delete.
      await PermissionService.check(
        req.application!.metadata,
        "resource.write",
        {
          type: "column_definition",
        }
      );

      const numberFields =
        ColumnDefinitionValidationService.resolveNumberFields(
          null,
          parsed.data
        );

      const factory = new ColumnDefinitionModelFactory();
      const model = factory.create(userId);
      model.update({
        organizationId,
        key: parsed.data.key,
        label: parsed.data.label,
        type: parsed.data.type,
        description: parsed.data.description,
        validationPattern: parsed.data.validationPattern,
        validationMessage: parsed.data.validationMessage,
        geoRole: parsed.data.geoRole,
        ...numberFields,
        system: false,
      });

      // #1349: an org unit is attached under its lock, held shared.
      const columnDefinition = await DbService.transaction(async (tx) => {
        if (numberFields.unitOrgUnitId) {
          await ColumnDefinitionValidationService.assertOrgUnitAttachable(
            organizationId,
            numberFields.unitOrgUnitId,
            tx
          );
        }
        return DbService.repository.columnDefinitions.create(model.parse(), tx);
      }).catch((error) => {
        if (error instanceof ApiError) throw error;
        // #1484: the org-unique key index is the one check; no pre-lookup.
        if (isPgUniqueViolation(error, "column_definitions_org_key_unique")) {
          throw new ApiError(
            409,
            ApiCode.COLUMN_DEFINITION_KEY_TAKEN,
            `Your organization already has a column definition with the key "${parsed.data.key}". Choose another key.`,
            { key: parsed.data.key }
          );
        }
        throw new ApiError(
          500,
          ApiCode.COLUMN_DEFINITION_CREATE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to create column definition"
        );
      });

      logger.info(
        { id: columnDefinition.id, organizationId },
        "Column definition created"
      );

      return HttpService.success<ColumnDefinitionCreateResponsePayload>(
        res,
        {
          columnDefinition:
            columnDefinition as unknown as ColumnDefinitionCreateResponsePayload["columnDefinition"],
        },
        201
      );
    } catch (error) {
      logger.error({ error }, "Failed to create column definition");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_CREATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to create column definition"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/column-definitions/{id}:
 *   patch:
 *     tags:
 *       - Column Definitions
 *     summary: Update a column definition
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Column definition ID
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
 *               type:
 *                 type: string
 *                 enum: [string, number, boolean, date, datetime, enum, json, array, reference, reference-array]
 *               description:
 *                 type: [string, "null"]
 *               validationPattern:
 *                 type: [string, "null"]
 *               validationMessage:
 *                 type: [string, "null"]
 *               canonicalFormat:
 *                 type: [string, "null"]
 *                 description: Not for number columns, which set scale and a unit instead (#1349)
 *               scale:
 *                 type: [integer, "null"]
 *                 minimum: 0
 *                 maximum: 12
 *                 description: Number columns only. Decimal places stored, rounded half-even; null keeps values as given
 *               unitCurrency:
 *                 type: [string, "null"]
 *                 description: Number columns only. An ISO 4217 code, such as USD
 *               unitBuiltin:
 *                 type: [string, "null"]
 *                 description: Number columns only. A built-in unit key, such as sqft
 *               unitOrgUnitId:
 *                 type: [string, "null"]
 *                 description: Number columns only. One of the organization's units; not with unitBuiltin
 *     responses:
 *       200:
 *         description: Column definition updated. May include a `warnings` array when enum values are removed.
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
 *                     columnDefinition:
 *                       $ref: '#/components/schemas/ColumnDefinition'
 *                     warnings:
 *                       type: array
 *                       items:
 *                         type: string
 *                       description: Present when enum values are removed
 *       400:
 *         description: Invalid request body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Column definition not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >
 *           Guardrail violation. Possible codes:
 *           COLUMN_DEFINITION_KEY_IMMUTABLE (key field cannot be changed),
 *           COLUMN_DEFINITION_TYPE_CHANGE_BLOCKED (type transition not allowed),
 *           COLUMN_DEFINITION_SYSTEM_READONLY (system column definitions are read-only)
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
columnDefinitionRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      // Rule 2: reject key changes — key is immutable. Checked before the
      // schema, which is strict (#745) and would otherwise answer an unknown
      // `key` with a generic 400 instead of this specific 422.
      if (req.body && typeof req.body === "object" && "key" in req.body) {
        return next(
          new ApiError(
            422,
            ApiCode.COLUMN_DEFINITION_KEY_IMMUTABLE,
            "Column definition key cannot be changed after creation"
          )
        );
      }

      const parsed = ColumnDefinitionUpdateRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.COLUMN_DEFINITION_INVALID_PAYLOAD,
            "Invalid column definition payload",
            parsed.error
          )
        );
      }

      ColumnDefinitionValidationService.validatePattern(
        parsed.data.validationPattern
      );

      // #630: a member may edit only their own definition; owner/admin any.
      // #713: one the caller can't read answers 404, like its GET.
      const existing = ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        req.application!.metadata.organizationId,
        "column_definition",
        await DbService.repository.columnDefinitions.findById(id),
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
      );

      if (existing.system) {
        return next(
          new ApiError(
            422,
            ApiCode.COLUMN_DEFINITION_SYSTEM_READONLY,
            "System column definitions are read-only"
          )
        );
      }

      // #769: refuse before the type-transition checks and conversions read
      // the mapped entities' data; the write below re-checks atomically.
      await JobLockService.assertNoneRunning(
        { kind: "columnDefinition", id },
        { organizationId: req.application!.metadata.organizationId }
      );

      // Rule 3: validate type transitions
      if (parsed.data.type && parsed.data.type !== existing.type) {
        const oldType = existing.type;
        const newType = parsed.data.type;

        if (
          (BLOCKED_TYPES as readonly string[]).includes(oldType) ||
          (BLOCKED_TYPES as readonly string[]).includes(newType)
        ) {
          return next(
            new ApiError(
              422,
              ApiCode.COLUMN_DEFINITION_TYPE_CHANGE_BLOCKED,
              `Type transitions to or from '${oldType}' and '${newType}' are not allowed`
            )
          );
        }

        const allowed = ALLOWED_TYPE_TRANSITIONS[oldType];
        if (!allowed || !allowed.includes(newType)) {
          return next(
            new ApiError(
              422,
              ApiCode.COLUMN_DEFINITION_TYPE_CHANGE_BLOCKED,
              `Type transition from '${oldType}' to '${newType}' is not allowed`
            )
          );
        }
      }

      // #316: json ↔ geometry transitions rewrite stored data, unlike the
      // re-label transitions above. Resolve the affected wide columns, and
      // pre-flight the json→geometry direction so a single unparseable row
      // can't abort the ALTER with an opaque error — refuse with the count +
      // a bounded sourceId sample, leaving the column untouched.
      const isToGeometry =
        existing.type === "json" && parsed.data.type === "geometry";
      const isToJson =
        existing.type === "geometry" && parsed.data.type === "json";
      const geoConversionTargets: Array<{
        connectorEntityId: string;
        wideColumn: { id: string; columnName: string };
      }> = [];
      if (isToGeometry || isToJson) {
        const mappings =
          await DbService.repository.fieldMappings.findByColumnDefinitionId(id);
        for (const m of mappings) {
          const cols =
            await DbService.repository.wideTableColumns.findByConnectorEntityId(
              m.connectorEntityId
            );
          const wc = cols.find((c) => c.fieldMappingId === m.id);
          if (wc) {
            geoConversionTargets.push({
              connectorEntityId: m.connectorEntityId,
              wideColumn: { id: wc.id, columnName: wc.columnName },
            });
          }
        }

        if (isToGeometry) {
          const rejected: string[] = [];
          for (const t of geoConversionTargets) {
            const bad =
              await wideTableReconcilerService.preflightJsonToGeometry(
                t.connectorEntityId,
                t.wideColumn.columnName
              );
            rejected.push(...bad);
          }
          if (rejected.length > 0) {
            const sample = rejected.slice(0, GEOMETRY_CONVERSION_SAMPLE_CAP);
            return next(
              new ApiError(
                422,
                ApiCode.GEOMETRY_CONVERSION_FAILED,
                `Cannot convert to geometry: ${rejected.length} row(s) hold a value that isn't a GeoJSON geometry whose coordinates are all numbers. ` +
                  `Fix or remove them at source, then retry. Sample sourceIds: ${sample.join(", ")}`,
                { count: rejected.length, sample }
              )
            );
          }
        }
      }

      const { userId } = req.application!.metadata;

      const numberFields =
        ColumnDefinitionValidationService.resolveNumberFields(
          existing,
          parsed.data
        );
      const attachesOrgUnit =
        numberFields.unitOrgUnitId != null &&
        numberFields.unitOrgUnitId !== existing.unitOrgUnitId;

      // #769: refused while a running job holds any entity that maps this
      // column definition (or its connector).
      const columnDefinition = await JobLockService.withUnlocked(
        { kind: "columnDefinition", id },
        { organizationId: req.application!.metadata.organizationId },
        async (tx) => {
          // #1349: a newly attached org unit is checked under its lock.
          if (attachesOrgUnit) {
            await ColumnDefinitionValidationService.assertOrgUnitAttachable(
              req.application!.metadata.organizationId,
              numberFields.unitOrgUnitId!,
              tx
            );
          }
          return DbService.repository.columnDefinitions.update(
            id,
            {
              ...parsed.data,
              ...numberFields,
              updated: Date.now(),
              updatedBy: userId,
            } as never,
            tx
          );
        }
      ).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.COLUMN_DEFINITION_UPDATE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to update column definition"
        );
      });

      logger.info({ id }, "Column definition updated");

      // #316: apply the wide-table conversion now that the type is persisted.
      // json→geometry was pre-flighted clean above; geometry→json always
      // succeeds (ST_AsGeoJSON). Each affected wide column is rewritten +
      // (re)indexed inside the entity lock.
      if (isToGeometry || isToJson) {
        for (const t of geoConversionTargets) {
          await wideTableReconcilerService.convertGeometryColumnType(
            t.connectorEntityId,
            t.wideColumn,
            isToGeometry,
            userId
          );
        }
      }

      // Trigger revalidation if normalization-affecting fields changed
      const REVALIDATION_FIELDS = [
        "validationPattern",
        "canonicalFormat",
        // #1349: stored values are re-rounded to the new scale.
        "scale",
      ] as const;
      const needsRevalidation = REVALIDATION_FIELDS.some(
        (field) =>
          field in parsed.data &&
          (parsed.data as Record<string, unknown>)[field] !==
            (existing as Record<string, unknown>)[field]
      );

      let pendingEntityIds: string[] = [];
      if (needsRevalidation) {
        const { organizationId } = req.application!.metadata;
        // Enqueue revalidation for all entities that have mappings pointing to this column definition
        const affectedMappings =
          await DbService.repository.fieldMappings.findByColumnDefinitionId(id);
        const affectedEntityIds = [
          ...new Set(affectedMappings.map((m) => m.connectorEntityId)),
        ];

        // #769: after the edit commits. #1349: an entity a job holds by then
        // is reported, so the caller can say its values aren't re-checked.
        ({ pendingEntityIds } = await RevalidationService.enqueueForScaleChange(
          affectedEntityIds,
          organizationId,
          userId
        ));
      }

      return HttpService.success<ColumnDefinitionUpdateResponsePayload>(res, {
        columnDefinition:
          columnDefinition as unknown as ColumnDefinitionUpdateResponsePayload["columnDefinition"],
        revalidation: { pendingEntityIds },
      });
    } catch (error) {
      logger.error({ error }, "Failed to update column definition");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_UPDATE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to update column definition"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/column-definitions/{id}/impact:
 *   get:
 *     tags:
 *       - Column Definitions
 *     summary: Get deletion impact for a column definition
 *     description: >
 *       Returns counts of all associated objects that would be affected
 *       if this column definition were deleted. Used for pre-flight
 *       confirmation in the delete dialog.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Column definition ID
 *     responses:
 *       200:
 *         description: Impact counts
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
 *                     fieldMappings:
 *                       type: integer
 *                     entityRecords:
 *                       type: integer
 *       404:
 *         description: Column definition not found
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
columnDefinitionRouter.get(
  "/:id/impact",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;

      const existing =
        await DbService.repository.columnDefinitions.findById(id);
      // #630: gate the impact read like the detail — org-scope + object read, so
      // sibling routes match the detail's boundary (was a cross-tenant gap).
      if (!existing || existing.organizationId !== ctx.organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
        );
      }
      if (
        !(await PermissionService.loadSet(ctx)).can("resource.read", {
          type: "column_definition",
          id,
          createdBy: existing.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
        );
      }

      const [fieldMappingCount, fieldMappingsForRecords] = await Promise.all([
        DbService.repository.fieldMappings.countByColumnDefinitionId(id),
        DbService.repository.fieldMappings.findByColumnDefinitionId(id),
      ]);

      // Count entity records across all entities that use this column definition
      const entityIds = [
        ...new Set(fieldMappingsForRecords.map((fm) => fm.connectorEntityId)),
      ];
      const entityRecords =
        entityIds.length > 0
          ? await DbService.repository.entityRecords.countByConnectorEntityIds(
              entityIds
            )
          : 0;

      return HttpService.success(res, {
        fieldMappings: fieldMappingCount,
        entityRecords,
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch column definition impact");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch column definition impact"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/column-definitions/{id}/running-jobs:
 *   get:
 *     tags:
 *       - Column Definitions
 *     summary: List running jobs that block changes to this column definition
 *     description: |
 *       #769: every non-terminal job whose lock scopes cover an entity that
 *       maps this column definition (or that entity's connector). Changing
 *       or deleting the column definition answers 409 ENTITY_LOCKED_BY_JOB
 *       while this list is non-empty. Drives the column-definition page's
 *       disabled actions.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Column definition ID
 *     responses:
 *       200:
 *         description: Running jobs (possibly empty)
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
 *         description: Column definition not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
columnDefinitionRouter.get(
  "/:id/running-jobs",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;

      const existing =
        await DbService.repository.columnDefinitions.findById(id);
      // Gated like the detail: org scope + object read, else 404.
      if (
        !existing ||
        existing.organizationId !== ctx.organizationId ||
        !(await PermissionService.loadSet(ctx)).can("resource.read", {
          type: "column_definition",
          id,
          createdBy: existing.createdBy,
        })
      ) {
        return next(
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
        );
      }

      const runningJobs = await JobLockService.findRunning(
        [{ kind: "columnDefinition", id }],
        ctx.organizationId
      );
      return HttpService.success(res, { runningJobs });
    } catch (error) {
      logger.error(
        { error },
        "Failed to fetch running jobs for column definition"
      );
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_FETCH_FAILED,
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
 * /api/column-definitions/{id}:
 *   delete:
 *     tags:
 *       - Column Definitions
 *     summary: Delete a column definition
 *     description: Soft-deletes a column definition by ID. Returns 422 if field mappings reference this column definition.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Column definition ID
 *     responses:
 *       200:
 *         description: Column definition deleted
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
 *       404:
 *         description: Column definition not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >
 *           Guardrail violation. Possible codes:
 *           COLUMN_DEFINITION_HAS_DEPENDENCIES (field mappings reference it),
 *           COLUMN_DEFINITION_SYSTEM_READONLY (system column definitions are read-only)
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
columnDefinitionRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      // #630: a member may delete only their own definition; owner/admin any.
      // #713: one the caller can't read answers 404, like its GET.
      const existing = ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(req.application!.metadata),
        req.application!.metadata.organizationId,
        "column_definition",
        await DbService.repository.columnDefinitions.findById(id),
        "delete",
        () =>
          new ApiError(
            404,
            ApiCode.COLUMN_DEFINITION_NOT_FOUND,
            "Column definition not found"
          )
      );

      if (existing.system) {
        return next(
          new ApiError(
            422,
            ApiCode.COLUMN_DEFINITION_SYSTEM_READONLY,
            "System column definitions are read-only"
          )
        );
      }

      // #769: a running job is the reason to report first, as before; the
      // write below re-checks atomically.
      await JobLockService.assertNoneRunning(
        { kind: "columnDefinition", id },
        { organizationId: req.application!.metadata.organizationId }
      );
      await ColumnDefinitionValidationService.validateDelete(id);

      const { userId } = req.application!.metadata;

      // #769: refused while a running job holds any entity that maps it.
      await JobLockService.withUnlocked(
        { kind: "columnDefinition", id },
        { organizationId: req.application!.metadata.organizationId },
        (tx) =>
          DbService.repository.columnDefinitions.softDelete(id, userId, tx)
      ).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.COLUMN_DEFINITION_DELETE_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to delete column definition"
        );
      });

      logger.info({ id }, "Column definition soft-deleted");

      return HttpService.success(res, { id });
    } catch (error) {
      logger.error({ error }, "Failed to delete column definition");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.COLUMN_DEFINITION_DELETE_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to delete column definition"
            )
      );
    }
  }
);
