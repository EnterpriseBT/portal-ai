import { Router, Response, NextFunction } from "express";
import { eq, and, type SQL } from "drizzle-orm";

import {
  PinResultBodySchema,
  PinSourceBodySchema,
  UpdatePortalResultBodySchema,
  PortalResultListRequestQuerySchema,
  PINNABLE_BLOCK_TYPES,
  type PortalResultListResponsePayload,
  type PortalResultGetResponsePayload,
  PinDefinerChangeBodySchema,
  type PinDefinerChangeResponsePayload,
  type PinDefinerPreviewResponsePayload,
  type PinExposureResponsePayload,
  PinViewerSourceChoiceBodySchema,
  type PinViewerSourcesResponsePayload,
} from "@portalai/core/contracts";
import type { PortalResultType } from "@portalai/core/models";
import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { DbService } from "../services/db.service.js";
import { FavoriteService } from "../services/favorite.service.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { ObjectCapabilitiesService } from "../services/object-capabilities.service.js";
import { portalResults, portals } from "../db/schema/index.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PortalAccessService } from "../services/portal-access.service.js";
import { PortalResultPinService } from "../services/portal-result-pin.service.js";
import { PeriodSetReferenceService } from "../services/period-set-reference.service.js";
import {
  collectPeriodSetKeys,
  parsePortalSql,
} from "../services/portal-sql-parse.util.js";
import { PortalVizRefreshService } from "../services/portal-viz-refresh.service.js";
import { PinDefinerService } from "../services/pin-definer.service.js";
import { PinDefinerChangeService } from "../services/pin-definer-change.service.js";
import { ViewerSourceService } from "../services/viewer-source.service.js";
import type { PermissionContext } from "../services/permission.service.js";
import type { PermissionSet } from "../services/permission-set.js";
import type { PortalResultSelect } from "../db/schema/zod.js";
import { auditContextFromRequest } from "../utils/audit-context.util.js";
import { DissolvePrecomputeService } from "../services/dissolve-precompute.service.js";
import { incrementRateWindow } from "../utils/rate-limit.util.js";
import { SystemUtilities } from "../utils/system.util.js";
import { setDbCancelPolicy } from "../utils/request-context.util.js";
import { DateFactory } from "@portalai/core/utils";
import { VIZ_REFRESH_RATE_PER_MIN } from "@portalai/core/constants";

import { ilikeContains } from "../utils/filter-sql.util.js";
import type { Request } from "../types/request.js";
import { createTagAssignmentRouter } from "./tag-assignment.router.js";
import { TagAssignmentService } from "../services/tag-assignment.service.js";

const logger = createLogger({ module: "portal-results" });

export const portalResultsRouter = Router();

// #1070: the object's tags (GET, POST, DELETE /:assignmentId).
portalResultsRouter.use(
  "/:portalResultId/tags",
  createTagAssignmentRouter("pin", "portalResultId")
);

/**
 * Per-org rate limit shared by every widget/pin re-execution (one budget
 * across the addressers). Fail-open on a Redis blip: the re-execution is
 * already bounded (read-only + statement_timeout + LIMIT).
 */
async function consumeVizRefreshBudget(organizationId: string): Promise<void> {
  try {
    const count = await incrementRateWindow(`viz-refresh:${organizationId}`);
    if (count > VIZ_REFRESH_RATE_PER_MIN) {
      throw new ApiError(
        429,
        ApiCode.VIZ_REFRESH_RATE_LIMITED,
        "Too many widget refreshes this minute."
      );
    }
  } catch (err) {
    if (err instanceof ApiError) throw err; // the 429 propagates
    logger.warn({ err }, "viz-refresh rate limiter unavailable; failing open");
  }
}

// ── POST /api/portal-results ──────────────────────────────────────────────

/**
 * @openapi
 * /api/portal-results:
 *   post:
 *     tags:
 *       - Portal Results
 *     summary: Pin a result
 *     description: >
 *       Pins a content block from the most recent assistant message in a
 *       portal as a named result. A data block (table, chart, map) is stored
 *       as its query, never its rows (#640); its data runs live, as the user
 *       who pinned it, through `GET /api/portal-results/{id}/data`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [portalId, blockIndex, name]
 *             properties:
 *               portalId:
 *                 type: string
 *                 description: Portal to pin from
 *               blockIndex:
 *                 type: integer
 *                 description: Index of the content block in the last assistant message
 *                 example: 0
 *               name:
 *                 type: string
 *                 description: Display name for the pinned result
 *                 example: Q1 Revenue Chart
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       201:
 *         description: Result pinned successfully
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
 *                     portalResult:
 *                       $ref: '#/components/schemas/PortalResult'
 *       400:
 *         description: >
 *           Invalid payload (`PORTAL_RESULT_INVALID_PAYLOAD`), block index outside
 *           the target message (`PORTAL_RESULT_BLOCK_INDEX_INVALID`), or a
 *           block that cannot pin — a transient kind, a type with no
 *           pinned-content contract, or content failing that contract
 *           (`PORTAL_RESULT_TYPE_NOT_PINNABLE`). Durable kinds (`text`,
 *           `data-table`, `d3`, `geo`) pin since #312.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Portal or assistant message not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >
 *           A data block with no query to re-run
 *           (`PORTAL_RESULT_NOT_REEXECUTABLE`) — #640: a pin stores its query,
 *           never rows, so there would be nothing to show.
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
portalResultsRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = PinResultBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_RESULT_INVALID_PAYLOAD,
            "Invalid pin result payload",
            parsed.error
          )
        );
      }

      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;
      // #621: pinning creates a pin owned by the caller (createdBy = caller);
      // every member may create their own.
      await PermissionService.check(ctx, "resource.write", {
        type: "pin",
        createdBy: userId,
      });
      const { portalId, messageId, blockIndex, name } = parsed.data;

      // #685: pin only from a portal the caller can read (portals are
      // per-user); org scope alone let a member copy a block out of another
      // member's portal.
      const { portal } = await PortalAccessService.load(ctx, portalId);

      // Find the target assistant message
      const messages =
        await DbService.repository.portalMessages.findByPortal(portalId);

      let targetMsg;
      if (messageId) {
        targetMsg = messages.find(
          (m) => m.id === messageId && m.role === "assistant"
        );
      } else {
        const assistantMessages = messages.filter(
          (m) => m.role === "assistant"
        );
        targetMsg = assistantMessages[assistantMessages.length - 1];
      }

      if (!targetMsg) {
        return next(
          new ApiError(
            404,
            ApiCode.PORTAL_RESULT_NOT_FOUND,
            "No assistant message found in portal"
          )
        );
      }

      const blocks = targetMsg.blocks as Array<Record<string, unknown>>;
      if (blockIndex >= blocks.length) {
        return next(
          new ApiError(
            400,
            ApiCode.PORTAL_RESULT_BLOCK_INDEX_INVALID,
            "Block index out of range"
          )
        );
      }

      const block = blocks[blockIndex] as Record<string, unknown>;
      const blockType = block.type as string;
      // #273: the pinnable set is derived from `PortalResultTypeSchema`, so
      // visualization blocks (`d3`) are rejected here and not merely hidden
      // in the UI — pinning a widget needs the durable dashboards model.
      if (!PINNABLE_BLOCK_TYPES.has(blockType as PortalResultType)) {
        return next(
          new ApiError(
            400,
            ApiCode.PORTAL_RESULT_TYPE_NOT_PINNABLE,
            `Block type "${String(block.type)}" cannot be pinned`
          )
        );
      }
      const type = blockType as PortalResultType;

      // #640: materialize — validate against the per-type contract and keep
      // the pin's recipe (its query + how to draw it), never rows. A data
      // block with no query to re-run is refused. Display blocks from
      // resolveDisplayBlock follow { type, content }.
      const { content } = await PortalResultPinService.materialize(
        type,
        block.content,
        { stationId: portal.stationId, organizationId, userId }
      );

      const now = new DateFactory("UTC").now().getTime();
      // #1370: the pin and the period sets its SQL names are written in one
      // transaction, so a set it uses can't be deleted from under it, and a
      // key the org doesn't have leaves no pin.
      // A text pin's content is a string: it has no SQL.
      const pinSql =
        typeof content === "string"
          ? undefined
          : (content as { pipeline?: { sql?: string } }).pipeline?.sql;
      const periodSetKeys = pinSql
        ? collectPeriodSetKeys(parsePortalSql(pinSql))
        : [];
      const portalResult = await DbService.transaction(async (tx) => {
        const created = await DbService.repository.portalResults.create(
          {
            id: SystemUtilities.id.v4.generate(),
            organizationId,
            stationId: portal.stationId,
            portalId,
            messageId: messageId ?? null,
            blockIndex: blockIndex ?? null,
            name,
            type,
            content: content as Record<string, unknown>,
            // #640: the pin's data executes as the user who pinned it.
            definerPrincipalType: "user",
            definerPrincipalId: userId,
            created: now,
            createdBy: userId,
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          },
          tx
        );
        await PeriodSetReferenceService.registerSql(
          organizationId,
          "pin",
          created.id,
          periodSetKeys,
          tx
        );
        return created;
      });

      logger.info(
        { id: portalResult.id, portalId, stationId: portal.stationId },
        "Portal result pinned"
      );

      // #472: precompute the low-zoom dissolve for a polygon choropleth pin.
      // Best-effort — never blocks or fails the pin.
      await DissolvePrecomputeService.enqueueForPin({
        portalResultId: portalResult.id,
        organizationId,
        userId,
        type,
        content: content as Record<string, unknown>,
      });

      return HttpService.success(res, { portalResult }, 201);
    } catch (error) {
      logger.error({ error }, "Failed to pin portal result");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_RESULT_NOT_FOUND,
              "Failed to pin result"
            )
      );
    }
  }
);

// ── POST /api/portal-results/sources (#1389) ──────────────────────────────

/**
 * @openapi
 * /api/portal-results/sources:
 *   post:
 *     tags:
 *       - Portal Results
 *     summary: Pin a saved view or an entity
 *     description: >
 *       #1389: pin a curated view or a connector entity directly, without a
 *       portal. The pin stores no query: its data is its source's rows, read
 *       each time as whoever the pin runs as (the caller, at first). Needs
 *       permission to create pins and read on the source.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PinSourceBody'
 *     responses:
 *       201:
 *         description: The new pin
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   type: object
 *                   properties:
 *                     portalResult:
 *                       $ref: '#/components/schemas/PortalResult'
 *       400:
 *         description: Invalid payload (`PORTAL_RESULT_INVALID_PAYLOAD`), e.g. both a view and an entity, or neither
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller can't create pins (`PERMISSION_DENIED`)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: >
 *           No view (`CURATED_VIEW_NOT_FOUND`) or entity
 *           (`CONNECTOR_ENTITY_NOT_FOUND`) the caller can read with that id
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
portalResultsRouter.post(
  "/sources",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = PinSourceBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_RESULT_INVALID_PAYLOAD,
            "Invalid pin source payload",
            parsed.error
          )
        );
      }
      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;
      await PermissionService.check(ctx, "resource.write", {
        type: "pin",
        createdBy: userId,
      });
      const body = parsed.data;
      const set = await PermissionService.loadSet(ctx);
      // Unreadable == absent: a deleted, other-org or unreadable source 404s.
      let label: string;
      let source: {
        curatedViewId: string | null;
        connectorEntityId: string | null;
      };
      if ("curatedViewId" in body) {
        const view = await DbService.repository.curatedViews.findById(
          body.curatedViewId
        );
        if (
          !ObjectAccessService.readableInOrg(
            set,
            organizationId,
            "curated_view",
            view
          )
        ) {
          throw new ApiError(
            404,
            ApiCode.CURATED_VIEW_NOT_FOUND,
            "Curated view not found"
          );
        }
        label = view.label;
        source = { curatedViewId: view.id, connectorEntityId: null };
      } else {
        const entity = await DbService.repository.connectorEntities.findById(
          body.connectorEntityId
        );
        if (
          !ObjectAccessService.readableInOrg(
            set,
            organizationId,
            "entity",
            entity
          )
        ) {
          throw new ApiError(
            404,
            ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
            "Connector entity not found"
          );
        }
        label = entity.label;
        source = { curatedViewId: null, connectorEntityId: entity.id };
      }

      const now = new DateFactory("UTC").now().getTime();
      const portalResult = await DbService.repository.portalResults.create({
        id: SystemUtilities.id.v4.generate(),
        organizationId,
        stationId: null,
        ...source,
        portalId: null,
        messageId: null,
        blockIndex: null,
        name: body.name ?? label,
        type: "data-table",
        // A pin of a view or an entity stores no query: its rows are its
        // source's, read each time.
        content: {},
        definerPrincipalType: "user",
        definerPrincipalId: userId,
        created: now,
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });
      logger.info({ id: portalResult.id, ...source }, "View or entity pinned");
      return HttpService.success(res, { portalResult }, 201);
    } catch (error) {
      logger.error({ error }, "Failed to pin a view or entity");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(500, ApiCode.PORTAL_RESULT_NOT_FOUND, "Failed to pin")
      );
    }
  }
);

// ── GET /api/portal-results/:id/data ──────────────────────────────────────

/**
 * @openapi
 * /api/portal-results/{id}/data:
 *   get:
 *     tags:
 *       - Portal Results
 *     summary: A pinned result's data, live, as its definer sees it
 *     description: >
 *       #640: a pin stores no rows. This executes its stored query on every
 *       read, read-only and under the **definer's** current access (#1248:
 *       a user, by default the one who pinned it; a group; or each reader's
 *       own), never the org's. Any caller who can
 *       read the pin may call it. Nothing is persisted. A large result is a
 *       query handle that belongs to the pin, so the pin's readers can page it.
 *       Free and unmetered; shares the per-org widget-refresh rate window.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Pinned result id
 *     responses:
 *       200:
 *         description: >
 *           The pin's data, inline or as a pin-owned handle. A tiled map pin
 *           answers `{ kind: "tiles" }` once its query plans as the definer:
 *           it draws from its tile endpoint, so the query isn't run here.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/WidgetRefreshResponse'
 *       404:
 *         description: No pin the caller can read with this id (or cross-org)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >
 *           `PORTAL_RESULT_NOT_REEXECUTABLE` when the pin has no stored query;
 *           when its definer can no longer reach the data,
 *           `PORTAL_RESULT_DEFINER_ACCESS_LOST` for a caller who manages the
 *           pin and `PORTAL_RESULT_DATA_UNAVAILABLE` otherwise; when the group
 *           it runs as was deleted, `PORTAL_RESULT_DEFINER_GROUP_DELETED` for
 *           a caller who can choose whose access it runs with and
 *           `PORTAL_RESULT_DATA_UNAVAILABLE` otherwise
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: Per-org rate limit exceeded
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.get(
  "/:id/data",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;

      // After the cheap rate-limit gate, so a nonexistent id is still bounded.
      await consumeVizRefreshBudget(organizationId);

      const notFound = () =>
        new ApiError(
          404,
          ApiCode.PORTAL_RESULT_NOT_FOUND,
          "Portal result not found"
        );
      const row = await DbService.repository.portalResults.findById(
        req.params.id
      );
      if (!row || row.organizationId !== organizationId) {
        return next(notFound());
      }
      // Reading a pin's data is reading the pin: a read-only sharee may.
      const set = await PermissionService.loadSet(ctx);
      const object = { type: "pin", id: row.id, createdBy: row.createdBy };
      if (!set.can("resource.read", object)) return next(notFound());

      // Read-only work, safe to stop mid-statement when the client leaves.
      setDbCancelPolicy("always");
      const payload = await PortalVizRefreshService.executePin(row, {
        userId,
        canWrite: set.can("resource.write", object),
        canPublish: set.can("resource.publish", object),
      });
      return HttpService.success(res, payload);
    } catch (err) {
      return next(err);
    }
  }
);

// ── GET /api/portal-results ───────────────────────────────────────────────

/**
 * @openapi
 * /api/portal-results:
 *   get:
 *     tags:
 *       - Portal Results
 *     summary: List pinned results
 *     description: Returns pinned portal results scoped to the organization, optionally filtered by station.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: sortBy, schema: { type: string, enum: [created], default: created } }
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/offsetParam'
 *       - $ref: '#/components/parameters/sortOrderParam'
 *       - in: query
 *         name: stationId
 *         schema:
 *           type: string
 *         description: Filter results by station ID
 *       - in: query
 *         name: portalId
 *         schema:
 *           type: string
 *         description: Filter results by portal ID
 *       - { in: query, name: tagIds, required: false, schema: { type: string }, description: "#1070: comma-separated tag ids; only objects carrying any of them. A tag the caller can't read matches nothing." }
 *       - $ref: '#/components/parameters/favoriteFilterParam'
 *       - { in: query, name: include, required: false, schema: { type: string }, description: "Comma-separated relations: `portal` names each pin's source portal; `tags` attaches each pin's readable tags (#1070)." }
 *     responses:
 *       200:
 *         description: Portal results retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PortalResultListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (PORTAL_RESULT_INVALID_QUERY)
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
portalResultsRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = PortalResultListRequestQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.PORTAL_RESULT_INVALID_QUERY,
          "Invalid portal result list query",
          parsedQuery.error
        )
      );
    }
    try {
      const {
        limit,
        offset,
        sortOrder,
        search,
        stationId,
        portalId,
        include,
        tagIds: tagIdsRaw,
        favorite,
      } = parsedQuery.data;
      const ctx = req.application!.metadata;
      const { organizationId } = ctx;

      const filters: SQL[] = [eq(portalResults.organizationId, organizationId)];
      if (stationId) {
        filters.push(eq(portalResults.stationId, stationId));
      }
      if (portalId) {
        filters.push(eq(portalResults.portalId, portalId));
      }
      if (search) {
        filters.push(ilikeContains(portalResults.name, search));
      }
      // #621: object-level visibility — own + system + shared pins; undefined =
      // see-all (owner/admin).
      const set = await PermissionService.loadSet(ctx);
      const visibility = set.visibilityPredicate("pin", {
        createdByCol: portalResults.createdBy,
        idCol: portalResults.id,
      });
      if (visibility) filters.push(visibility);
      // #1070: pins carrying any of the tags the caller can read.
      const tagIds = await TagAssignmentService.readableTagIds(
        set,
        organizationId,
        tagIdsRaw
      );
      if (tagIds) {
        filters.push(
          DbService.repository.entityTagAssignments.taggedWithAny(
            "pin",
            portalResults.id,
            tagIds
          )
        );
      }
      // #1072: only the caller's favorites.
      if (favorite === "true") {
        filters.push(
          FavoriteService.onlyFavorites(ctx, "pin", portalResults.id)
        );
      }
      const where = and(...filters);

      const include_ = include
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const listOpts = {
        limit,
        offset,
        orderBy: { column: portalResults.created, direction: sortOrder },
        include: include_,
        // #694: name a pin's source portal only when the caller can read it.
        portalVisibility: set.visibilityPredicate("portal", {
          createdByCol: portals.createdBy,
          idCol: portals.id,
        }),
      };

      const [data, total] = await Promise.all([
        DbService.repository.portalResults.findMany(where, listOpts),
        DbService.repository.portalResults.count(where),
      ]);

      // #640: each pin names its definer, so a sharee knows whose access it
      // shows.
      const definers = await PinDefinerService.describeMany(data, ctx.userId);
      const tagsByPin = include_?.includes("tags")
        ? await TagAssignmentService.tagsForTargets(
            set,
            "pin",
            data.map((row) => row.id)
          )
        : null;
      // #1072: the caller's star on each pin.
      const starred = await FavoriteService.attach(ctx, "pin", data);
      return HttpService.success<PortalResultListResponsePayload>(res, {
        // #688: each pin with the caller's capabilities on it.
        portalResults: ObjectCapabilitiesService.attach(
          set,
          "pin",
          starred.map((row) => ({
            ...row,
            ...definers.get(row.id)!,
            ...(tagsByPin && { tags: tagsByPin.get(row.id) ?? [] }),
          }))
        ) as unknown as PortalResultListResponsePayload["portalResults"],
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error({ error }, "Failed to list portal results");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_RESULT_NOT_FOUND,
              "Failed to list portal results"
            )
      );
    }
  }
);

// ── GET /api/portal-results/:id ───────────────────────────────────────────

/**
 * @openapi
 * /api/portal-results/{id}:
 *   get:
 *     tags: [Portal Results]
 *     summary: Fetch a single portal result
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The portal result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 portalResult: { $ref: '#/components/schemas/PortalResultWithCapabilities' }
 *       404:
 *         description: No such portal result (`PORTAL_RESULT_NOT_FOUND`)
 */
portalResultsRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;
      const { organizationId } = ctx;

      const portalResult =
        await DbService.repository.portalResults.findById(id);
      if (!portalResult || portalResult.organizationId !== organizationId) {
        return next(
          new ApiError(
            404,
            ApiCode.PORTAL_RESULT_NOT_FOUND,
            "Portal result not found"
          )
        );
      }

      // #621: object-level read visibility (own + system + shared). A pin the
      // caller can't see 404s, mirroring the list.
      const set = await PermissionService.loadSet(ctx);
      const object = { type: "pin", id, createdBy: portalResult.createdBy };
      if (!set.can("resource.read", object)) {
        return next(
          new ApiError(
            404,
            ApiCode.PORTAL_RESULT_NOT_FOUND,
            "Portal result not found"
          )
        );
      }
      return HttpService.success<PortalResultGetResponsePayload>(
        res,
        await pinView(ctx, set, portalResult)
      );
    } catch (error) {
      logger.error({ error }, "Failed to get portal result");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_RESULT_NOT_FOUND,
              "Failed to get portal result"
            )
      );
    }
  }
);

/** One pin as the caller sees it: `GET /:id` and `PUT /:id/definer`. */
async function pinView(
  ctx: PermissionContext,
  set: PermissionSet,
  portalResult: PortalResultSelect
): Promise<PortalResultGetResponsePayload> {
  const [definer, isFavorite, sourcePortal] = await Promise.all([
    PinDefinerService.describe(portalResult, ctx.userId),
    FavoriteService.isFavorite(ctx, "pin", portalResult.id),
    portalResult.portalId
      ? DbService.repository.portals.findById(portalResult.portalId)
      : Promise.resolve(undefined),
  ]);
  // #1127: whether the caller can open the source portal, by the same
  // check the portal routes run (a shared pin's portal is its creator's).
  const portalReadable =
    !!sourcePortal &&
    sourcePortal.organizationId === ctx.organizationId &&
    set.can("resource.read", {
      type: "portal",
      id: sourcePortal.id,
      createdBy: sourcePortal.createdBy,
    });
  // #1389: the view or entity it was made from, by name, to every reader.
  const [described] = await DbService.repository.portalResults.withSources([
    portalResult,
  ]);
  // Whether its name links: the caller reads the live source.
  const sourceRow = portalResult.curatedViewId
    ? await DbService.repository.curatedViews.findById(
        portalResult.curatedViewId
      )
    : portalResult.connectorEntityId
      ? await DbService.repository.connectorEntities.findById(
          portalResult.connectorEntityId
        )
      : undefined;
  const sourceReadable = ObjectAccessService.readableInOrg(
    set,
    ctx.organizationId,
    portalResult.curatedViewId ? "curated_view" : "entity",
    sourceRow
  );
  // #688: capabilities replace the #621 canShare/canWrite/canDelete flags.
  return {
    portalResult: {
      ...described!,
      ...definer,
      capabilities: ObjectCapabilitiesService.for(set, "pin", portalResult),
      isFavorite,
      portalReadable,
      sourceReadable,
    } as unknown as PortalResultGetResponsePayload["portalResult"],
  };
}

// ── PUT /api/portal-results/:id/definer (#1248) ───────────────────────────

const parseDefinerBody = (body: unknown) => {
  const parsed = PinDefinerChangeBodySchema.safeParse(body);
  if (!parsed.success) {
    throw invalidPayload(
      ApiCode.PORTAL_RESULT_DEFINER_INVALID_PAYLOAD,
      "Invalid pin access payload",
      parsed.error
    );
  }
  return parsed.data;
};

/**
 * @openapi
 * /api/portal-results/{id}/definer:
 *   put:
 *     tags:
 *       - Portal Results
 *     summary: Choose whose access a pin runs with
 *     description: >
 *       #1248: run the pin's data as the caller (`user`), as a group the
 *       caller belongs to (`group`), or as each viewer's own access
 *       (`viewer`). A person or a group needs `publish` on the pin; a group
 *       also needs membership, read on the group, and every view the group
 *       reads readable by the caller. Each viewer needs `write`. Audited as
 *       `pin.definer.change`; choosing the access the pin already has is
 *       checked the same way and writes nothing.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PinDefinerChangeBody'
 *     responses:
 *       200:
 *         description: The pin, as `GET /api/portal-results/{id}` returns it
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
 *                     portalResult:
 *                       $ref: '#/components/schemas/PortalResultWithCapabilities'
 *       400:
 *         description: >-
 *           PORTAL_RESULT_DEFINER_INVALID_PAYLOAD: the body failed its schema
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: >-
 *           PERMISSION_DENIED without `publish` (or `write` for each viewer);
 *           PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER for a group the caller
 *           isn't in; PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER when the group
 *           reads a view the caller can't (`details.views` names them)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: >-
 *           PORTAL_RESULT_NOT_FOUND for a pin the caller can't read;
 *           GROUP_NOT_FOUND for a group that is gone or unreadable
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           PORTAL_RESULT_NOT_REEXECUTABLE for a pin with no query to run;
 *           PORTAL_RESULT_SOURCES_UNRESOLVED when switching to each viewer
 *           and the views its query names can't be read with its current
 *           access
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.put(
  "/:id/definer",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const body = parseDefinerBody(req.body);
      const updated = await PinDefinerChangeService.change(
        ctx,
        req.params.id,
        body,
        auditContextFromRequest(req)
      );
      const set = await PermissionService.loadSet(ctx);
      return HttpService.success<PinDefinerChangeResponsePayload>(
        res,
        await pinView(ctx, set, updated)
      );
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/portal-results/{id}/definer/preview:
 *   post:
 *     tags:
 *       - Portal Results
 *     summary: Preview a pin with different access
 *     description: >
 *       #1248: the pin's data as it shows now (`before`) and as it would
 *       with the access in the body (`after`), a sample of rows each (a map
 *       answers `map` once its query plans). An access that can't reach the
 *       data is `unavailable` with the refusal's code. Same checks as the
 *       PUT; nothing is written. Counts against the organization's
 *       widget-refresh budget (429).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PinDefinerChangeBody'
 *     responses:
 *       200:
 *         description: Both sides of the preview
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PinDefinerPreviewResponsePayload'
 *       400:
 *         description: PORTAL_RESULT_DEFINER_INVALID_PAYLOAD
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: As for the PUT
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: As for the PUT
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: PORTAL_RESULT_NOT_REEXECUTABLE for a pin with no query to run
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: VIZ_REFRESH_RATE_LIMITED, the organization's widget-refresh budget for this minute is spent
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.post(
  "/:id/definer/preview",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const body = parseDefinerBody(req.body);
      // It runs the pin's query twice: the same per-org budget as a refresh.
      await consumeVizRefreshBudget(ctx.organizationId);
      // Read-only work, safe to stop mid-statement when the client leaves.
      setDbCancelPolicy("always");
      return HttpService.success<PinDefinerPreviewResponsePayload>(
        res,
        await PinDefinerChangeService.preview(ctx, req.params.id, body)
      );
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/portal-results/{id}/exposure:
 *   get:
 *     tags:
 *       - Portal Results
 *     summary: What sharing a pin shows
 *     description: >
 *       #1248: for a pin that runs as a person or a group, each view its
 *       query reads with that access, with its column count and a row count
 *       (null when counting ran out of time). Only views the caller can read
 *       themselves are listed. A pin that runs as each viewer lists no
 *       sources: every reader sees only their own access. Needs `share`, and
 *       counts against the organization's widget-refresh budget (429).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     responses:
 *       200:
 *         description: The pin's exposure
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PinExposureResponsePayload'
 *       403:
 *         description: PERMISSION_DENIED without `share` on the pin
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No pin the caller can read with this id
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           The pin's access can no longer reach its data (the codes
 *           `GET /api/portal-results/{id}/data` answers)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: VIZ_REFRESH_RATE_LIMITED, the organization's widget-refresh budget for this minute is spent
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.get(
  "/:id/exposure",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      // A count per source: the same per-org budget as a refresh.
      await consumeVizRefreshBudget(ctx.organizationId);
      setDbCancelPolicy("always");
      return HttpService.success<PinExposureResponsePayload>(
        res,
        await PinDefinerChangeService.exposure(ctx, req.params.id)
      );
    } catch (error) {
      return next(error);
    }
  }
);

// ── viewer sources (#1248) ────────────────────────────────────────────────

/** A pin the caller can read that runs as each viewer (404 / 409 else). */
async function loadViewerPin(
  ctx: PermissionContext,
  id: string
): Promise<PortalResultSelect> {
  const row = await DbService.repository.portalResults.findById(id);
  const set = await PermissionService.loadSet(ctx);
  if (
    !row ||
    row.organizationId !== ctx.organizationId ||
    !set.can("resource.read", {
      type: "pin",
      id: row.id,
      createdBy: row.createdBy,
    })
  ) {
    throw new ApiError(
      404,
      ApiCode.PORTAL_RESULT_NOT_FOUND,
      "Portal result not found"
    );
  }
  if (row.definerPrincipalType !== "viewer") {
    throw new ApiError(
      409,
      ApiCode.PORTAL_RESULT_NOT_VIEWER_MODE,
      "This pin doesn't run as each viewer, so it has no sources to choose."
    );
  }
  return row;
}

/**
 * @openapi
 * /api/portal-results/{id}/viewer-sources:
 *   get:
 *     tags:
 *       - Portal Results
 *     summary: The caller's sources for a pin that runs as each viewer
 *     description: >
 *       #1248: each view key the pin's query names, the caller's readable
 *       views of that source's entity that have every column the query
 *       uses (by label), the caller's choice, and the view standing in (the
 *       choice, else the first). Needs read on the pin.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     responses:
 *       200:
 *         description: The caller's sources
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PinViewerSourcesResponsePayload'
 *       404:
 *         description: No pin the caller can read with this id
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: PORTAL_RESULT_NOT_VIEWER_MODE
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.get(
  "/:id/viewer-sources",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const row = await loadViewerPin(ctx, req.params.id);
      return HttpService.success<PinViewerSourcesResponsePayload>(res, {
        sources: await ViewerSourceService.state(row, ctx.userId),
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /api/portal-results/{id}/viewer-sources/{key}:
 *   put:
 *     tags:
 *       - Portal Results
 *     summary: Choose the view that stands in for one source, for the caller
 *     description: >
 *       #1248: the caller's own choice, for a pin that runs as each viewer.
 *       The view must be one of their candidates for that source. Needs read
 *       on the pin. Answers the caller's sources, as the GET does.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *       - in: path
 *         name: key
 *         required: true
 *         schema:
 *           type: string
 *         description: The view key the pin's query names
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PinViewerSourceChoiceBody'
 *     responses:
 *       200:
 *         description: The caller's sources
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PinViewerSourcesResponsePayload'
 *       400:
 *         description: PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No pin the caller can read with this id
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: PORTAL_RESULT_NOT_VIEWER_MODE
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: >-
 *           PORTAL_RESULT_SOURCE_INVALID: no such source, or a view that
 *           isn't one of the caller's candidates for it
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalResultsRouter.put(
  "/:id/viewer-sources/:key",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.application!.metadata;
      const parsed = PinViewerSourceChoiceBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD,
            "Invalid viewer source payload",
            parsed.error
          )
        );
      }
      const row = await loadViewerPin(ctx, req.params.id);
      const { curatedViewId } = parsed.data;
      // #1389: null chooses the whole entity, which only a pin of a view or
      // an entity offers; a pin of a portal result reads through views.
      if (curatedViewId === null && row.stationId !== null) {
        throw new ApiError(
          422,
          ApiCode.PORTAL_RESULT_SOURCE_INVALID,
          "Only a pin of a view or an entity can read the whole entity."
        );
      }
      await ViewerSourceService.choose(
        row,
        ctx.userId,
        req.params.key,
        curatedViewId
      );
      return HttpService.success<PinViewerSourcesResponsePayload>(res, {
        sources: await ViewerSourceService.state(row, ctx.userId),
      });
    } catch (error) {
      return next(error);
    }
  }
);

// ── PATCH /api/portal-results/:id ─────────────────────────────────────────

/**
 * @openapi
 * /api/portal-results/{id}:
 *   patch:
 *     tags:
 *       - Portal Results
 *     summary: Rename a pinned result
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdatePortalResultBody'
 *     responses:
 *       200:
 *         description: Portal result renamed successfully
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
 *                     portalResult:
 *                       $ref: '#/components/schemas/PortalResult'
 *       400:
 *         description: >-
 *           PORTAL_RESULT_INVALID_PAYLOAD. The body failed its schema: a
 *           missing, blank or wrongly typed name, or an unknown key (#745).
 *           The message names the first issue; details.issues holds all of
 *           them.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Portal result not found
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
portalResultsRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;

      // #745: a wrongly typed or unknown key is a 400 naming it, not ignored.
      const parsed = UpdatePortalResultBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_RESULT_INVALID_PAYLOAD,
            "Invalid pin payload",
            parsed.error
          )
        );
      }
      // The schema trims, so the stored name is trimmed too.
      const { name } = parsed.data;

      // #621: renaming a pin is a write — own, owner/admin, or a read-write grant.
      // #713: one the caller can't read answers 404, like its GET.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(ctx),
        organizationId,
        "pin",
        await DbService.repository.portalResults.findById(id),
        "write",
        () =>
          new ApiError(
            404,
            ApiCode.PORTAL_RESULT_NOT_FOUND,
            "Portal result not found"
          )
      );

      const portalResult = await DbService.repository.portalResults.update(id, {
        name,
        updated: Date.now(),
        updatedBy: userId,
      } as never);

      logger.info({ id }, "Portal result renamed");

      return HttpService.success(res, { portalResult });
    } catch (error) {
      logger.error({ error }, "Failed to rename portal result");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_RESULT_NOT_FOUND,
              "Failed to rename portal result"
            )
      );
    }
  }
);

// ── DELETE /api/portal-results/:id ────────────────────────────────────────

/**
 * @openapi
 * /api/portal-results/{id}:
 *   delete:
 *     tags:
 *       - Portal Results
 *     summary: Delete a pinned result
 *     description: Soft-deletes a pinned portal result and removes its shares.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal result ID
 *     responses:
 *       200:
 *         description: Portal result deleted successfully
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
 *         description: Portal result not found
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
portalResultsRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;

      // #621: deleting a pin requires resource.delete — creator or owner/admin;
      // a read-write grantee cannot delete a shared pin.
      // #713: one the caller can't read answers 404, like its GET.
      ObjectAccessService.loadForVerb(
        await PermissionService.loadSet(ctx),
        organizationId,
        "pin",
        await DbService.repository.portalResults.findById(id),
        "delete",
        () =>
          new ApiError(
            404,
            ApiCode.PORTAL_RESULT_NOT_FOUND,
            "Portal result not found"
          )
      );

      // #1070: the pin's tags go with it, in one transaction. The pin's row
      // is written first: that waits out an assign holding it, so the sweep
      // then sees the assignment it committed.
      await DbService.transaction(async (tx) => {
        const deletedAt = Date.now();
        await DbService.repository.portalResults.softDelete(id, userId, tx);
        // #1370: and the period sets it used are free to delete.
        await PeriodSetReferenceService.removeForReferrer(
          organizationId,
          "pin",
          id,
          tx
        );
        await DbService.repository.entityTagAssignments.softDeleteByTargets(
          "pin",
          [id],
          userId,
          tx,
          deletedAt
        );
        // #1072: and every user's favorites of it.
        await DbService.repository.favorites.hardDeleteByTargets(
          "pin",
          [id],
          tx
        );
        // #1171: and its shares, as a curated view's go with it. They used to
        // stay in permission_grants, naming a deleted pin.
        await DbService.repository.permissionGrants.hardDeleteByResources(
          organizationId,
          "pin",
          [id],
          tx
        );
      });
      logger.info({ id }, "Portal result soft-deleted");

      return HttpService.success(res, { id });
    } catch (error) {
      logger.error({ error }, "Failed to delete portal result");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_RESULT_NOT_FOUND,
              "Failed to delete portal result"
            )
      );
    }
  }
);
