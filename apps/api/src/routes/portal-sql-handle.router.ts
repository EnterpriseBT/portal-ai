import type { Request } from "../types/request.js";
/**
 * HTTP surface for the reads-track query handle (#85 Phase 3 slice 1).
 *
 * Two routes, each with its own auth model:
 *
 *   - `GET /api/portal-sql/handle/:handleId` — JSON snapshot, paged.
 *     Uses standard `jwtCheck` (Authorization header).
 *
 *   - `GET /api/sse/portal-sql/handle/:handleId/stream` — SSE stream
 *     of `data` + `complete` events as the producer broadcasts on
 *     `portal-sql:stream:<handleId>`. Uses query-param auth so an
 *     EventSource client can connect without setting headers.
 */

import { Router, Response, NextFunction } from "express";

import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { HttpService } from "../services/http.service.js";
import { PortalSqlHandleService } from "../services/portal-sql-handle.service.js";
import { viewFromQuery } from "../services/portal-sql-view.util.js";
import { PinDefinerService } from "../services/pin-definer.service.js";
import {
  sessionExecutionKey,
  userPrincipal,
} from "../services/portal-sql.service.js";
import { PortalVizRefreshService } from "../services/portal-viz-refresh.service.js";
import { incrementRateWindow } from "../utils/rate-limit.util.js";
import { authenticatedRateLimit } from "../middleware/authenticated-rate-limit.middleware.js";
import { environment } from "../environment.js";
import { setDbCancelPolicy } from "../utils/request-context.util.js";
import { VIZ_REFRESH_RATE_PER_MIN } from "@portalai/core/constants";
import {
  QueryHandleSnapshotQuerySchema,
  WidgetRefreshRequestSchema,
} from "@portalai/core/contracts";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { createLogger } from "../utils/logger.util.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PortalAccessService } from "../services/portal-access.service.js";
import { DbService } from "../services/db.service.js";
import { HANDLE_EXPIRED_MESSAGE } from "../constants/query-handle.constants.js";

const logger = createLogger({ module: "portal-sql-handle-router" });

/** #1267: pages past a result's saved rows re-run its query. */
const handlePageRateLimit = authenticatedRateLimit({
  bucket: "handle-pages",
  limitPerMinute: environment.AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN,
});

// ── Snapshot endpoint (lives under /api/portal-sql/) ─────────────────

export const portalSqlHandleRouter = Router();

/**
 * @openapi
 * /api/portal-sql/handle/{handleId}:
 *   get:
 *     tags:
 *       - Portal SQL
 *     summary: One page of a query handle's rows
 *     description: >
 *       Returns a page of rows the producer staged in Redis (#85 Phase 3),
 *       addressed by `offset`. A result cut at its saved rows (`truncated`)
 *       that was staged in a total order (`continuable`) pages on past them
 *       (#1267): the page that reaches the saved rows' end carries
 *       `nextCursor`, and each `cursor` page re-runs the query as the
 *       handle's user, after the same access check. Those pages count in a
 *       per-user bucket (`AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN`). Surfaces
 *       `READ_HANDLE_EXPIRED` when the cache has aged out (24h TTL).
 *
 *       `search`, `sortBy` and `sortDir` search and sort the whole result
 *       (#1305): the query re-runs wrapped with them, as the handle's user,
 *       and pages then address that searched or sorted result (its cursors
 *       too). Building it counts once in the same bucket. A result with no
 *       query to re-run is searched over its saved rows, and says
 *       `scope: "saved"` when they aren't all of it.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: handleId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, default: 0 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 5000, default: 1000 }
 *       - in: query
 *         name: cursor
 *         description: The `nextCursor` of the previous page, for rows past the saved ones. Not with `offset`.
 *         schema: { type: string, maxLength: 4096 }
 *       - in: query
 *         name: search
 *         description: Text every row must contain in some column, ignoring case; matched literally. Trimmed; empty means none.
 *         schema: { type: string, maxLength: 200 }
 *       - in: query
 *         name: sortBy
 *         description: A column of the result to sort the whole result by, replacing the query's own order.
 *         schema: { type: string, maxLength: 128 }
 *       - in: query
 *         name: sortDir
 *         description: The sort's direction (needs `sortBy`). Nulls sort last ascending, first descending.
 *         schema: { type: string, enum: [asc, desc], default: asc }
 *     responses:
 *       200:
 *         description: Paged window of rows
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/QueryHandleSnapshotResponse'
 *       400:
 *         description: >
 *           `PORTAL_SQL_INVALID_QUERY` — offset with cursor, a limit out of
 *           range, an offset past the saved rows, a search over 200
 *           characters, `sortDir` without `sortBy`, or a `sortBy` that isn't
 *           a column of the result.
 *           `PORTAL_SQL_HANDLE_CURSOR_INVALID` — a malformed cursor, one from
 *           another result, or a result that can't page past its saved rows.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       429:
 *         description: Too many pages past the saved rows, or searches and sorts (`PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED`), with `Retry-After`
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Handle expired or unknown, or belonging to another org or user (#685; the same response, so it reveals nothing), or the caller can no longer read what its query reads, after a view grant is revoked or the view is detached from the station (#1038). A pin's handle (#640) is readable by anyone who can read the pin, while the pin still runs with the access that made it (#1248); a handle from an earlier access, or another reader's, answers this 404.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: A pin's handle whose definer can no longer reach its data (#640) — `PORTAL_RESULT_DEFINER_ACCESS_LOST` for a caller who manages the pin, else `PORTAL_RESULT_DATA_UNAVAILABLE`
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalSqlHandleRouter.get(
  "/handle/:handleId",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { handleId } = req.params;
      const parsed = QueryHandleSnapshotQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.PORTAL_SQL_INVALID_QUERY,
          "Invalid page query",
          parsed.error
        );
      }
      const page = parsed.data;
      // Read-only: a page stopped mid-statement loses nothing (#698).
      setDbCancelPolicy("always");

      // #685: a handle is readable only by its own org, and by its own user
      // when it records one (the agent's query handles do). Anything else is
      // the same 404 as an expired handle, so the check reveals nothing.
      const ctx = req.application!.metadata;
      const { organizationId, userId } = ctx;
      const meta = await PortalSqlHandleService.getMeta(handleId);
      if (meta._organizationId !== organizationId) {
        throw new ApiError(
          404,
          ApiCode.READ_HANDLE_EXPIRED,
          HANDLE_EXPIRED_MESSAGE
        );
      }
      if (meta._portalResultId) {
        // #640: a pin's handle holds the data its execution read; anyone who
        // can read the pin may page it, re-checked on every read, and only
        // while the pin still runs that way (#1248). A handle staged before
        // #1248 carries no key, and ran as its stored user.
        await PinDefinerService.authorizeHandleRead(
          {
            portalResultId: meta._portalResultId,
            executionKey:
              meta._executionKey ??
              (meta._userId
                ? sessionExecutionKey(userPrincipal(meta._userId))
                : undefined),
          },
          ctx
        );
      } else if (meta._userId !== undefined && meta._userId !== userId) {
        throw new ApiError(
          404,
          ApiCode.READ_HANDLE_EXPIRED,
          HANDLE_EXPIRED_MESSAGE
        );
      } else {
        // #1038: and only while they can still read what its query reads.
        await PortalSqlHandleService.authorizeCallerRead(meta, {
          organizationId,
          userId,
        });
      }

      // #1267: work that re-runs the query counts in its own per-user bucket,
      // after the read is authorized.
      const chargePage = () =>
        new Promise<void>((resolve, reject) =>
          handlePageRateLimit(req, res, (err?: unknown) =>
            err ? reject(err) : resolve()
          )
        );

      // #1305: a search or sort reads a derived handle of this one, built on
      // first use (one charge). It was authorized as this handle, above.
      const target = await PortalSqlHandleService.resolveView(
        handleId,
        meta,
        viewFromQuery(page),
        { beforeBuild: chargePage }
      );

      if (PortalSqlHandleService.pageRerunsQuery(target.meta, page)) {
        await chargePage();
      }

      const result = await PortalSqlHandleService.getPage(
        target.handleId,
        target.meta,
        page
      );

      return HttpService.success(res, result);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * @openapi
 * /api/portal-sql/widget-refresh:
 *   post:
 *     tags:
 *       - Portal SQL
 *     summary: Re-execute a d3 widget's durable pipeline for fresh data
 *     description: >
 *       Reference-based, org-scoped re-execution of a persisted `d3` widget's
 *       pipeline (#270). The client sends only `{ messageId, blockIndex }`; the
 *       server loads the persisted SQL from the block and re-runs it read-only
 *       under the caller's organization — the client never supplies SQL.
 *       Returns a fresh delivery (inline rows or a new query-handle envelope) by
 *       the same size thresholds as the original mint. Free and unmetered;
 *       guarded by a per-org rate limit.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WidgetRefreshRequest'
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       200:
 *         description: A fresh delivery for the widget
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 payload:
 *                   $ref: '#/components/schemas/WidgetRefreshResponse'
 *       400:
 *         description: "`VIZ_WIDGET_INVALID_PAYLOAD` (#1038): the body isn't exactly `{ messageId, blockIndex }` (an unknown key, a missing field, or a negative or non-integer index)."
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: No refreshable widget for this reference (or cross-org)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: "`VIZ_WIDGET_NOT_REFRESHABLE`: the widget has no durable pipeline (pre-#270, or a result that isn't kept). `VIZ_WIDGET_DATA_UNAVAILABLE` (#1038): its query no longer matches what the caller can read (a view grant revoked, the view detached from the station, or a column dropped); the widget shows no data, stored or live."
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
portalSqlHandleRouter.post(
  "/widget-refresh",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const organizationId = req.application!.metadata.organizationId;

      const parsed = WidgetRefreshRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw invalidPayload(
          ApiCode.VIZ_WIDGET_INVALID_PAYLOAD,
          "widget-refresh",
          parsed.error
        );
      }
      const { messageId, blockIndex } = parsed.data;

      // Per-org rate limit (abuse backstop). Fail-open on a Redis blip — the
      // re-execution is already bounded (read-only + statement_timeout + LIMIT).
      try {
        const count = await incrementRateWindow(
          `viz-refresh:${organizationId}`
        );
        if (count > VIZ_REFRESH_RATE_PER_MIN) {
          throw new ApiError(
            429,
            ApiCode.VIZ_REFRESH_RATE_LIMITED,
            "Too many widget refreshes this minute."
          );
        }
      } catch (err) {
        if (err instanceof ApiError) throw err; // the 429 propagates
        logger.warn(
          { err },
          "viz-refresh rate limiter unavailable; failing open"
        );
      }

      // #685: the widget's portal must be the caller's (portals are
      // per-user). Anything else is the same 404 as a missing widget.
      const message =
        await DbService.repository.portalMessages.findById(messageId);
      if (message) {
        try {
          await PortalAccessService.load(
            req.application!.metadata,
            message.portalId
          );
        } catch {
          throw new ApiError(
            404,
            ApiCode.VIZ_WIDGET_NOT_FOUND,
            "No refreshable visualization widget for this reference."
          );
        }
      }

      const payload = await PortalVizRefreshService.refresh({
        messageId,
        blockIndex,
        organizationId,
        userId: req.application!.metadata.userId,
      });
      return HttpService.success(res, payload);
    } catch (err) {
      return next(err);
    }
  }
);
