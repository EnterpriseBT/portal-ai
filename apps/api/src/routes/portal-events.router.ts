import { Router, Response, NextFunction } from "express";
import { createLogger } from "../utils/logger.util.js";
import { AiCallError } from "../services/ai.service.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "../services/db.service.js";
import {
  PortalService,
  buildStationContext,
} from "../services/portal.service.js";
import {
  PortalTurnGuardService,
  TURN_CANCEL_CHANNEL_PREFIX,
  TURN_LOCK_HEARTBEAT_MS,
  TURN_MAX_DURATION_MS,
  TURN_SUPERSEDED_REASON,
} from "../services/portal-turn-guard.service.js";
import { getRedisClient } from "../utils/redis.util.js";
import { withRedisTimeout } from "../utils/redis-timeout.util.js";
import { SseUtil } from "../utils/sse.util.js";
import { sseAuth } from "../middleware/sse-auth.middleware.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { PortalAccessService } from "../services/portal-access.service.js";
import {
  PermissionService,
  type PermissionContext,
} from "../services/permission.service.js";
import { ObjectAccessService } from "../services/object-access.service.js";
import type { OrgRole } from "@portalai/core/models";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "portal-events" });

/** #1244: a running turn's stop signal, and what feeds it. */
interface TurnControls {
  signal: AbortSignal;
  /** Who cancelled, once a cancel for this turn arrived. */
  cancelledBy: () => string | undefined;
  /** Clear the timers and drop the subscription. Never throws. */
  stop: () => Promise<void>;
}

/**
 * #1244: wire the turn answering `pendingUserMessageId` to its stop sources:
 * a cancel published on the portal's channel by whichever instance took the
 * request, the turn's time limit, and the lock's heartbeat. The client
 * disconnecting is deliberately not one: a closed tab doesn't cancel.
 * A subscription that fails is logged and skipped; the turn still checks
 * the cancel flag before each step. Every subscriber command is bounded
 * (`withRedisTimeout`): the client queues commands while Redis is down, so
 * an unbounded subscribe never returned and the turn never started.
 */
async function startTurnControls({
  portalId,
  pendingUserMessageId,
  lockKey,
  lockToken,
}: {
  portalId: string;
  pendingUserMessageId: string;
  lockKey: string;
  lockToken: string;
}): Promise<TurnControls> {
  const turn = new AbortController();
  let cancelledBy: string | undefined;

  const limit = setTimeout(() => {
    turn.abort(
      new DOMException("The turn ran past its time limit.", "TimeoutError")
    );
  }, TURN_MAX_DURATION_MS);
  const heartbeat = setInterval(() => {
    void PortalTurnGuardService.renewTurnLock(lockKey, lockToken).then(
      (renewal) => {
        // Another connection holds the lock and answers the turn: stop
        // this one rather than run (and save) it twice.
        if (renewal === "lost" && !turn.signal.aborted) {
          logger.warn(
            { portalId, pendingUserMessageId },
            "Turn lock taken by another connection; stopping this turn"
          );
          turn.abort(TURN_SUPERSEDED_REASON);
        }
      }
    );
  }, TURN_LOCK_HEARTBEAT_MS);

  const channel = `${TURN_CANCEL_CHANNEL_PREFIX}${portalId}`;
  const subscriber = getRedisClient().duplicate();
  // #391: an unhandled ioredis `error` event crashes the process.
  subscriber.on("error", (err: unknown) => {
    logger.warn({ err, portalId }, "Turn cancel subscriber error");
  });
  subscriber.on("message", (_chan: string, message: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    const { messageId, cancelledBy: by } = (parsed ?? {}) as Record<
      string,
      unknown
    >;
    if (messageId !== pendingUserMessageId || turn.signal.aborted) return;
    cancelledBy = typeof by === "string" ? by : undefined;
    turn.abort("cancelled");
  });
  try {
    await withRedisTimeout(
      subscriber.subscribe(channel),
      "SUBSCRIBE portal-turn-cancel"
    );
  } catch (err) {
    logger.warn(
      { err, portalId },
      "Turn cancel subscription failed; the turn checks the flag instead"
    );
  }

  return {
    signal: turn.signal,
    cancelledBy: () => cancelledBy,
    stop: async () => {
      clearTimeout(limit);
      clearInterval(heartbeat);
      try {
        await withRedisTimeout(
          subscriber.unsubscribe(channel),
          "UNSUBSCRIBE portal-turn-cancel"
        );
        await withRedisTimeout(subscriber.quit(), "QUIT portal-turn-cancel");
      } catch {
        subscriber.disconnect?.();
      }
    },
  };
}

/**
 * SSE router for portal streaming — uses query-param auth instead of the
 * Authorization header. Mounted outside the protectedRouter alongside
 * the existing jobEventsRouter.
 */
export const portalEventsRouter = Router();

/**
 * @openapi
 * /api/sse/portals/{portalId}/stream:
 *   get:
 *     tags:
 *       - Portal Events
 *     summary: Stream portal AI response
 *     description: >
 *       Opens a Server-Sent Events (SSE) stream that drives the AI response for the most
 *       recent user message. Authenticates via a `token` query parameter instead of the
 *       Authorization header.
 *       Events, in the order a tool-calling turn produces them:
 *       `delta` (text chunk),
 *       `tool_call` (a tool started — carries `toolCallId` + `toolName` so the client can
 *       show which phase the turn is in),
 *       `tool_call_end` (that tool finished — emitted for every tool, including those whose
 *       result has no display shape),
 *       `tool_result` (a renderable block — emitted only when the result has a display
 *       shape, so a scalar-result tool produces none),
 *       `done` (stream complete),
 *       `stream_error` (the turn failed; the stream ends).
 *     parameters:
 *       - in: path
 *         name: portalId
 *         required: true
 *         schema:
 *           type: string
 *         description: Portal ID
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *         description: Auth0 JWT access token (query-param auth for SSE)
 *     responses:
 *       200:
 *         description: SSE stream opened successfully
 *         content:
 *           text/event-stream:
 *             schema:
 *               $ref: '#/components/schemas/PortalStreamEvent'
 *       403:
 *         description: The caller can read the portal but not run a turn on it (#685)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Portal or station not found, or the portal isn't readable by the caller (#685)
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
portalEventsRouter.get(
  "/:portalId/stream",
  sseAuth,
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    let sse: SseUtil | null = null;

    try {
      const { portalId } = req.params;
      // #685: the caller must be able to read the portal (unreadable or
      // another org's == absent, 404), and the turn runs as the caller.
      const caller = req.application!.metadata;
      const { set: callerSet, portal: accessible } =
        await PortalAccessService.load(caller, portalId);

      // Load portal + message history in one pass. The newest row tells us the
      // turn's state (#504): an `assistant` row means the turn is already
      // answered; a `user` row means a turn is pending.
      const { portal, messages, coreMessages, settledMessageCount } =
        await PortalService.getPortal(portalId);
      const last = messages[messages.length - 1];

      // #504: already answered. This GET is an EventSource reconnect that
      // landed after the original (orphaned) stream persisted its reply.
      // Replay the stored assistant message — never call the model again.
      if (last?.role === "assistant") {
        sse = new SseUtil(res);
        PortalService.replayTurn(sse, last, portalId);
        sse.end();
        return;
      }

      // #1244: nothing to answer (the conversation was cleared after the
      // message was posted). Running a turn on no messages only fails at the
      // model; end the stream instead.
      if (!last) {
        sse = new SseUtil(res);
        sse.sendError(
          "There's no message to answer. Send your question again."
        );
        return;
      }

      // Pending user turn. Claim it so a concurrent reconnect can't fire a
      // second Anthropic call for the same turn (cross-instance via Redis).
      // #1127: only a caller who may write the portal claims it. One with
      // read-only access to someone else's portal (an explicit grant) must
      // not take the lock, even briefly, or the author's own stream could
      // find it held and give up waiting; a reader waits and replays instead.
      const canRunTurn = callerSet.can(
        "resource.write",
        PortalAccessService.object(accessible)
      );
      const pendingUserMessageId = last.id;
      const lockKey = PortalTurnGuardService.turnLockKey(
        portalId,
        pendingUserMessageId
      );
      // #1244: the owner token; only it may renew or release the lock.
      const lockToken = canRunTurn
        ? await PortalTurnGuardService.acquireTurnLock(lockKey)
        : null;
      const acquired = lockToken !== null;
      // #1139: the turn lock now covers the portal, so the claim its message
      // was posted under (POST /:id/messages) is handed over.
      if (acquired) await PortalTurnGuardService.releaseSendClaim(portalId);

      // #504: another connection is already generating this turn (or, #1127,
      // this caller only reads it). Wait, bounded, for its persisted answer
      // and replay it — don't re-generate.
      if (!acquired) {
        sse = new SseUtil(res);
        const answer = await PortalTurnGuardService.waitForAnswer(portalId);
        if (answer) {
          PortalService.replayTurn(sse, answer, portalId);
          sse.end();
        } else {
          sse.sendError(
            "This message is still being answered — reopen the portal to see the reply."
          );
        }
        return;
      }

      let controls: TurnControls | undefined;
      try {
        // Fresh turn — this connection owns it. Running a turn writes to
        // the portal, so it needs write as well as read (403 otherwise).
        callerSet.check(
          "resource.write",
          PortalAccessService.object(accessible)
        );
        // #685: the turn answers the pending message, so it runs with its
        // author's data access (who posted it via POST /messages). The
        // stream caller only claims the turn. A caller granted access to
        // others' portals (#1127: an explicit grant; owners/admins no longer
        // reach them by default) must not answer a member's question with rows
        // the member can't see, saved into the member's portal.
        const turnUserId = last.createdBy ?? caller.userId;

        // Load station data (re-populates in-memory AlaSQL tables)
        const station = await DbService.repository.stations.findById(
          portal.stationId
        );
        // #699: the turn runs against the station as its author, so the
        // author must still read it, as POST /messages requires. Without this
        // a turn posted before a revoke re-ran on every stream GET until one
        // attempt succeeded. Unreadable reads as absent.
        const authorSet =
          turnUserId === caller.userId
            ? callerSet
            : await PermissionService.loadSet({
                userId: turnUserId,
                organizationId: portal.organizationId,
                roles:
                  (await DbService.repository.userRole.findEffectiveRoleNames(
                    turnUserId,
                    portal.organizationId
                  )) as OrgRole[],
              });
        if (
          !ObjectAccessService.readableInOrg(
            authorSet,
            portal.organizationId,
            "station",
            station
          )
        ) {
          return next(
            new ApiError(404, ApiCode.STATION_NOT_FOUND, "Station not found")
          );
        }

        // Rebuild context per message so newly-attached connectors,
        // updated entity capabilities, and freshly-synced entities show
        // up in this turn's system prompt (#95). The station's packs are read
        // from `station_toolpacks` inside (#307).
        const stationContext = await buildStationContext({
          station: { id: station.id, name: station.name },
          organizationId: portal.organizationId,
          // #599 / #685: scope the roster to the identity the session runs
          // as: the pending message's author, never the portal's creator.
          userId: turnUserId,
          // #1407: the zone the pending message was sent from.
          viewerTimeZone: last.timeZone ?? undefined,
        });

        sse = new SseUtil(res);

        // #1244: a cancel, wherever it was sent, stops this turn.
        controls = await startTurnControls({
          portalId,
          pendingUserMessageId,
          lockKey,
          lockToken: lockToken!,
        });

        await PortalService.streamResponse({
          portalId,
          messages: coreMessages,
          stationContext,
          organizationId: portal.organizationId,
          userId: turnUserId,
          settledMessageCount,
          sse,
          // #1244: the turn checks this row's cancel flag before each step.
          pendingUserMessageId,
          abortSignal: controls.signal,
          cancelledBy: controls.cancelledBy,
        });

        // Close the SSE connection after the stream completes so the
        // browser's EventSource does not auto-reconnect and trigger
        // duplicate Anthropic API calls.
        sse.end();
      } finally {
        await controls?.stop();
        // Release the turn the moment it ends (success or error); the TTL is
        // only a backstop for a holder that dies mid-turn.
        await PortalTurnGuardService.releaseTurnLock(lockKey, lockToken!);
        // #1244: a cancel of this turn is spent once it ends. Left behind,
        // it cancelled the next run of an unanswered row on sight. Cleared
        // after the release: until then a cancel is still accepted (the
        // lock reads as held), and one landing in between would outlive it.
        await PortalTurnGuardService.clearCancel(
          portalId,
          pendingUserMessageId
        );
      }
    } catch (error) {
      // #687: a 500's message is the caught error's text (possibly SQL), so
      // it stays in the log, like on a JSON response; other ApiErrors carry
      // copy written for the user.
      // An AiCallError's message is fixed copy too: e.g. an agent set to the
      // org's own provider account that can't be used (#1181).
      const message =
        (error instanceof ApiError && (error.status ?? 500) !== 500) ||
        error instanceof AiCallError
          ? error.message
          : "Failed to stream portal response";

      logger.error({ error }, "Failed to stream portal response");

      // If SSE headers have already been sent, propagate the error over the
      // event stream so the client can display it. Otherwise fall through to
      // the Express error handler.
      if (sse) {
        sse.sendError(message);
        return;
      }

      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PORTAL_STREAM_FAILED,
              "Failed to stream portal response"
            )
      );
    }
  }
);

/**
 * The portal-events stream's heartbeat, and how many beats pass between
 * re-authorizations (#845): every 4th beat, about every 100s, since each
 * check is a full permission load on the shared pool (code review). A
 * mutable object so integration tests can shorten both.
 */
export const PORTAL_EVENTS_TIMING = {
  heartbeatMs: 25_000,
  reauthEveryBeats: 4,
};

/**
 * #845: can the caller still read the portal? Roles are resolved afresh,
 * since the request's were fixed when it arrived. A 403/404 means no; any
 * other failure is infra, logged, and answered "unknown" so the stream stays
 * (availability only: REST requests check access on their own).
 */
async function stillReadable(
  caller: PermissionContext,
  portalId: string
): Promise<"yes" | "no" | "unknown"> {
  try {
    const roles = (await DbService.repository.userRole.findEffectiveRoleNames(
      caller.userId,
      caller.organizationId
    )) as OrgRole[];
    await PortalAccessService.load({ ...caller, roles }, portalId);
    return "yes";
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return "no";
    }
    logger.warn(
      { err, portalId },
      "Portal-events re-authorization failed; keeping the stream"
    );
    return "unknown";
  }
}

// ── GET /api/sse/portals/:portalId/events ────────────────────────────────
//
// Portal-level Pub/Sub channel for events that aren't bound to a single
// job (#85 Phase 2 slice 3). Today: `bulk_job_terminal` lands here when
// a bulk_transform job tied to this portal reaches terminal. The
// frontend hook (slice 5) subscribes to this channel to release the
// chat-input lock as soon as the worker fires its terminal hook.

/**
 * @openapi
 * /api/sse/portals/{portalId}/events:
 *   get:
 *     tags:
 *       - Portal Events
 *     summary: Portal-level event stream
 *     description: >
 *       SSE channel for events bound to a portal (rather than a single job).
 *       Today emits `bulk_job_terminal` when a bulk_transform job tied to
 *       this portal reaches terminal status (#85 Phase 2). Heartbeats every
 *       25s, and about every 100s it re-checks that the caller can still read
 *       the portal (#845): once they can't, the stream sends
 *       `event: access-revoked` with `data: {}` and ends, and the client
 *       should not reconnect. Query-param auth via the `token` parameter.
 *     parameters:
 *       - in: path
 *         name: portalId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: SSE stream of portal events
 *         content:
 *           text/event-stream:
 *             schema:
 *               $ref: '#/components/schemas/BulkJobTerminalEvent'
 *       404:
 *         description: Portal not found, or not readable by the caller (#685)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
portalEventsRouter.get(
  "/:portalId/events",
  sseAuth,
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    // Registered before the first await, so a client that leaves during
    // setup is never missed (code review): everything below checks `closed`
    // after each await and releases what it made.
    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let release: () => Promise<void> = async () => {};
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      await release();
    };
    req.on("close", () => {
      void cleanup();
    });

    try {
      const { portalId } = req.params;

      // #685: readable by the caller, else 404.
      const caller = req.application!.metadata;
      await PortalAccessService.load(caller, portalId);
      if (closed) return;

      const { PORTAL_EVENTS_CHANNEL_PREFIX } =
        await import("../services/portal.service.js");
      const { getRedisClient } = await import("../utils/redis.util.js");

      const channel = `${PORTAL_EVENTS_CHANNEL_PREFIX}${portalId}`;
      const subscriber = getRedisClient().duplicate();
      // #391: an unhandled ioredis `error` event crashes the process.
      subscriber.on("error", (err) => {
        logger.warn({ err }, "Portal-events SSE subscriber error (staying up)");
      });
      release = async () => {
        try {
          await subscriber.unsubscribe(channel);
          await subscriber.quit();
        } catch {
          // ignore
        }
      };
      if (closed) {
        await release();
        return;
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      await subscriber.subscribe(channel);
      if (closed) {
        await release();
        return;
      }
      subscriber.on("message", (_chan, message) => {
        if (!closed) res.write(`data: ${message}\n\n`);
      });

      // A heartbeat keeps proxies from idling out. Every few beats it also
      // re-authorizes (#845), so a caller who lost read stops receiving
      // events; starting at a random beat spreads the checks across streams
      // instead of every tab loading permissions at once.
      const every = Math.max(1, PORTAL_EVENTS_TIMING.reauthEveryBeats);
      let beat = Math.floor(Math.random() * every);
      let checking = false;
      heartbeat = setInterval(() => {
        // A socket that died without a close event stops here.
        if (res.destroyed || res.writableEnded) {
          void cleanup();
          return;
        }
        res.write(`: heartbeat ${Date.now()}\n\n`);
        beat += 1;
        if (beat % every !== 0 || checking) return;
        checking = true;
        void stillReadable(caller, portalId)
          .then(async (answer) => {
            if (answer !== "no" || closed) return;
            res.write("event: access-revoked\ndata: {}\n\n");
            await cleanup();
            res.end();
          })
          .finally(() => {
            checking = false;
          });
      }, PORTAL_EVENTS_TIMING.heartbeatMs);
    } catch (error) {
      logger.error({ error }, "Failed to subscribe to portal events");
      return next(error);
    }
  }
);
