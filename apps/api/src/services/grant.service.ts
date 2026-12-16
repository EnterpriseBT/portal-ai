/**
 * RBAC object grants + sharing (#621). Authors ad-hoc `permission_grants` for
 * station/pin sharing, guarded by the engine: the caller must hold
 * `resource.share` on the object, cannot grant beyond their own allow-set (the
 * permissions boundary), and the grantee must be an active org member. A share
 * is one or two grant rows (`read` → `{read}`, `read-write` → `{read, write}`),
 * grouped back into one {@link GrantView} per principal. Every share/revoke is
 * audited (`grant.create` / `grant.revoke`, post-commit, fail-open).
 */

import {
  PermissionGrantModelFactory,
  type PolicyPrincipalType,
} from "@portalai/core/models";
import type {
  ShareGrantRequest,
  ShareGrantReplaced,
  ExpectedAccess,
  ShareGrantee,
  GrantAccess,
  GrantView,
  ShareResourceType,
} from "@portalai/core/contracts";

import { DbService } from "./db.service.js";
import { sql } from "drizzle-orm";
import { entityLockKey } from "../db/advisory-lock.util.js";
import {
  PermissionService,
  type PermissionContext,
} from "./permission.service.js";
import type { PermissionSet } from "./permission-set.js";
import { PrincipalLabelService } from "./principal-label.service.js";
import { AuditService } from "./audit.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import type { PermissionGrantSelect } from "../db/schema/zod.js";
import type { DbClient } from "../db/repositories/base.repository.js";

export interface GrantAuditContext {
  sourceIp: string | null;
  userAgent: string | null;
}

interface ResolvedPrincipal {
  principalType: PolicyPrincipalType;
  principalId: string;
  label: string;
}

const accessVerbs = (access: GrantAccess): ("read" | "write")[] =>
  access === "read" ? ["read"] : ["read", "write"];

const deriveAccess = (rows: PermissionGrantSelect[]): GrantAccess =>
  rows.some((r) => r.verb === "write") ? "read-write" : "read";

/**
 * #1161: the share a re-share replaces, as the access it conveyed. Only an
 * unconditioned allow of read (and write) is a share; a deny, a conditioned
 * grant or another verb is not, and naming it "read" would make an undo hand
 * out access the principal never had. Null when nothing share-shaped was
 * there.
 */
/** The rows of a principal's grants on an object that are a share: an
 *  unconditioned allow of read or write. A deny, a conditioned grant or
 *  another verb is not one (#1161, #1173). */
const shareRowsOf = (rows: PermissionGrantSelect[]): PermissionGrantSelect[] =>
  rows.filter(
    (r) =>
      r.effect === "allow" &&
      r.condition == null &&
      (r.verb === "read" || r.verb === "write")
  );

const replacedShare = (
  rows: PermissionGrantSelect[]
): ShareGrantReplaced | null => {
  const shareRows = shareRowsOf(rows);
  return shareRows.some((r) => r.verb === "read")
    ? { access: deriveAccess(shareRows) }
    : null;
};

export class GrantService {
  /** Resolve the shareable object + its `createdBy` (for the ownership
   *  condition), 404 if absent, cross-org or unreadable by the caller
   *  (#692: unreadable == absent; a 403 here told the caller it existed). */
  private static async resolveObject(
    caller: PermissionContext,
    resourceType: ShareResourceType,
    resourceId: string
  ): Promise<{ createdBy: string }> {
    const organizationId = caller.organizationId;
    const notFoundCode = GrantService.notFoundCode(resourceType);
    const row =
      resourceType === "station"
        ? await DbService.repository.stations.findById(resourceId)
        : resourceType === "curated_view"
          ? await DbService.repository.curatedViews.findById(resourceId)
          : await DbService.repository.portalResults.findById(resourceId);
    if (
      !row ||
      row.organizationId !== organizationId ||
      !(await PermissionService.loadSet(caller)).can("resource.read", {
        type: resourceType,
        id: resourceId,
        createdBy: row.createdBy,
      })
    ) {
      throw new ApiError(404, notFoundCode, `${resourceType} not found`);
    }
    return { createdBy: row.createdBy };
  }

  private static notFoundCode(resourceType: ShareResourceType): ApiCode {
    return resourceType === "station"
      ? ApiCode.STATION_NOT_FOUND
      : resourceType === "curated_view"
        ? ApiCode.CURATED_VIEW_NOT_FOUND
        : ApiCode.PORTAL_RESULT_NOT_FOUND;
  }

  /**
   * #1171: lock the shared object's row for the rest of the share's
   * transaction, and refuse if it's gone. Each delete writes that row in its
   * own transaction before or with its grant sweep, so a share either commits
   * first (and the sweep removes its rows) or waits here and finds the object
   * deleted. Without it, a share that read the object before a concurrent
   * delete committed inserted grants naming a deleted object.
   */
  private static async lockLiveObject(
    tx: DbClient,
    organizationId: string,
    resourceType: ShareResourceType,
    resourceId: string
  ): Promise<void> {
    const repo =
      resourceType === "station"
        ? DbService.repository.stations
        : resourceType === "curated_view"
          ? DbService.repository.curatedViews
          : DbService.repository.portalResults;
    const row = await repo.findByIdForUpdate(resourceId, tx);
    if (!row || row.organizationId !== organizationId) {
      throw new ApiError(
        404,
        GrantService.notFoundCode(resourceType),
        `${resourceType} not found`
      );
    }
  }

  /**
   * The locks every write to one principal's share of one object takes, then
   * that share's rows. #1171: the object's row, so a share can't land on an
   * object a concurrent delete removes. #1161: a transaction-scoped advisory
   * lock on (org, principal, object), so two writes to the same share run one
   * after the other and each reads what the other wrote.
   */
  private static async lockAndReadShare(
    tx: DbClient,
    organizationId: string,
    principal: Pick<ResolvedPrincipal, "principalType" | "principalId">,
    resourceType: ShareResourceType,
    resourceId: string
  ): Promise<PermissionGrantSelect[]> {
    await GrantService.lockLiveObject(
      tx,
      organizationId,
      resourceType,
      resourceId
    );
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${entityLockKey(
        [
          "grant-share",
          organizationId,
          principal.principalType,
          principal.principalId,
          resourceType,
          resourceId,
        ].join(":")
      )})`
    );
    return DbService.repository.permissionGrants.findShare(
      organizationId,
      principal.principalType,
      principal.principalId,
      resourceType,
      resourceId,
      tx
    );
  }

  /**
   * #1173: the refusal for a conditional share whose share changed since the
   * caller saw it. The message carries the current access, since a tool's
   * refusal reaches the agent without `details`.
   */
  private static shareChanged(
    label: string,
    expected: ExpectedAccess,
    current: ExpectedAccess
  ): ApiError {
    const describe = (access: ExpectedAccess) =>
      access === "none" ? "no access" : `${access} access`;
    return new ApiError(
      409,
      ApiCode.GRANT_SHARE_CHANGED,
      `${label}'s access changed since: they now have ${describe(current)}, not ${describe(expected)}. Nothing was changed.`,
      { currentAccess: current }
    );
  }

  /** #645: the engine principal a grantee's share is held by, with no
   *  membership check. `team` = the org's base member role; #845: a role
   *  grantee naming that role is the team, the same principal. */
  static granteePrincipal(
    organizationId: string,
    grantee: ShareGrantee
  ): Pick<ResolvedPrincipal, "principalType" | "principalId"> {
    switch (grantee.type) {
      case "team":
        return {
          principalType: "role",
          principalId: GrantService.teamRoleId(organizationId),
        };
      case "user":
        return { principalType: "user", principalId: grantee.userId };
      case "group":
        return { principalType: "group", principalId: grantee.groupId };
      case "role":
        return { principalType: "role", principalId: grantee.roleId };
    }
  }

  /** The org's base member role, which "the team" shares with. */
  static teamRoleId(organizationId: string): string {
    return PrincipalLabelService.teamRoleId(organizationId);
  }

  /** #845: the refusal for a group or role grantee that is missing, deleted,
   *  in another org, or unreadable: one answer, so none can be told apart. */
  private static granteeNotFound(): ApiError {
    return new ApiError(
      404,
      ApiCode.RBAC_GRANTEE_NOT_FOUND,
      "That group or role doesn't exist or you can't see it."
    );
  }

  /**
   * #845: a group or role row the caller may share with: live, in the org,
   * and readable (`read group:<id>` / `read role:<id>`). Null otherwise. With
   * `tx`, it re-reads under the share's transaction.
   */
  private static async loadGranteeRow(
    caller: PermissionContext,
    set: PermissionSet,
    type: "group" | "role",
    id: string,
    tx?: DbClient
  ): Promise<{ name: string } | null> {
    const repo =
      type === "group"
        ? DbService.repository.groups
        : DbService.repository.roles;
    const row = await repo.findById(id, tx);
    if (!row || row.organizationId !== caller.organizationId) return null;
    if (!set.can("resource.read", { type, id })) return null;
    return { name: row.name };
  }

  /**
   * #845: a transaction-scoped advisory lock on a share principal. A share
   * takes it shared and a group or role delete takes it exclusive, so a
   * share can't land on a group whose delete has already cleared its grants.
   */
  static async lockPrincipal(
    tx: DbClient,
    organizationId: string,
    principalType: PolicyPrincipalType,
    principalId: string,
    mode: "shared" | "exclusive"
  ): Promise<void> {
    const key = entityLockKey(
      ["grant-principal", organizationId, principalType, principalId].join(":")
    );
    await tx.execute(
      mode === "shared"
        ? sql`SELECT pg_advisory_xact_lock_shared(${key})`
        : sql`SELECT pg_advisory_xact_lock(${key})`
    );
  }

  /**
   * #1173 (security review): the label `unshare` names a grantee by, without
   * requiring membership. A user's email or name is shown only when this org
   * already reveals it: the user is a member, or holds share rows here (which
   * the share list shows anyway). Any other id is "That user", whether or not
   * it exists, so stopping a share can't read another org's user's email or
   * probe which ids exist. Every lookup runs on `tx`: it is called inside
   * `unshare`'s transaction, and a second pool connection there can stall
   * the pool under concurrent unshares.
   */
  private static async shareeLabel(
    caller: PermissionContext,
    grantee: ShareGrantee,
    hasShareRows: boolean,
    tx: DbClient
  ): Promise<string> {
    const { organizationId } = caller;
    if (grantee.type === "team") return "The team";
    // #845: a group or role is named only when the caller may read it, and
    // never by a missing or foreign id.
    if (grantee.type === "group" || grantee.type === "role") {
      const { principalType, principalId } = GrantService.granteePrincipal(
        organizationId,
        grantee
      );
      if (principalId === GrantService.teamRoleId(organizationId)) {
        return "The team";
      }
      const set = await PermissionService.loadSet(caller, tx);
      const row = await GrantService.loadGranteeRow(
        caller,
        set,
        principalType as "group" | "role",
        principalId,
        tx
      );
      return (
        row?.name ?? (grantee.type === "group" ? "That group" : "That role")
      );
    }
    const known =
      hasShareRows ||
      !!(await DbService.repository.organizationUsers.findByOrganizationAndUser(
        organizationId,
        grantee.userId,
        tx
      ));
    if (!known) return "That user";
    const user = await DbService.repository.users.findById(grantee.userId, tx);
    return user?.email ?? user?.name ?? "That user";
  }

  /** Grantee → engine principal. `team` = the org's base member role; a user
   *  grantee must be an active member (else `RBAC_GRANTEE_NOT_MEMBER`); #845:
   *  a group or role must be live, in the org and readable by the caller
   *  (else `RBAC_GRANTEE_NOT_FOUND`). */
  private static async resolvePrincipal(
    caller: PermissionContext,
    set: PermissionSet,
    grantee: ShareGrantee
  ): Promise<ResolvedPrincipal> {
    const { organizationId } = caller;
    const principal = GrantService.granteePrincipal(organizationId, grantee);
    if (
      grantee.type === "team" ||
      (principal.principalType === "role" &&
        principal.principalId === GrantService.teamRoleId(organizationId))
    ) {
      return { ...principal, label: "The team" };
    }
    if (grantee.type === "group" || grantee.type === "role") {
      const row = await GrantService.loadGranteeRow(
        caller,
        set,
        grantee.type,
        principal.principalId
      );
      if (!row) throw GrantService.granteeNotFound();
      return { ...principal, label: row.name };
    }
    const membership =
      await DbService.repository.organizationUsers.findByOrganizationAndUser(
        organizationId,
        grantee.userId
      );
    if (!membership) {
      throw new ApiError(
        400,
        ApiCode.RBAC_GRANTEE_NOT_MEMBER,
        "The grantee must be an active member of this organization"
      );
    }
    const user = await DbService.repository.users.findById(grantee.userId);
    return {
      principalType: "user",
      principalId: grantee.userId,
      label: user?.email ?? user?.name ?? grantee.userId,
    };
  }

  /** Share an object with a principal at an access level (set-the-share:
   *  replaces any existing share for that principal on the object). */
  static async share(
    caller: PermissionContext,
    req: ShareGrantRequest,
    auditCtx: GrantAuditContext
  ): Promise<{ grant: GrantView; replaced: ShareGrantReplaced | null }> {
    const { resourceType, resourceId, grantee, access } = req;
    const object = await GrantService.resolveObject(
      caller,
      resourceType,
      resourceId
    );
    const targetObject = {
      type: resourceType,
      id: resourceId,
      createdBy: object.createdBy,
    };
    // Share-authority: only owner/admin/creator (holders of `resource.share`).
    await PermissionService.check(caller, "resource.share", targetObject);
    const granterSet = await PermissionService.loadSet(caller);
    const principal = await GrantService.resolvePrincipal(
      caller,
      granterSet,
      grantee
    );
    const verbs = accessVerbs(access);
    // Permissions boundary: can't give away access you don't hold.
    granterSet.assertWithinBoundary(targetObject, verbs);

    const rows = verbs.map((verb) =>
      new PermissionGrantModelFactory()
        .create(caller.userId)
        .update({
          organizationId: caller.organizationId,
          principalType: principal.principalType,
          principalId: principal.principalId,
          effect: "allow",
          verb,
          resourceType,
          resourceId,
          condition: null,
        })
        .parse()
    );

    // #829: a curated view conveys its projection through the view itself,
    // so sharing it writes only this grant.
    // #1161: read the share being replaced in the same transaction that
    // deletes it, so `replaced` is exactly what this share replaced. The
    // advisory lock serialises two shares of one object to one principal:
    // without it both read the same old rows, both delete, both insert, and
    // both report the same `replaced`.
    let replaced: ShareGrantReplaced | null = null;
    const created = await DbService.transaction(async (tx) => {
      // #845: a group or role is re-read under its principal lock, so a
      // concurrent delete (which clears its grants under the same lock) can't
      // be followed by this share.
      if (
        principal.principalType === "group" ||
        (principal.principalType === "role" &&
          principal.principalId !==
            GrantService.teamRoleId(caller.organizationId))
      ) {
        await GrantService.lockPrincipal(
          tx,
          caller.organizationId,
          principal.principalType,
          principal.principalId,
          "shared"
        );
        const live = await GrantService.loadGranteeRow(
          caller,
          granterSet,
          principal.principalType,
          principal.principalId,
          tx
        );
        if (!live) throw GrantService.granteeNotFound();
      }
      const existing = await GrantService.lockAndReadShare(
        tx,
        caller.organizationId,
        principal,
        resourceType,
        resourceId
      );
      replaced = replacedShare(existing);
      // #1173: a conditional share (an undo) applies only if the share it
      // undoes still holds. Compared on the rows read under the locks above,
      // so a change can't land between this check and the write.
      const current: ExpectedAccess =
        (replaced as ShareGrantReplaced | null)?.access ?? "none";
      if (req.expectedAccess && req.expectedAccess !== current) {
        throw GrantService.shareChanged(
          principal.label,
          req.expectedAccess,
          current
        );
      }
      await DbService.repository.permissionGrants.hardDeleteShare(
        caller.organizationId,
        principal.principalType,
        principal.principalId,
        resourceType,
        resourceId,
        tx
      );
      return DbService.repository.permissionGrants.createMany(
        rows as never,
        tx
      );
    });

    void AuditService.record({
      organizationId: caller.organizationId,
      userId: caller.userId,
      action: "grant.create",
      targetType: resourceType,
      targetId: resourceId,
      sourceIp: auditCtx.sourceIp,
      userAgent: auditCtx.userAgent,
      metadata: {
        principalType: principal.principalType,
        principalId: principal.principalId,
        access,
        replacedAccess: (replaced as ShareGrantReplaced | null)?.access ?? null,
      },
    });

    return {
      grant: {
        id: created[0].id,
        principalType: principal.principalType,
        principalId: principal.principalId,
        principalLabel: principal.label,
        access,
      },
      replaced,
    };
  }

  /**
   * #1173: stop sharing an object with a grantee, in one transaction under
   * the share's locks. With `expectedAccess`, it applies only if the
   * grantee's access is still that (else 409 GRANT_SHARE_CHANGED, nothing
   * written), so an undo that ends in stop-sharing is as conditional as one
   * that re-shares. Returns the share it removed, or null when there was none.
   */
  static async unshare(
    caller: PermissionContext,
    req: {
      resourceType: ShareResourceType;
      resourceId: string;
      grantee: ShareGrantee;
      expectedAccess?: ExpectedAccess;
    },
    auditCtx: GrantAuditContext
  ): Promise<{ revoked: GrantView | null }> {
    const { resourceType, resourceId, grantee, expectedAccess } = req;
    const object = await GrantService.resolveObject(
      caller,
      resourceType,
      resourceId
    );
    await PermissionService.check(caller, "resource.share", {
      type: resourceType,
      id: resourceId,
      createdBy: object.createdBy,
    });
    // #1173: no membership check. Stopping a share must work for someone
    // who has since left the organization, as revoke by id always has; only
    // a new share requires a member. The label is resolved inside the
    // transaction, once the share's rows are known (see shareeLabel).
    const principal = GrantService.granteePrincipal(
      caller.organizationId,
      grantee
    );

    const revoked = await DbService.transaction(async (tx) => {
      const existing = await GrantService.lockAndReadShare(
        tx,
        caller.organizationId,
        principal,
        resourceType,
        resourceId
      );
      const current: ExpectedAccess = replacedShare(existing)?.access ?? "none";
      const label = await GrantService.shareeLabel(
        caller,
        grantee,
        shareRowsOf(existing).length > 0,
        tx
      );
      if (expectedAccess && expectedAccess !== current) {
        throw GrantService.shareChanged(label, expectedAccess, current);
      }
      // #1173: remove only the share's own rows, the ones `current` was
      // derived from. A deny or a conditioned grant isn't part of the share,
      // and stopping the share must never widen access by removing one.
      const shareRows = shareRowsOf(existing);
      if (current === "none") return null;
      await DbService.repository.permissionGrants.hardDeleteMany(
        shareRows.map((r) => r.id),
        tx
      );
      return {
        id: shareRows[0].id,
        principalType: principal.principalType,
        principalId: principal.principalId,
        principalLabel: label,
        access: current,
      } satisfies GrantView;
    });

    if (revoked) {
      // The same entry revoke records, so audit readers see no difference.
      void AuditService.record({
        organizationId: caller.organizationId,
        userId: caller.userId,
        action: "grant.revoke",
        targetType: resourceType,
        targetId: resourceId,
        sourceIp: auditCtx.sourceIp,
        userAgent: auditCtx.userAgent,
        metadata: {
          principalType: principal.principalType,
          principalId: principal.principalId,
        },
      });
    }
    return { revoked };
  }

  /** Who an object is shared with (owner/admin/creator only). */
  static async list(
    caller: PermissionContext,
    resourceType: ShareResourceType,
    resourceId: string
  ): Promise<GrantView[]> {
    const object = await GrantService.resolveObject(
      caller,
      resourceType,
      resourceId
    );
    await PermissionService.check(caller, "resource.share", {
      type: resourceType,
      id: resourceId,
      createdBy: object.createdBy,
    });
    const rows = await DbService.repository.permissionGrants.findByResource(
      caller.organizationId,
      resourceType,
      resourceId
    );
    // Group verb-rows per principal.
    const byPrincipal = new Map<string, PermissionGrantSelect[]>();
    for (const r of rows) {
      const key = `${r.principalType}:${r.principalId}`;
      (byPrincipal.get(key) ?? byPrincipal.set(key, []).get(key)!).push(r);
    }
    // #845: every principal named by one rule, one query per type.
    const labels = await PrincipalLabelService.labels(
      caller,
      [...byPrincipal.values()].map((g) => g[0])
    );
    const views: GrantView[] = [];
    for (const group of byPrincipal.values()) {
      const first = group[0];
      const label =
        labels.get(
          PrincipalLabelService.key(first.principalType, first.principalId)
        ) ?? first.principalId;
      views.push({
        id: first.id,
        principalType: first.principalType,
        principalId: first.principalId,
        principalLabel: label,
        access: deriveAccess(group),
      });
    }
    return views;
  }

  /** Revoke a share (all verb rows of the row's principal on its object). */
  static async revoke(
    caller: PermissionContext,
    grantId: string,
    auditCtx: GrantAuditContext
  ): Promise<{ id: string }> {
    const row = await DbService.repository.permissionGrants.findById(grantId);
    if (!row || row.organizationId !== caller.organizationId) {
      throw new ApiError(404, ApiCode.GRANT_NOT_FOUND, "Grant not found");
    }
    const resourceType = row.resourceType as ShareResourceType;
    const object = await GrantService.resolveObject(
      caller,
      resourceType,
      row.resourceId as string
    );
    await PermissionService.check(caller, "resource.share", {
      type: resourceType,
      id: row.resourceId as string,
      createdBy: object.createdBy,
    });
    await DbService.transaction(async (tx) => {
      await DbService.repository.permissionGrants.hardDeleteShare(
        caller.organizationId,
        row.principalType,
        row.principalId,
        resourceType,
        row.resourceId as string,
        tx
      );
    });
    void AuditService.record({
      organizationId: caller.organizationId,
      userId: caller.userId,
      action: "grant.revoke",
      targetType: resourceType,
      targetId: row.resourceId,
      sourceIp: auditCtx.sourceIp,
      userAgent: auditCtx.userAgent,
      metadata: {
        principalType: row.principalType,
        principalId: row.principalId,
      },
    });
    return { id: grantId };
  }
}
