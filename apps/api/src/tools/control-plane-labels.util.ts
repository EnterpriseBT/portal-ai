import { and, eq, inArray } from "drizzle-orm";

import type { MutationRef } from "@portalai/core/contracts";
import type { TagTarget } from "@portalai/core/models";

import { DbService } from "../services/db.service.js";
import {
  PermissionService,
  type PermissionContext,
} from "../services/permission.service.js";
import { PrincipalLabelService } from "../services/principal-label.service.js";
import { TEAM_TARGET } from "./rbac/rbac-tool.util.js";
import {
  connectorEntities,
  connectorInstances,
  curatedViews,
  entityTags,
  groups,
  portalResults,
  roles,
  stations,
  users,
} from "../db/schema/index.js";

/** A taggable object's page type for a ref; a pin has no page. */
const TAG_TARGET_REF_TYPES: Record<TagTarget["type"], string | null> = {
  entity: "connector_entity",
  connector_instance: "connector_instance",
  station: "station",
  curated_view: "curated_view",
  pin: null,
};

/**
 * #1156: display names for the control-plane `mutation-result` cards. A
 * tool's own result often carries only ids (a member's user id, a role slug,
 * a share's resource). This reads their names in one org-scoped batch per
 * kind, after the service has authorized and applied the write, so it never
 * decides anything: a name it can't find falls back to the id.
 */
export class ControlPlaneLabels {
  /** user id → email, else name, else id. Users are global rows. */
  static async users(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const rows = await DbService.repository.users.findMany(
      inArray(users.id, ids)
    );
    for (const row of rows) out.set(row.id, row.email || row.name || row.id);
    return out;
  }

  /** role slug → { id, name }, within the caller's organization. */
  static async rolesBySlug(
    organizationId: string,
    slugs: string[]
  ): Promise<Map<string, { id: string; name: string }>> {
    const out = new Map<string, { id: string; name: string }>();
    if (slugs.length === 0) return out;
    const rows = await DbService.repository.roles.findMany(
      and(eq(roles.organizationId, organizationId), inArray(roles.slug, slugs))
    );
    for (const row of rows) out.set(row.slug, { id: row.id, name: row.name });
    return out;
  }

  /** group id → name, within the caller's organization. */
  static async groups(
    organizationId: string,
    ids: string[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const rows = await DbService.repository.groups.findMany(
      and(eq(groups.organizationId, organizationId), inArray(groups.id, ids))
    );
    for (const row of rows) out.set(row.id, row.name);
    return out;
  }

  /**
   * curated view id → label, for the views the caller can read. A view they
   * can't read (or one that's gone) is left out, so a card never names it:
   * a detach needs only write on the station, not read on the view, and the
   * agent's answer can travel further than the user who asked (the same rule
   * as `StationAttachmentService.listViewsForStations`).
   */
  static async views(
    ctx: PermissionContext,
    ids: string[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const [rows, set] = await Promise.all([
      DbService.repository.curatedViews.findSummariesByIds(
        ids,
        ctx.organizationId
      ),
      PermissionService.loadSet(ctx),
    ]);
    for (const row of rows) {
      const readable = set.can("resource.read", {
        type: "curated_view",
        id: row.id,
        createdBy: row.createdBy,
      });
      if (readable) out.set(row.id, row.label);
    }
    return out;
  }

  /** tag id → name, within the caller's organization. */
  static async tags(
    organizationId: string,
    ids: string[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const rows = await DbService.repository.entityTags.findMany(
      and(
        eq(entityTags.organizationId, organizationId),
        inArray(entityTags.id, ids)
      )
    );
    for (const row of rows) out.set(row.id, row.name);
    return out;
  }

  /**
   * Taggable objects' names and refs, keyed `type:id`, one org-scoped read
   * per type. A pin has no page, so no ref; a miss is named by its id.
   */
  static async objects(
    organizationId: string,
    targets: TagTarget[]
  ): Promise<Map<string, { label: string; ref?: MutationRef }>> {
    const idsOf = (type: TagTarget["type"]) =>
      targets.filter((t) => t.type === type).map((t) => t.id);
    const names = new Map<string, string>();
    const read = async <R extends { id: string }>(
      type: TagTarget["type"],
      find: (ids: string[]) => Promise<R[]>,
      nameOf: (row: R) => string
    ) => {
      const ids = idsOf(type);
      if (ids.length === 0) return;
      for (const row of await find(ids)) {
        names.set(`${type}:${row.id}`, nameOf(row));
      }
    };
    await Promise.all([
      read(
        "entity",
        (ids) =>
          DbService.repository.connectorEntities.findMany(
            and(
              eq(connectorEntities.organizationId, organizationId),
              inArray(connectorEntities.id, ids)
            )
          ),
        (row) => row.label
      ),
      read(
        "connector_instance",
        (ids) =>
          DbService.repository.connectorInstances.findMany(
            and(
              eq(connectorInstances.organizationId, organizationId),
              inArray(connectorInstances.id, ids)
            )
          ),
        (row) => row.name
      ),
      read(
        "station",
        (ids) =>
          DbService.repository.stations.findMany(
            and(
              eq(stations.organizationId, organizationId),
              inArray(stations.id, ids)
            )
          ),
        (row) => row.name
      ),
      read(
        "curated_view",
        (ids) =>
          DbService.repository.curatedViews.findMany(
            and(
              eq(curatedViews.organizationId, organizationId),
              inArray(curatedViews.id, ids)
            )
          ),
        (row) => row.label
      ),
      read(
        "pin",
        (ids) =>
          DbService.repository.portalResults.findMany(
            and(
              eq(portalResults.organizationId, organizationId),
              inArray(portalResults.id, ids)
            )
          ),
        (row) => row.name
      ),
    ]);
    const out = new Map<string, { label: string; ref?: MutationRef }>();
    for (const t of targets) {
      const key = `${t.type}:${t.id}`;
      const refType = TAG_TARGET_REF_TYPES[t.type];
      out.set(key, {
        label: names.get(key) ?? t.id,
        ...(refType ? { ref: { type: refType, id: t.id } } : {}),
      });
    }
    return out;
  }

  /**
   * A shareable resource's name and, when it has a page, its ref. Station and
   * curated view link; a pin has no detail page.
   */
  static async resource(
    organizationId: string,
    type: string,
    id: string
  ): Promise<{ label: string; ref?: MutationRef }> {
    if (type === "station") {
      const [row] = await DbService.repository.stations.findMany(
        and(eq(stations.organizationId, organizationId), eq(stations.id, id))
      );
      return { label: row?.name ?? id, ref: { type: "station", id } };
    }
    if (type === "curated_view") {
      const [row] = await DbService.repository.curatedViews.findMany(
        and(
          eq(curatedViews.organizationId, organizationId),
          eq(curatedViews.id, id)
        )
      );
      return { label: row?.label ?? id, ref: { type: "curated_view", id } };
    }
    if (type === "pin") {
      const [row] = await DbService.repository.portalResults.findMany(
        and(
          eq(portalResults.organizationId, organizationId),
          eq(portalResults.id, id)
        )
      );
      return { label: row?.name ?? id };
    }
    return { label: id };
  }

  /**
   * A share's principal for a result card: a member by email, the team, or a
   * group or role by name (#845), by `PrincipalLabelService`'s rule, so a
   * group the caller can't read is "Hidden group" here too.
   */
  static async principal(
    caller: PermissionContext,
    type: string,
    id: string
  ): Promise<{ entity: string; label?: string }> {
    if (
      type === "role" &&
      id === PrincipalLabelService.teamRoleId(caller.organizationId)
    ) {
      return { ...TEAM_TARGET };
    }
    if (type !== "user" && type !== "group" && type !== "role") {
      return { entity: type, label: id };
    }
    const label = await PrincipalLabelService.label(caller, {
      principalType: type,
      principalId: id,
    });
    return { entity: type === "user" ? "member" : type, label };
  }

  /**
   * A grant's sides, read before `grant_revoke` removes it. Null when the
   * grant isn't the caller's org's; the revoke then refuses on its own.
   */
  static async grant(
    organizationId: string,
    grantId: string
  ): Promise<{
    principalType: string;
    principalId: string;
    resourceType: string;
    resourceId: string;
  } | null> {
    const row = await DbService.repository.permissionGrants.findById(grantId);
    if (!row || row.organizationId !== organizationId || !row.resourceId) {
      return null;
    }
    return {
      principalType: row.principalType,
      principalId: row.principalId,
      resourceType: row.resourceType as string,
      resourceId: row.resourceId,
    };
  }

  /** An invitation's email, within the caller's organization. */
  static async invitationEmail(
    organizationId: string,
    invitationId: string
  ): Promise<string | null> {
    const row = await DbService.repository.invitations.findById(invitationId);
    return row && row.organizationId === organizationId ? row.email : null;
  }
}
