/**
 * #640: a pin's data executes as its **definer**, not as the org. #1248: the
 * definer is a user (its creator by default), a group (the group's own
 * access, whoever reads it), or `viewer` (each reader's own access, through
 * the views they read in place of the ones the pin's SQL names).
 *
 * Revocation is checked live, never swept: before any execution the definer
 * must still be an active member of the pin's org, or the group must still
 * exist there. Grants and views are then resolved fresh by the session
 * (`resolveViewsForSession`), so a narrowed view or a revoked grant shows on
 * the next render. The scope is always the pin's own `organizationId`.
 */

import { inArray } from "drizzle-orm";

import { VizPipelineSchema } from "@portalai/core/contracts";
import type { PinDefinerPrincipalType } from "@portalai/core/models";

import { users } from "../db/schema/users.table.js";
import { groups } from "../db/schema/groups.table.js";
import type { PortalResultSelect } from "../db/schema/zod.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import {
  GroupNotFoundForPrincipalError,
  PermissionService,
  type PermissionContext,
} from "./permission.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import {
  PortalSqlService,
  sessionExecutionKey,
  type SessionOptions,
  type SessionPrincipal,
  type SessionSource,
  type SourceBase,
} from "./portal-sql.service.js";
import { STALE_REFERENCE } from "./portal-sql-validation.util.js";
import { ViewerSourceService } from "./viewer-source.service.js";
import {
  PinSourceService,
  SourceUnreadableError,
} from "./pin-source.service.js";
import { HANDLE_EXPIRED_MESSAGE } from "../constants/query-handle.constants.js";

type DefinerRow = Pick<
  PortalResultSelect,
  "id" | "organizationId" | "definerPrincipalType" | "definerPrincipalId"
> & {
  /** The pin's recipe; a viewer pin's recorded sources live in it. */
  content?: unknown;
  /** #1389: the view or entity a pin was made from. */
  curatedViewId?: string | null;
  connectorEntityId?: string | null;
};

export interface PinDefinerDescription {
  /** #1248: whose access: a person, a group, or each reader's own. */
  mode: PinDefinerPrincipalType;
  /** The person or group; absent when the pin runs as each viewer. */
  definer?: { id: string; displayName: string; deleted?: boolean };
  /** The reader sees their own access: they're the definer, or the pin runs
   *  as each viewer. Never true for a group. */
  viewerIsDefiner: boolean;
}

/** #1248: whose access one read of a pin runs with, and its identity. */
/** #1389: the source of a row known to have one. */
function sourceOfDefinerRow(row: DefinerRow): SessionSource {
  return row.curatedViewId
    ? { kind: "curated_view", curatedViewId: row.curatedViewId }
    : { kind: "connector_entity", connectorEntityId: row.connectorEntityId! };
}

export interface PinExecution {
  principal: SessionPrincipal;
  aliases?: SessionOptions["aliases"];
  /** #1389: a reader's base on a pin of a view or an entity running as each
   *  viewer; null when they have none (their pin is empty). */
  base?: SourceBase | null;
  /** `sessionExecutionKey`: the cache and handle identity. */
  key: string;
}

/**
 * The definer can no longer stand behind the pin's data (no active membership
 * in the pin's org). Callers map it to a response that depends on who asks:
 * the reason for a caller who manages the pin, a neutral message otherwise.
 */
export class DefinerAccessLostError extends Error {
  constructor(readonly portalResultId: string) {
    super(`Pin ${portalResultId}: definer has no access`);
    this.name = "DefinerAccessLostError";
  }
}

/** #1248: the group a pin runs as is gone (deleted, or not in its org). */
export class DefinerGroupDeletedError extends Error {
  constructor(readonly portalResultId: string) {
    super(`Pin ${portalResultId}: definer group is deleted`);
    this.name = "DefinerGroupDeletedError";
  }
}

/** #1248: a pin that runs as each viewer has no source this reader can read. */
export class ViewerNoSourceError extends Error {
  constructor(readonly portalResultId: string) {
    super(`Pin ${portalResultId}: no readable source for this viewer`);
    this.name = "ViewerNoSourceError";
  }
}

/** Who is asking, for the refusal's wording. */
export interface PinReader {
  canWrite: boolean;
  /** #1248: may choose whose access the pin runs with. */
  canPublish?: boolean;
  isDefiner: boolean;
  /** #1248: the pin's mode, for the wording of an access loss. */
  mode?: PinDefinerPrincipalType;
}

function displayNameOf(
  user: { name: string | null; email: string | null } | undefined,
  id: string
): string {
  return user?.name || user?.email || id;
}

const neutral = (message = "This pin's data isn't available.") =>
  new ApiError(422, ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE, message);

export class PinDefinerService {
  /**
   * #1248: whose access a read of `row` runs with. A user pin runs as its
   * definer while they're an active member of the pin's org; a group pin as
   * the group while it exists there; a viewer pin as `requester`. Throws
   * `DefinerAccessLostError`, `DefinerGroupDeletedError` or
   * `ViewerNoSourceError`; callers map them with {@link unavailableError}.
   */
  static async resolveExecution(
    row: DefinerRow,
    requester: { userId: string }
  ): Promise<PinExecution> {
    const id = row.definerPrincipalId;
    if (row.definerPrincipalType === "user" && id) {
      const membership =
        await DbService.repository.organizationUsers.findByOrganizationAndUser(
          row.organizationId,
          id
        );
      if (!membership) throw new DefinerAccessLostError(row.id);
      const principal: SessionPrincipal = { type: "user", userId: id };
      return { principal, key: sessionExecutionKey(principal) };
    }
    if (row.definerPrincipalType === "group" && id) {
      const group = await DbService.repository.groups.findById(id);
      if (!group || group.organizationId !== row.organizationId) {
        throw new DefinerGroupDeletedError(row.id);
      }
      const principal: SessionPrincipal = { type: "group", groupId: id };
      return { principal, key: sessionExecutionKey(principal) };
    }
    if (
      row.definerPrincipalType === "viewer" &&
      (row.curatedViewId || row.connectorEntityId)
    ) {
      // #1389: a pin of a view or an entity, read through the reader's own
      // base. No base is an empty pin, never a refusal.
      const principal: SessionPrincipal = {
        type: "user",
        userId: requester.userId,
      };
      const base = await ViewerSourceService.baseFor(row, requester.userId);
      return {
        principal,
        base,
        key: base
          ? sessionExecutionKey(principal, {
              source: { source: sourceOfDefinerRow(row), base },
            })
          : `${sessionExecutionKey(principal)}:b:none`,
      };
    }
    if (row.definerPrincipalType === "viewer") {
      // Each reader's own access, with their stand-in for each recorded
      // source aliased under its key.
      const aliases = ViewerSourceService.sourcesOf(row)
        ? await ViewerSourceService.aliasesFor(row, requester.userId)
        : null;
      if (!aliases) throw new ViewerNoSourceError(row.id);
      const principal: SessionPrincipal = {
        type: "user",
        userId: requester.userId,
      };
      return aliases.length > 0
        ? {
            principal,
            aliases,
            key: sessionExecutionKey(principal, { aliases }),
          }
        : { principal, key: sessionExecutionKey(principal) };
    }
    // A malformed row (a user or group with no id) fails closed.
    throw new ViewerNoSourceError(row.id);
  }

  /**
   * The refusal for a pin whose data can't be served. Only a caller who can
   * manage the pin learns why; anyone else gets a neutral message that
   * reveals nothing about another principal's access.
   */
  static unavailableError(reader: PinReader, cause?: unknown): ApiError {
    if (cause instanceof ViewerNoSourceError) {
      return neutral("You can't read any source of this pin's data.");
    }
    if (
      cause instanceof DefinerGroupDeletedError ||
      cause instanceof GroupNotFoundForPrincipalError
    ) {
      return reader.canPublish
        ? new ApiError(
            422,
            ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED,
            "The group this pin's data is shown as was deleted."
          )
        : neutral();
    }
    if (!reader.canWrite) return neutral();
    return new ApiError(
      422,
      ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
      reader.isDefiner
        ? "You no longer have access to the data behind this pin."
        : reader.mode === "group"
          ? "The group this pin's data is shown as no longer has access to it."
          : "The person this pin's data is shown as no longer has access to it."
    );
  }

  /** Whether `cause` is a refusal {@link unavailableError} words. */
  static isUnavailable(cause: unknown): boolean {
    return (
      cause instanceof DefinerAccessLostError ||
      cause instanceof DefinerGroupDeletedError ||
      cause instanceof GroupNotFoundForPrincipalError ||
      cause instanceof ViewerNoSourceError ||
      // #1389: whoever a pin of a view or an entity runs as can't read it.
      cause instanceof SourceUnreadableError ||
      (cause instanceof ApiError &&
        cause.code === ApiCode.PORTAL_SQL_FORBIDDEN &&
        cause.details?.reason === STALE_REFERENCE)
    );
  }

  /**
   * Authorize a read of a pin-owned query handle. The caller must be able to
   * read the pin in its own org (else the same 404 as an expired handle), the
   * pin must still execute as the handle was produced (#1248: the same
   * execution key: the same user, group, or viewer and sources), and the
   * pin's query must still plan that way: a page is served from rows cached
   * when the handle was made, so access lost since would otherwise stay
   * readable until the handle expires. Runs on every read, so unsharing,
   * offboarding, a deleted group or a revoked view closes an open handle.
   */
  static async authorizeHandleRead(
    handle: { portalResultId: string; executionKey: string | undefined },
    ctx: PermissionContext,
    deps: { explainSqlQuery?: typeof PortalSqlService.explainSqlQuery } = {}
  ): Promise<void> {
    const notFound = () =>
      new ApiError(404, ApiCode.READ_HANDLE_EXPIRED, HANDLE_EXPIRED_MESSAGE);
    const row = await DbService.repository.portalResults.findById(
      handle.portalResultId
    );
    if (!row || row.organizationId !== ctx.organizationId) throw notFound();
    const set = await PermissionService.loadSet(ctx);
    const object = {
      type: "pin" as const,
      id: row.id,
      createdBy: row.createdBy,
    };
    if (!set.can("resource.read", object)) throw notFound();
    const reader: PinReader = {
      canWrite: set.can("resource.write", object),
      canPublish: set.can("resource.publish", object),
      isDefiner:
        row.definerPrincipalType === "user" &&
        row.definerPrincipalId === ctx.userId,
      mode: row.definerPrincipalType,
    };
    // #1389: a pin of a view or an entity: the source must still be live and
    // readable as the execution, which re-resolving its plan checks.
    const source = PinSourceService.sourceOf(row);
    if (source) {
      try {
        const execution = await PinDefinerService.resolveExecution(row, ctx);
        if (execution.key !== handle.executionKey) throw notFound();
        await PinSourceService.assertLive(row, source);
        // Each viewer with no base has no handle to page.
        if (row.definerPrincipalType === "viewer" && !execution.base) {
          throw notFound();
        }
        await PinSourceService.plan(
          row,
          source,
          execution.principal,
          execution.base
        );
      } catch (err) {
        if (PinDefinerService.isUnavailable(err)) {
          throw PinDefinerService.unavailableError(reader, err);
        }
        throw err;
      }
      return;
    }
    const pipeline = VizPipelineSchema.safeParse(
      (row.content as { pipeline?: unknown } | null)?.pipeline
    );
    if (!pipeline.success) throw notFound();
    const explain =
      deps.explainSqlQuery ??
      PortalSqlService.explainSqlQuery.bind(PortalSqlService);
    try {
      const execution = await PinDefinerService.resolveExecution(row, ctx);
      // A handle from another execution (the pin's access changed since, or
      // another reader's) is stale for this reader, not a loss of access:
      // the same 404 as an expired handle, so the page refetches its data.
      if (execution.key !== handle.executionKey) throw notFound();
      await explain({
        sql: pipeline.data.sql,
        stationId: pipeline.data.stationId,
        organizationId: row.organizationId,
        userId: ctx.userId,
        principal: execution.principal,
        ...(execution.aliases
          ? { session: { aliases: execution.aliases } }
          : {}),
      });
    } catch (err) {
      if (PinDefinerService.isUnavailable(err)) {
        throw PinDefinerService.unavailableError(reader, err);
      }
      throw err;
    }
  }

  /** The definer as a pin reader sees it, plus whether that reader is them. */
  static async describe(
    row: DefinerRow,
    viewerId: string
  ): Promise<PinDefinerDescription> {
    const described = await PinDefinerService.describeMany([row], viewerId);
    return described.get(row.id)!;
  }

  /** `describe` for a page of pins, with one users and one groups query. */
  static async describeMany(
    rows: DefinerRow[],
    viewerId: string
  ): Promise<Map<string, PinDefinerDescription>> {
    const idsOf = (type: PinDefinerPrincipalType) => [
      ...new Set(
        rows
          .filter((r) => r.definerPrincipalType === type)
          .map((r) => r.definerPrincipalId)
          .filter((id): id is string => id !== null)
      ),
    ];
    const userIds = idsOf("user");
    const groupIds = idsOf("group");
    const [foundUsers, foundGroups] = await Promise.all([
      userIds.length
        ? DbService.repository.users.findMany(inArray(users.id, userIds))
        : [],
      groupIds.length
        ? DbService.repository.groups.findMany(inArray(groups.id, groupIds))
        : [],
    ]);
    const usersById = new Map(foundUsers.map((u) => [u.id, u]));
    const groupsById = new Map(foundGroups.map((g) => [g.id, g]));
    return new Map(
      rows.map((r): [string, PinDefinerDescription] => {
        const id = r.definerPrincipalId;
        if (r.definerPrincipalType === "viewer" || id === null) {
          return [r.id, { mode: "viewer", viewerIsDefiner: true }];
        }
        if (r.definerPrincipalType === "group") {
          // A deleted group isn't found: the pin shows no data until someone
          // chooses another access, and readers are told so.
          const group = groupsById.get(id);
          return [
            r.id,
            {
              mode: "group",
              definer: group
                ? { id, displayName: group.name }
                : { id, displayName: "", deleted: true },
              viewerIsDefiner: false,
            },
          ];
        }
        return [
          r.id,
          {
            mode: "user",
            definer: { id, displayName: displayNameOf(usersById.get(id), id) },
            viewerIsDefiner: id === viewerId,
          },
        ];
      })
    );
  }
}
