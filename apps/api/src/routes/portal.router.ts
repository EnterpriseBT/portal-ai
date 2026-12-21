import { Router, Response, NextFunction } from "express";
import { eq, and, inArray, type SQL } from "drizzle-orm";

import {
  PortalListRequestQuerySchema,
  CreatePortalBodySchema,
  SendMessageBodySchema,
  UpdatePortalBodySchema,
  type PortalListResponsePayload,
  type PortalGetResponsePayload,
  type PortalCreateResponsePayload,
  PortalGetRequestQuerySchema,
  PortalTurnCancelBodySchema,
  type PortalTurnCancelResponsePayload,
} from "@portalai/core/contracts";
import { createLogger } from "../utils/logger.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { DbService } from "../services/db.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import { AgentTurnCeilingService } from "../services/agent-turn-ceiling.service.js";
import { PortalTurnGuardService } from "../services/portal-turn-guard.service.js";
import {
  portals,
  portalMessages,
  portalResults,
  stations,
} from "../db/schema/index.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PortalAccessService } from "../services/portal-access.service.js";
import { PermissionService } from "../services/permission.service.js";
import { ObjectCapabilitiesService } from "../services/object-capabilities.service.js";
import { PortalService } from "../services/portal.service.js";
import { SystemUtilities } from "../utils/system.util.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "portal" });

/**
 * #1079: blank `stationName` on each row whose station the caller can't
 * read in their org (unreadable == absent), or that's deleted: the
 * repository skips soft-deleted rows. One query for the page's stations.
 */
async function withReadableStationNames<
  T extends { stationId: string; stationName?: string | null },
>(
  rows: T[],
  set: Awaited<ReturnType<typeof PermissionService.loadSet>>,
  organizationId: string
): Promise<T[]> {
  const ids = [...new Set(rows.map((row) => row.stationId))];
  if (ids.length === 0) return rows;
  const found = await DbService.repository.stations.findMany(
    and(eq(stations.organizationId, organizationId), inArray(stations.id, ids))
  );
  const readable = new Set(
    found
      .filter((station) =>
        ObjectAccessService.readableInOrg(
          set,
          organizationId,
          "station",
          station
        )
      )
      .map((station) => station.id)
  );
  return rows.map((row) =>
    readable.has(row.stationId) ? row : { ...row, stationName: null }
  );
}
export const portalRouter = Router();

// ── POST /api/portals ─────────────────────────────────────────────────────

/**
 * @openapi
 * /api/portals:
 *   post:
 *     tags:
 *       - Portals
 *     summary: Create a portal
 *     description: >-
 *       Creates a new portal session for the given station. The station must have at least one tool pack configured.
 *       An `initialMessage` is the portal's first question (#1079). After the station checks it's admitted against the
 *       agent-turn ceiling, and when admitted it's stored with the portal in one transaction, so the portal page's stream
 *       answers it. A refused message still creates the portal: the 201 carries `initialMessage.status: refused` with the
 *       reason and no message is stored.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreatePortalBody'
 *     responses:
 *       201:
 *         description: Portal created successfully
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
 *                     portalId:
 *                       type: string
 *                     stationContext:
 *                       type: object
 *                       additionalProperties: true
 *                     portal:
 *                       type: object
 *                       required: [id]
 *                       properties:
 *                         id:
 *                           type: string
 *                     initialMessage:
 *                       $ref: '#/components/schemas/InitialMessageOutcome'
 *       400:
 *         description: Invalid payload (PORTAL_INVALID_PAYLOAD, including a blank or over-long initialMessage) or station has no tool packs (PORTAL_STATION_NO_TOOLS). Nothing is written and no turn is counted
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Station not found, or not readable by the caller (#685)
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
portalRouter.post(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreatePortalBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_INVALID_PAYLOAD,
            "Invalid portal payload",
            parsed.error
          )
        );
      }

      const { organizationId, userId } = req.application!.metadata;
      const { stationId, initialMessage, timeZone } = parsed.data;

      // #685: a portal opens only on a station the caller can read
      // (unreadable == absent), and creating one is an owned write.
      const set = await PermissionService.loadSet(req.application!.metadata);
      const station = await DbService.repository.stations.findById(stationId);
      if (
        !station ||
        station.organizationId !== organizationId ||
        !set.can("resource.read", {
          type: "station",
          id: station.id,
          createdBy: station.createdBy,
        })
      ) {
        return next(
          new ApiError(404, ApiCode.STATION_NOT_FOUND, "Station not found")
        );
      }
      set.check("resource.write", { type: "portal", createdBy: userId });

      const result = await PortalService.createPortal({
        stationId,
        organizationId,
        userId,
        initialMessage,
        timeZone,
      });

      logger.info(
        { portalId: result.portalId, stationId, organizationId },
        "Portal created"
      );

      return HttpService.success<
        PortalCreateResponsePayload & {
          portalId: string;
          stationContext: unknown;
        }
      >(
        res,
        {
          portal: {
            id: result.portalId,
          } as unknown as PortalCreateResponsePayload["portal"],
          portalId: result.portalId,
          // #1100: the caller's identity is for the prompt; it isn't part
          // of this response (JSON drops the undefined key).
          stationContext: { ...result.stationContext, caller: undefined },
          // #1079: a refused first message is still a 201 (the portal was
          // created), so it carries no Retry-After header.
          ...(result.initialMessage && {
            initialMessage: result.initialMessage,
          }),
        },
        201
      );
    } catch (error) {
      logger.error({ error }, "Failed to create portal");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to create portal"
            )
      );
    }
  }
);

// ── GET /api/portals ──────────────────────────────────────────────────────

/**
 * @openapi
 * /api/portals:
 *   get:
 *     tags:
 *       - Portals
 *     summary: List portals
 *     description: Returns portals scoped to the authenticated user's organization, optionally filtered by station.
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
 *           enum: [created, lastOpened]
 *           default: created
 *         description: Field to sort portals by
 *       - in: query
 *         name: stationId
 *         schema:
 *           type: string
 *         description: Filter portals by station ID
 *       - in: query
 *         name: mine
 *         schema:
 *           type: string
 *           enum: ["true"]
 *         description: Only the caller's own portals, even when their grants let them see others'
 *       - in: query
 *         name: include
 *         schema:
 *           type: string
 *           enum: [station]
 *         description: "`station` adds each portal's `stationName`: null when the caller can't read the station or it's deleted (#1079)"
 *     responses:
 *       200:
 *         description: Portals retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PortalListResponse'
 *       400:
 *         description: Malformed query, e.g. limit, offset or sortOrder (PORTAL_INVALID_QUERY)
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
portalRouter.get(
  "/",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a malformed query is a 400 naming the field, not a 500.
    const parsedQuery = PortalListRequestQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.PORTAL_INVALID_QUERY,
          "Invalid portal list query",
          parsedQuery.error
        )
      );
    }
    try {
      const { limit, offset, sortOrder, sortBy, stationId, include, mine } =
        parsedQuery.data;
      const { organizationId, userId } = req.application!.metadata;

      const filters: SQL[] = [eq(portals.organizationId, organizationId)];
      if (stationId) {
        filters.push(eq(portals.stationId, stationId));
      }
      // #1075: the caller's own, whatever else their grants let them see.
      if (mine) {
        filters.push(eq(portals.createdBy, userId));
      }
      // #685: portals are per-user. #1127: everyone sees their own, owners
      // and admins included; others' only through an explicit portal grant.
      const set = await PermissionService.loadSet(req.application!.metadata);
      const visibility = set.visibilityPredicate("portal", {
        createdByCol: portals.createdBy,
        idCol: portals.id,
      });
      if (visibility) filters.push(visibility);
      const where = and(...filters);

      const sortColumn =
        sortBy === "lastOpened" ? portals.lastOpened : portals.created;

      const include_ = include
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const listOpts = {
        limit,
        offset,
        orderBy: { column: sortColumn, direction: sortOrder },
        include: include_,
      };

      const [rows, total] = await Promise.all([
        DbService.repository.portals.findMany(where, listOpts),
        DbService.repository.portals.count(where),
      ]);
      // #1079: a list hides what the caller can't read. The join names any
      // station, so a portal on one the caller can't read (or one that's
      // deleted) keeps its row without the station's name.
      const data = include_?.includes("station")
        ? await withReadableStationNames(rows, set, organizationId)
        : rows;

      return HttpService.success<PortalListResponsePayload>(res, {
        // #688: each row with the caller's capabilities.
        portals: ObjectCapabilitiesService.attach(
          set,
          "portal",
          data
        ) as unknown as PortalListResponsePayload["portals"],
        total,
        limit,
        offset,
      });
    } catch (error) {
      logger.error({ error }, "Failed to list portals");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to list portals"
            )
      );
    }
  }
);

// ── GET /api/portals/:id ──────────────────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}:
 *   get:
 *     tags:
 *       - Portals
 *     summary: Get a portal
 *     description: Returns a portal with its full message history.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *       - in: query
 *         name: include
 *         schema:
 *           type: string
 *         description: Comma-separated relations to include (e.g. "pinnedResults")
 *     responses:
 *       200:
 *         description: Portal retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/PortalWithMessages'
 *       400:
 *         description: Malformed query, e.g. a repeated include (PORTAL_INVALID_QUERY)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user)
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
portalRouter.get(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // #756: a repeated `include` (an array) is a 400, not a TypeError's 500.
    const parsedQuery = PortalGetRequestQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return next(
        invalidPayload(
          ApiCode.PORTAL_INVALID_QUERY,
          "Invalid portal query",
          parsedQuery.error
        )
      );
    }
    try {
      const { id } = req.params;
      const include_ =
        parsedQuery.data.include
          ?.split(",")
          .map((s) => s.trim())
          .filter(Boolean) ?? [];

      // #685: readable by the caller (per-user), else 404.
      const { set } = await PortalAccessService.load(
        req.application!.metadata,
        id
      );

      const { portal, messages, pinnedBlocks } = await PortalService.getPortal(
        id,
        { include: include_ }
      );

      return HttpService.success<PortalGetResponsePayload>(res, {
        portal: {
          ...portal,
          capabilities: ObjectCapabilitiesService.for(set, "portal", portal),
        } as unknown as PortalGetResponsePayload["portal"],
        messages: messages as unknown as PortalGetResponsePayload["messages"],
        ...(pinnedBlocks ? { pinnedBlocks } : {}),
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch portal");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to fetch portal"
            )
      );
    }
  }
);

// ── DELETE /api/portals/:id/messages ──────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}/messages:
 *   delete:
 *     tags:
 *       - Portals
 *     summary: Reset a portal
 *     description: Deletes all messages in the portal, resetting the conversation.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *     responses:
 *       200:
 *         description: Messages deleted successfully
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
 *                     portalId:
 *                       type: string
 *                     deletedMessages:
 *                       type: number
 *       409:
 *         description: A turn is running or about to start, or its state could not be read (PORTAL_TURN_IN_PROGRESS, #1244); cancel it and wait for it to settle first. Nothing is deleted.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: The tier's un-charged agent-turn send ceiling is exhausted (AGENT_TURN_LIMITED); Retry-After carries the window reset. Nothing is written or charged.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller can read the portal but not change it (#685)
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user)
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
portalRouter.delete(
  "/:id/messages",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      // #685: resetting the conversation writes to the portal.
      await PortalAccessService.load(req.application!.metadata, id, "write");

      // #1244: a running turn saves its answer when it ends, even when
      // cancelled, so clearing now would leave that answer behind in the
      // cleared conversation. That includes a message just posted whose
      // stream hasn't taken the turn yet (its send claim). The web cancels
      // and waits first.
      if (await PortalTurnGuardService.isTurnClaimed(id)) {
        return next(
          new ApiError(
            409,
            ApiCode.PORTAL_TURN_IN_PROGRESS,
            "This portal is still answering. Cancel the answer, then clear the conversation."
          )
        );
      }

      const deletedMessages = await PortalService.resetPortal(id);

      logger.info({ portalId: id, deletedMessages }, "Portal reset");

      return HttpService.success(res, { portalId: id, deletedMessages });
    } catch (error) {
      logger.error({ error }, "Failed to reset portal");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to reset portal"
            )
      );
    }
  }
);

// ── POST /api/portals/:id/turn/cancel ─────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}/turn/cancel:
 *   post:
 *     tags: [Portals]
 *     summary: Cancel the running answer
 *     description: >
 *       Stops the turn answering the portal's newest message, on whichever
 *       instance runs it (#1244). The turn ends at its next step, keeping what
 *       already completed, and its stream ends with `turn_cancelled`. Needs
 *       write on the portal, as running a turn does. Idempotent: a repeat
 *       answers 202 again.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *     responses:
 *       202:
 *         description: The cancel is recorded and announced; the turn stops at its next step
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/PortalTurnCancelResponsePayload'
 *       400:
 *         description: The body carries a key (PORTAL_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller can read the portal but not change it (PERMISSION_DENIED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Portal not found, or not readable by the caller (PORTAL_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: The newest message is already answered, or nothing is answering it (PORTAL_TURN_NOT_RUNNING)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       503:
 *         description: The cancel couldn't be recorded (PORTAL_TURN_CANCEL_UNAVAILABLE); nothing was signalled
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalRouter.post(
  "/:id/turn/cancel",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const caller = req.application!.metadata;

      const parsed = PortalTurnCancelBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_INVALID_PAYLOAD,
            "Invalid cancel payload",
            parsed.error
          )
        );
      }

      // Readable by the caller (else 404) and writable (else 403): the same
      // permission running a turn needs.
      await PortalAccessService.load(caller, id, "write");

      // Nothing to cancel unless the newest row is unanswered and something
      // holds its turn (#1244 code review: a flag recorded for a row with
      // nothing running cancelled its next run on sight).
      const newest = await DbService.repository.portalMessages.findNewest(id);
      if (
        newest?.role !== "user" ||
        !(await PortalTurnGuardService.isTurnClaimed(id))
      ) {
        return next(
          new ApiError(
            409,
            ApiCode.PORTAL_TURN_NOT_RUNNING,
            "There's no answer being generated to cancel."
          )
        );
      }

      try {
        await PortalTurnGuardService.requestCancel(
          id,
          newest.id,
          caller.userId
        );
      } catch (err) {
        logger.warn({ err, portalId: id }, "Turn cancel couldn't be recorded");
        return next(
          new ApiError(
            503,
            ApiCode.PORTAL_TURN_CANCEL_UNAVAILABLE,
            "The answer couldn't be cancelled right now. Try again in a moment."
          )
        );
      }

      logger.info(
        { portalId: id, messageId: newest.id, userId: caller.userId },
        "Turn cancel requested"
      );
      const payload: PortalTurnCancelResponsePayload = { messageId: newest.id };
      return HttpService.success(res, payload, 202);
    } catch (error) {
      logger.error({ error }, "Failed to cancel portal turn");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to cancel the answer"
            )
      );
    }
  }
);

// ── POST /api/portals/:id/messages ────────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}/messages:
 *   post:
 *     tags:
 *       - Portals
 *     summary: Send a message
 *     description: Persists a user message to the portal. Connect to the SSE stream endpoint to receive the AI response.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/SendMessageBody'
 *     responses:
 *       200:
 *         description: Message persisted, streaming started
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
 *                     portalId:
 *                       type: string
 *                     status:
 *                       type: string
 *                       example: streaming
 *       400:
 *         description: Invalid message payload (PORTAL_INVALID_PAYLOAD)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: The caller can read the portal but not change it (#685)
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user, `PORTAL_NOT_FOUND`); or its station is deleted or no longer readable by the caller (#699, `STATION_NOT_FOUND`). Nothing is written
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: The portal's newest turn is still generating (PORTAL_TURN_IN_PROGRESS, #1139). Nothing is written or counted against the turn ceiling
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: The org's agent-turn ceiling refused the turn (AGENT_TURN_LIMITED). Nothing is written
 *         headers:
 *           Retry-After: { description: Seconds until the ceiling's window resets, schema: { type: integer } }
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
// ── PATCH /api/portals/:id ───────────────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}:
 *   patch:
 *     tags:
 *       - Portals
 *     summary: Update a portal
 *     description: Updates portal fields. At least one of `name` or `lastOpened` must be provided.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdatePortalBody'
 *     responses:
 *       200:
 *         description: Portal updated successfully
 *       400:
 *         description: >-
 *           PORTAL_INVALID_PAYLOAD. The body failed its schema: neither name
 *           nor lastOpened, a wrongly typed field, or an unknown key (#745).
 *           The message names the first issue; details.issues holds all of
 *           them.
 *       403:
 *         description: The caller can read the portal but not change it (#685)
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user)
 *       500:
 *         description: Internal server error
 */
portalRouter.patch(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId } = req.application!.metadata;

      // #745: a wrongly typed or unknown key is a 400 naming it, not ignored.
      const parsed = UpdatePortalBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_INVALID_PAYLOAD,
            "Invalid portal payload",
            parsed.error
          )
        );
      }
      const { name, lastOpened } = parsed.data;

      // #685: renaming or touching the portal writes to it.
      await PortalAccessService.load(req.application!.metadata, id, "write");

      const now = SystemUtilities.utc.now().getTime();
      const updates: Record<string, unknown> = {
        updated: now,
        updatedBy: userId,
      };
      if (name !== undefined) {
        updates.name = name;
      }
      if (lastOpened !== undefined) {
        updates.lastOpened = lastOpened;
      }

      const portal = await DbService.repository.portals.update(
        id,
        updates as never
      );

      logger.info({ id }, "Portal updated");

      return HttpService.success(res, { portal });
    } catch (error) {
      logger.error({ error }, "Failed to update portal");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to update portal"
            )
      );
    }
  }
);

// ── DELETE /api/portals/:id ───────────────────────────────────────────────

/**
 * @openapi
 * /api/portals/{id}:
 *   delete:
 *     tags: [Portals]
 *     summary: Delete a portal
 *     description: >
 *       Cascades to the portal's results. Clients invalidate both `portals` and
 *       `portalResults` query keys on success.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Deleted; echoes the id
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: string }
 *       403:
 *         description: The caller can read the portal but not change it (#685)
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user) (`PORTAL_NOT_FOUND`)
 */
portalRouter.delete(
  "/:id",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { userId } = req.application!.metadata;

      // #685: readable by the caller (else 404) and deletable (else 403).
      await PortalAccessService.load(req.application!.metadata, id, "delete");

      await DbService.transaction(async (tx) => {
        // Detach pinned results — keep them but remove the portal link
        await tx
          .update(portalResults)
          .set({ portalId: null, updated: Date.now(), updatedBy: userId })
          .where(eq(portalResults.portalId, id));

        // Hard-delete messages — no value without the portal
        await tx.delete(portalMessages).where(eq(portalMessages.portalId, id));

        // Soft-delete the portal
        await DbService.repository.portals.softDelete(id, userId, tx);
      });

      logger.info({ id }, "Portal deleted with messages cleaned up");

      return HttpService.success(res, { id });
    } catch (error) {
      logger.error({ error }, "Failed to delete portal");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_NOT_FOUND,
              "Failed to delete portal"
            )
      );
    }
  }
);

// ── POST /api/portals/:id/messages ───────────────────────────────────────

portalRouter.post(
  "/:id/messages",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;

      const parsed = SendMessageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.PORTAL_INVALID_PAYLOAD,
            "Invalid message payload",
            parsed.error
          )
        );
      }

      // #685: posting a turn writes to the portal (per-user), else 404/403.
      const { portal, set } = await PortalAccessService.load(
        req.application!.metadata,
        id,
        "write"
      );

      // #699: a turn runs against the portal's station (its context,
      // attachments and tool packs), so the sender must still read it. A
      // revoked share or a deleted station reads as absent, before anything
      // is written or counted against the turn ceiling.
      const station = await DbService.repository.stations.findById(
        portal.stationId
      );
      if (
        !ObjectAccessService.readableInOrg(
          set,
          organizationId,
          "station",
          station
        )
      ) {
        return next(
          new ApiError(404, ApiCode.STATION_NOT_FOUND, "Station not found")
        );
      }

      // #1139: one turn at a time. A send while the newest turn is still
      // generating (another tab, or the dashboard's start box) is refused
      // before it's written or counted against the ceiling below.
      // The claim covers the gap before the reply's stream takes the turn
      // lock (#1139 code review): it's atomic, so of two sends in that gap
      // only one passes.
      if (
        (await PortalTurnGuardService.isTurnInProgress(id)) ||
        !(await PortalTurnGuardService.claimSend(id))
      ) {
        return next(
          new ApiError(
            409,
            ApiCode.PORTAL_TURN_IN_PROGRESS,
            "This portal is still answering. Wait for the reply, then send again."
          )
        );
      }
      // From here a refusal or failure writes no message, so it gives the
      // claim back rather than holding the portal for its TTL.
      let written = false;
      try {
        // #498: the un-charged agent-turn ceiling gates HERE — before the
        // user row is written and before any stream/model call exists, so a
        // denial costs nothing and can never land mid-turn. (The SSE route
        // stays ungated on purpose: it auto-reconnects.)
        const admission =
          await AgentTurnCeilingService.checkAdmission(organizationId);
        if (!admission.allowed) {
          res.set("Retry-After", String(admission.retryAfterSeconds));
          return next(
            new ApiError(
              429,
              ApiCode.AGENT_TURN_LIMITED,
              AgentTurnCeilingService.refusalMessage(admission)
            )
          );
        }

        await PortalService.addMessage(
          id,
          {
            role: "user",
            content: parsed.data.message,
            timeZone: parsed.data.timeZone,
          },
          req.application!.metadata.userId
        );
        written = true;
      } finally {
        if (!written) await PortalTurnGuardService.releaseSendClaim(id);
      }

      logger.info({ portalId: id }, "User message added");

      return HttpService.success(res, { portalId: id, status: "streaming" });
    } catch (error) {
      logger.error({ error }, "Failed to add portal message");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(500, ApiCode.PORTAL_NOT_FOUND, "Failed to add message")
      );
    }
  }
);

// ── GET /api/portals/:id/running-jobs ────────────────────────────────────
//
// Returns non-terminal jobs whose metadata declares this portal id.
// Used by the chat-input lock (#85 Phase 2 slice 5) — when this array
// is non-empty, the chat input is disabled at the UI layer.

/**
 * @openapi
 * /api/portals/{id}/running-jobs:
 *   get:
 *     tags:
 *       - Portals
 *     summary: List non-terminal jobs bound to this portal
 *     description: >
 *       Returns the running-job summaries whose metadata.portalId matches
 *       the requested portal. The frontend chat-input lock derives from
 *       this list — non-empty means a bulk operation is in flight and the
 *       chat input is disabled (#85 Phase 2 slice 3).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *     responses:
 *       200:
 *         description: Running-job summaries
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/PortalRunningJobsResponse'
 *       404:
 *         description: Portal not found, or not readable by the caller (#685, portals are per-user)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalRouter.get(
  "/:id/running-jobs",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { organizationId } = req.application!.metadata;

      // #685: readable by the caller (per-user), else 404.
      await PortalAccessService.load(req.application!.metadata, id);

      const rows = await DbService.repository.jobs.findRunningByPortalId(
        id,
        organizationId
      );

      return HttpService.success(res, {
        jobs: rows.map((j) => ({
          id: j.id,
          type: j.type,
          status: j.status,
          startedAt: j.startedAt,
          created: j.created,
        })),
      });
    } catch (error) {
      return next(error);
    }
  }
);
