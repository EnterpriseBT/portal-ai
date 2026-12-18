import { sql } from "drizzle-orm";

import type { DissolvePrecomputeMetadata } from "@portalai/core/models";

import { JobsService } from "./jobs.service.js";
import { DbService } from "./db.service.js";
import {
  layerCountFromContent,
  MAP_TILE_FEATURE_CAP,
} from "./portal-map-tile.service.js";
import { db } from "../db/client.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "dissolve-precompute-enqueue" });

/**
 * Enqueues the off-request `dissolve_precompute` job for a pinned polygon layer
 * (#472, extended #532). Any geo pin with a polygon layer gets its low-zoom
 * dissolve precomputed at pin create and on every refresh — a colorBy layer to a
 * per-value choropleth, a plain polygon layer to a single merged "dissolve-all"
 * coverage; everything else is a no-op. Keyed by `portalResultId` — the dissolve
 * is derived from the pin's durable pipeline, so it serves joined/aggregated
 * multi-source layers.
 */
export class DissolvePrecomputeService {
  /**
   * True when `content` is a geo block whose spec has **any polygon layer**
   * (#532). Every polygon layer dissolves — a colorBy one to a per-value
   * choropleth, a no-colorBy one to a single merged "dissolve-all" coverage.
   * Tolerant of an unvalidated content object (it reads a persisted block).
   */
  static isDissolvable(type: string, content: unknown): boolean {
    if (type !== "geo") return false;
    const layers = (
      content as
        | { spec?: { layers?: Array<Record<string, unknown>> } }
        | undefined
    )?.spec?.layers;
    if (!Array.isArray(layers)) return false;
    return layers.some((l) => l?.kind === "polygons");
  }

  /**
   * Enqueue a dissolve for a pin if it qualifies. **Best-effort**: a failed
   * enqueue is logged and swallowed — it must never fail the pin/refresh that
   * triggered it (the tile serve path falls back to raw-simplify without a
   * precompute).
   */
  static async enqueueForPin(params: {
    portalResultId: string;
    organizationId: string;
    userId: string;
    type: string;
    content: unknown;
  }): Promise<void> {
    if (!DissolvePrecomputeService.isDissolvable(params.type, params.content)) {
      return;
    }
    const metadata: DissolvePrecomputeMetadata = {
      portalResultId: params.portalResultId,
      organizationId: params.organizationId,
      // #643: the eager pass computes the triggering user's (creator's) scope.
      userId: params.userId,
    };
    try {
      const job = await JobsService.create(params.userId, {
        type: "dissolve_precompute",
        organizationId: params.organizationId,
        metadata: metadata as unknown as Record<string, unknown>,
      });
      logger.info(
        { portalResultId: params.portalResultId, jobId: job.id },
        "dissolve_precompute job enqueued"
      );
    } catch (err) {
      logger.warn(
        { portalResultId: params.portalResultId, err },
        "Failed to enqueue dissolve_precompute; pin will fall back to raw-simplify"
      );
    }
  }

  /**
   * Enqueue a dissolve for a **message block** (#542) — the transient-map
   * counterpart to `enqueueForPin`, fired when a `visualize_map` message is
   * persisted. Gated: only a geo polygon block whose layer is **over the tile
   * feature cap** needs a precompute (a small layer serves raw via the fast path,
   * so precomputing it is waste). A layer with no persisted count is treated as
   * possibly-large and precomputed. Best-effort — never fails message creation.
   */
  static async enqueueForMessageBlock(params: {
    messageId: string;
    blockIndex: number;
    organizationId: string;
    userId: string;
    block: { type?: string; content?: unknown } | null | undefined;
  }): Promise<void> {
    const type = params.block?.type;
    const content = params.block?.content;
    if (
      typeof type !== "string" ||
      !DissolvePrecomputeService.isDissolvable(type, content)
    ) {
      return;
    }
    const { layerTotal } = layerCountFromContent(
      (content ?? {}) as Record<string, unknown>
    );
    // Known-small → the raw fast path already never-drops; skip the precompute.
    if (layerTotal != null && layerTotal <= MAP_TILE_FEATURE_CAP) return;

    const metadata: DissolvePrecomputeMetadata = {
      organizationId: params.organizationId,
      messageId: params.messageId,
      blockIndex: params.blockIndex,
      // #643: the eager pass computes the triggering user's (creator's) scope.
      userId: params.userId,
    };
    try {
      const job = await JobsService.create(params.userId, {
        type: "dissolve_precompute",
        organizationId: params.organizationId,
        metadata: metadata as unknown as Record<string, unknown>,
      });
      logger.info(
        {
          messageId: params.messageId,
          blockIndex: params.blockIndex,
          jobId: job.id,
        },
        "dissolve_precompute job enqueued (message block)"
      );
    } catch (err) {
      logger.warn(
        { messageId: params.messageId, blockIndex: params.blockIndex, err },
        "Failed to enqueue message-block dissolve; falls back to raw-simplify"
      );
    }
  }

  /**
   * #643: lazily fill a per-scope dissolve on a tile-serve miss. The tile served
   * the caller's raw/aggregate fallback; this enqueues the background per-scope
   * precompute so repeat views of this scope are dissolved. Best-effort — never
   * throws into the tile path.
   *
   * **Deduped** against a non-terminal `dissolve_precompute` job for the same
   * (owner, user): MapLibre fans out ~10 tiles at once, and a scope whose
   * coverage is genuinely empty for a band never satisfies `hasDissolvePrecompute`,
   * so without this it would re-enqueue on *every* tile request forever. The
   * dedup is keyed by user (not owner alone) because the scope is per-user — a
   * different user's distinct scope must still fill. The check is best-effort and
   * fail-open (a missed dedup only costs an extra advisory-lock-serialised job,
   * never a wrong result); the processor's per-owner advisory lock + idempotent
   * delete-then-insert remains the correctness backstop.
   */
  static async enqueueLazyFill(params: {
    owner:
      | { kind: "pin"; portalResultId: string }
      | { kind: "message"; messageId: string; blockIndex: number };
    organizationId: string;
    userId: string;
  }): Promise<void> {
    const { owner } = params;
    try {
      const running =
        await DbService.repository.jobs.findRunningDissolveForOwner(
          owner,
          params.userId,
          params.organizationId
        );
      if (running.length > 0) return;
    } catch (err) {
      // Fail-open: a dedup-check failure just risks one extra (lock-serialised)
      // job, never a wrong result — never let it block the fill.
      logger.warn(
        { owner, err },
        "Lazy-fill dedup check failed; enqueuing anyway (#643)"
      );
    }
    const metadata: DissolvePrecomputeMetadata = {
      organizationId: params.organizationId,
      userId: params.userId,
      ...(owner.kind === "pin"
        ? { portalResultId: owner.portalResultId }
        : { messageId: owner.messageId, blockIndex: owner.blockIndex }),
    };
    try {
      await JobsService.create(params.userId, {
        type: "dissolve_precompute",
        organizationId: params.organizationId,
        metadata: metadata as unknown as Record<string, unknown>,
      });
    } catch (err) {
      logger.warn(
        { owner, err },
        "Failed to enqueue lazy dissolve fill (#643)"
      );
    }
  }

  /**
   * Re-enqueue a dissolve for **every** dissolvable pin (#541) — operator-
   * triggered so bounded merged coverage replaces stale/degraded rows built by an
   * earlier precompute. Idempotent: each pin's job is advisory-locked, so a pin
   * with an in-flight dissolve just reports `superseded`. Not run on boot (that
   * would re-precompute the whole fleet on every restart). Returns the count
   * enqueued. #640: each pin re-precomputes under the scope its tiles are
   * served from: the processor resolves the pin's execution (#1248: its
   * definer or group). A pin that runs as each viewer has no one scope, so it
   * fills lazily per viewer instead.
   */
  static async reenqueueAllDissolvable(): Promise<{ enqueued: number }> {
    const rows = (await db.execute(
      sql`SELECT id, organization_id AS "organizationId", created_by AS "createdBy", type, content
          FROM portal_results
          WHERE type = 'geo' AND deleted IS NULL
            AND definer_principal_type <> 'viewer'`
    )) as unknown as Array<{
      id: string;
      organizationId: string;
      createdBy: string;
      type: string;
      content: unknown;
    }>;
    let enqueued = 0;
    for (const r of rows) {
      if (!DissolvePrecomputeService.isDissolvable(r.type, r.content)) continue;
      await DissolvePrecomputeService.enqueueForPin({
        portalResultId: r.id,
        organizationId: r.organizationId,
        userId: r.createdBy,
        type: r.type,
        content: r.content,
      });
      enqueued += 1;
    }
    logger.info({ enqueued }, "reenqueued dissolvable pins (#541)");
    return { enqueued };
  }
}
