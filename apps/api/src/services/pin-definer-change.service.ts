/**
 * #1248: choosing whose access a pin runs with, previewing the change, and
 * what sharing the pin exposes.
 *
 * Running a pin as a person or a group needs `publish` on it; running it as
 * each viewer needs only `write`, since every reader then sees only their own
 * access. A group needs three more things of the caller: membership, `read`
 * on the group, and every view the group's session reads also readable by the
 * caller (so publishing never shows readers data the publisher can't see).
 * That last check runs at publish time only, as a share conveys the definer's
 * access (#640).
 *
 * A change to a group target runs under the group's shared principal lock,
 * the lock a group delete takes exclusively, so the two serialize: a pin is
 * never bound to a group whose delete has committed.
 */

import { VizPipelineSchema } from "@portalai/core/contracts";
import type {
  PinDefinerChangeBody,
  PinDefinerPreviewResponsePayload,
  PinDefinerPreviewSide,
  PinExposureResponsePayload,
  PinExposureSource,
} from "@portalai/core/contracts";
import type { PinDefinerPrincipalType } from "@portalai/core/models";

import type { PortalResultSelect } from "../db/schema/zod.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import { AuditService } from "./audit.service.js";
import { DbService } from "./db.service.js";
import { GrantService } from "./grant.service.js";
import { ApiError } from "./http.service.js";
import { ObjectAccessService } from "./object-access.service.js";
import {
  PermissionService,
  type PermissionContext,
} from "./permission.service.js";
import type { PermissionSet } from "./permission-set.js";
import { PinDefinerService, type PinReader } from "./pin-definer.service.js";
import {
  PortalSqlService,
  userPrincipal,
  type SessionOptions,
  type SessionPrincipal,
  stationScope,
} from "./portal-sql.service.js";
import { ViewerSourceService } from "./viewer-source.service.js";
import { validatePortalSql } from "./portal-sql-validation.util.js";

const logger = createLogger({ module: "pin-definer-change" });

/** Rows a preview shows per side. */
export const PIN_DEFINER_PREVIEW_ROWS = 25;

export interface PinAuditContext {
  sourceIp?: string | null;
  userAgent?: string | null;
}

/** A pin's definer as stored. */
interface DefinerRef {
  type: PinDefinerPrincipalType;
  id: string | null;
}

/** A target that passed every check: what to store and how it runs. */
interface AuthorizedTarget {
  to: DefinerRef;
  /** The pin's content with its sources recorded, when a switch to each
   *  viewer had to record them; else unchanged. */
  content: unknown;
  /** How the pin would run for the caller with this definer. */
  executionFor(ctx: PermissionContext): Promise<PinExecutionScope>;
}

/** Whose access a query runs with, and any viewer stand-ins. */
interface PinExecutionScope {
  principal: SessionPrincipal;
  aliases?: SessionOptions["aliases"];
}

const notFound = () =>
  new ApiError(404, ApiCode.PORTAL_RESULT_NOT_FOUND, "Portal result not found");

const groupNotFound = () =>
  new ApiError(404, ApiCode.GROUP_NOT_FOUND, "Group not found");

export class PinDefinerChangeService {
  /** Set whose access the pin runs with. Returns the updated row. */
  static async change(
    ctx: PermissionContext,
    pinId: string,
    body: PinDefinerChangeBody,
    audit: PinAuditContext
  ): Promise<PortalResultSelect> {
    const set = await PermissionService.loadSet(ctx);
    const row = await PinDefinerChangeService.load(ctx, set, pinId, body);
    // A pin with no query to run (a text pin) has no data to run as anyone.
    PinDefinerChangeService.pipelineOf(row);
    const target = await PinDefinerChangeService.authorizeTarget(
      ctx,
      row,
      body
    );
    const from: DefinerRef = {
      type: row.definerPrincipalType,
      id: row.definerPrincipalId,
    };
    // The access it already has: checked like a change, but nothing to write
    // or audit.
    if (from.type === target.to.type && from.id === target.to.id) return row;

    const updated = await DbService.transaction(async (tx) => {
      if (target.to.type === "group") {
        // Shared: concurrent publishes as one group don't wait on each other,
        // only on its delete. Re-read the group under the lock: a delete
        // that committed first leaves it gone.
        await GrantService.lockPrincipal(
          tx,
          ctx.organizationId,
          "group",
          target.to.id!,
          "shared"
        );
        await PinDefinerChangeService.assertGroupLive(
          ctx,
          target.to.id!,
          tx as DbClient
        );
      }
      return DbService.repository.portalResults.update(
        row.id,
        {
          definerPrincipalType: target.to.type,
          definerPrincipalId: target.to.id,
          ...(target.content !== row.content
            ? { content: target.content }
            : {}),
          updated: Date.now(),
          updatedBy: ctx.userId,
        } as never,
        tx as DbClient
      );
    });

    void AuditService.record({
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      action: "pin.definer.change",
      targetType: "pin",
      targetId: row.id,
      sourceIp: audit.sourceIp ?? null,
      userAgent: audit.userAgent ?? null,
      metadata: { from, to: target.to },
    });
    logger.info(
      { pinId: row.id, from: from.type, to: target.to.type },
      "Pin definer changed"
    );
    return updated as PortalResultSelect;
  }

  /**
   * The pin's data as it shows now and as it would with `body`, a sample of
   * each. Same checks as {@link change}; nothing is written.
   */
  static async preview(
    ctx: PermissionContext,
    pinId: string,
    body: PinDefinerChangeBody
  ): Promise<PinDefinerPreviewResponsePayload> {
    const set = await PermissionService.loadSet(ctx);
    const row = await PinDefinerChangeService.load(ctx, set, pinId, body);
    const target = await PinDefinerChangeService.authorizeTarget(
      ctx,
      row,
      body
    );
    const object = ObjectAccessService.object("pin", row);
    const reader: PinReader = {
      canWrite: set.can("resource.write", object),
      canPublish: set.can("resource.publish", object),
      isDefiner:
        row.definerPrincipalType === "user" &&
        row.definerPrincipalId === ctx.userId,
      mode: row.definerPrincipalType,
    };
    const sample = PinDefinerChangeService.sampler(ctx, row);
    const [before, after] = await Promise.all([
      PinDefinerChangeService.side(reader, async () =>
        sample(await PinDefinerService.resolveExecution(row, ctx))
      ),
      PinDefinerChangeService.side(
        { ...reader, mode: target.to.type },
        async () => sample(await target.executionFor(ctx))
      ),
    ]);
    return { before, after };
  }

  /**
   * What sharing the pin shows: per view its query reads with its access,
   * the label, the column count and a row count (null when counting ran out
   * of time). A pin that runs as each viewer lists nothing; each reader sees
   * their own.
   *
   * Only the views the pin's SQL names are listed, and only those the
   * caller can read themselves: a sharer with less access than the pin's
   * definer never learns another view's name or size from it. The counts
   * run one at a time, so one dialog holds at most one pool connection.
   */
  static async exposure(
    ctx: PermissionContext,
    pinId: string
  ): Promise<PinExposureResponsePayload> {
    const set = await PermissionService.loadSet(ctx);
    const row = ObjectAccessService.loadForVerb(
      set,
      ctx.organizationId,
      "pin",
      await DbService.repository.portalResults.findById(pinId),
      "share",
      notFound
    );
    const mode = row.definerPrincipalType;
    if (mode === "viewer") return { mode, sources: [] };
    const stationId = PinDefinerChangeService.pipelineOf(row).stationId;
    const object = ObjectAccessService.object("pin", row);
    let principal: SessionPrincipal;
    try {
      ({ principal } = await PinDefinerService.resolveExecution(row, ctx));
    } catch (err) {
      if (!PinDefinerService.isUnavailable(err)) throw err;
      throw PinDefinerService.unavailableError(
        {
          canWrite: set.can("resource.write", object),
          canPublish: set.can("resource.publish", object),
          isDefiner: mode === "user" && row.definerPrincipalId === ctx.userId,
          mode,
        },
        err
      );
    }
    let relations: ReadonlySet<string>;
    try {
      relations = validatePortalSql(
        PinDefinerChangeService.pipelineOf(row).sql
      ).relations;
    } catch {
      return { mode, sources: [] };
    }
    const { views } = await PortalSqlService.resolveGrantedViewColumns(
      stationScope(stationId),
      row.organizationId,
      principal
    );
    const sources: PinExposureSource[] = [];
    for (const { view, columns } of views) {
      if (!relations.has(view.key)) continue;
      if (
        !set.can("resource.read", {
          type: "curated_view",
          id: view.id,
          createdBy: view.createdBy,
        })
      ) {
        continue;
      }
      sources.push({
        key: view.key,
        label: view.label,
        columnCount: columns.length,
        rowCount: await PinDefinerChangeService.countRows(
          ctx,
          row,
          stationId,
          view.key,
          principal
        ),
      });
    }
    sources.sort((a, b) => a.label.localeCompare(b.label));
    return { mode, sources };
  }

  // ── checks ────────────────────────────────────────────────────────────

  /** The pin, org-scoped and readable (else 404), with the verb its change
   *  needs: `publish` for a person or group, `write` for each viewer. */
  private static async load(
    ctx: PermissionContext,
    set: PermissionSet,
    pinId: string,
    body: PinDefinerChangeBody
  ): Promise<PortalResultSelect> {
    return ObjectAccessService.loadForVerb(
      set,
      ctx.organizationId,
      "pin",
      await DbService.repository.portalResults.findById(pinId),
      body.type === "viewer" ? "write" : "publish",
      notFound
    );
  }

  private static async authorizeTarget(
    ctx: PermissionContext,
    row: PortalResultSelect,
    body: PinDefinerChangeBody
  ): Promise<AuthorizedTarget> {
    if (body.type === "user") {
      return {
        to: { type: "user", id: ctx.userId },
        content: row.content,
        executionFor: async () => ({ principal: userPrincipal(ctx.userId) }),
      };
    }
    if (body.type === "viewer") {
      const content = await PinDefinerChangeService.withSources(ctx, row);
      const asViewer = {
        ...row,
        definerPrincipalType: "viewer" as const,
        definerPrincipalId: null,
        content,
      };
      return {
        to: { type: "viewer", id: null },
        content,
        executionFor: (caller) =>
          PinDefinerService.resolveExecution(asViewer, caller),
      };
    }
    const groupId = body.groupId;
    // Readable first, so an unreadable group reads as absent and its
    // membership is never revealed.
    const set = await PermissionService.loadSet(ctx);
    const group = await DbService.repository.groups.findById(groupId);
    if (
      !group ||
      group.organizationId !== ctx.organizationId ||
      !set.can("resource.read", {
        type: "group",
        id: group.id,
        createdBy: group.createdBy,
      })
    ) {
      throw groupNotFound();
    }
    const memberOf = await DbService.repository.userGroups.findGroupIdsByUser(
      ctx.userId,
      ctx.organizationId
    );
    if (!memberOf.includes(groupId)) {
      throw new ApiError(
        403,
        ApiCode.PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER,
        `You aren't a member of ${group.name}, so this pin can't run with its access.`
      );
    }
    const principal: SessionPrincipal = { type: "group", groupId };
    await PinDefinerChangeService.assertWithinCaller(
      ctx,
      row,
      principal,
      group.name
    );
    return {
      to: { type: "group", id: groupId },
      content: row.content,
      executionFor: async () => ({ principal }),
    };
  }

  /**
   * The pin's content with its sources recorded, from its current access:
   * the views its SQL names as its definer or group reads them. A pin that
   * already has them keeps them. Refused when they can't be recorded (that
   * access no longer reaches a view the SQL names).
   */
  private static async withSources(
    ctx: PermissionContext,
    row: PortalResultSelect
  ): Promise<unknown> {
    if (ViewerSourceService.sourcesOf(row)) return row.content;
    const pipeline = PinDefinerChangeService.pipelineOf(row);
    const unresolved = () =>
      new ApiError(
        422,
        ApiCode.PORTAL_RESULT_SOURCES_UNRESOLVED,
        "This pin's views can't be read with its current access, so it can't switch to each viewer."
      );
    let principal: SessionPrincipal;
    try {
      ({ principal } = await PinDefinerService.resolveExecution(row, ctx));
    } catch (err) {
      if (PinDefinerService.isUnavailable(err)) throw unresolved();
      throw err;
    }
    const sources = await ViewerSourceService.recordSources(
      pipeline,
      row.organizationId,
      principal
    );
    if (!sources) throw unresolved();
    const content = (row.content ?? {}) as Record<string, unknown>;
    return {
      ...content,
      pipeline: { ...(content.pipeline as object), sources },
    };
  }

  /** Every view the group's session reads must be one the caller reads. */
  private static async assertWithinCaller(
    ctx: PermissionContext,
    row: PortalResultSelect,
    principal: SessionPrincipal,
    groupName: string
  ): Promise<void> {
    const stationId = PinDefinerChangeService.pipelineOf(row).stationId;
    const [asGroup, asCaller] = await Promise.all([
      PortalSqlService.resolveGrantedViewColumns(
        stationScope(stationId),
        row.organizationId,
        principal
      ),
      PortalSqlService.resolveGrantedViewColumns(
        stationScope(stationId),
        row.organizationId,
        userPrincipal(ctx.userId)
      ),
    ]);
    const callerKeys = new Set(asCaller.views.map(({ view }) => view.key));
    const beyond = asGroup.views
      .filter(({ view }) => !callerKeys.has(view.key))
      .map(({ view }) => view.label)
      .sort((a, b) => a.localeCompare(b));
    if (beyond.length > 0) {
      throw new ApiError(
        403,
        ApiCode.PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER,
        `${groupName} can read ${beyond.length === 1 ? "a view" : "views"} you can't: ${beyond.join(", ")}.`,
        { views: beyond }
      );
    }
  }

  private static async assertGroupLive(
    ctx: PermissionContext,
    groupId: string,
    client: DbClient
  ): Promise<void> {
    const group = await DbService.repository.groups.findById(groupId, client);
    if (!group || group.organizationId !== ctx.organizationId) {
      throw groupNotFound();
    }
  }

  // ── running ───────────────────────────────────────────────────────────

  private static pipelineOf(row: PortalResultSelect) {
    const parsed = VizPipelineSchema.safeParse(
      (row.content as { pipeline?: unknown } | null)?.pipeline
    );
    // A transform pipeline can't run for a pin (#1038), so it can't preview.
    if (!parsed.success || parsed.data.transform != null) {
      throw new ApiError(
        422,
        ApiCode.PORTAL_RESULT_NOT_REEXECUTABLE,
        "This pin can't refresh — re-pin it from a new result."
      );
    }
    return parsed.data;
  }

  /** Run the pin's query as `principal`: a capped sample of rows, or for a
   *  map only its plan (the tiles draw from the tile endpoint). */
  private static sampler(ctx: PermissionContext, row: PortalResultSelect) {
    const pipeline = PinDefinerChangeService.pipelineOf(row);
    return async ({
      principal,
      aliases,
    }: PinExecutionScope): Promise<PinDefinerPreviewSide> => {
      const scope = {
        sql: pipeline.sql,
        stationId: pipeline.stationId,
        organizationId: row.organizationId,
        userId: ctx.userId,
        principal,
        ...(aliases ? { session: { aliases } } : {}),
      };
      if (row.type === "geo") {
        await PortalSqlService.explainSqlQuery(scope);
        return { kind: "map" };
      }
      const result = await PortalSqlService.runSqlQuery({
        ...scope,
        rowCap: PIN_DEFINER_PREVIEW_ROWS,
      });
      const rows = "rows" in result ? result.rows : result.sample;
      return {
        kind: "rows",
        rows: rows.slice(0, PIN_DEFINER_PREVIEW_ROWS),
        truncated: "truncated" in result && result.truncated === true,
      };
    };
  }

  /** One preview side: an access that can't reach the data is a state of
   *  the preview, not a failed request. */
  private static async side(
    reader: PinReader,
    run: () => Promise<PinDefinerPreviewSide>
  ): Promise<PinDefinerPreviewSide> {
    try {
      return await run();
    } catch (err) {
      if (!PinDefinerService.isUnavailable(err)) throw err;
      return {
        kind: "unavailable",
        code: PinDefinerService.unavailableError(reader, err).code,
      };
    }
  }

  /** `COUNT(*)` over one session view as `principal`, under the query's
   *  statement timeout; null when it runs out of time. */
  private static async countRows(
    ctx: PermissionContext,
    row: PortalResultSelect,
    stationId: string,
    key: string,
    principal: SessionPrincipal
  ): Promise<number | null> {
    try {
      const result = await PortalSqlService.runSqlQuery({
        sql: `SELECT count(*) AS n FROM "${key.replace(/"/g, '""')}"`,
        stationId,
        organizationId: row.organizationId,
        userId: ctx.userId,
        principal,
      });
      const rows = "rows" in result ? result.rows : result.sample;
      const n = Number(rows[0]?.n);
      return Number.isFinite(n) ? n : null;
    } catch (err) {
      if (err instanceof ApiError && err.code === ApiCode.PORTAL_SQL_TIMEOUT) {
        return null;
      }
      throw err;
    }
  }
}
