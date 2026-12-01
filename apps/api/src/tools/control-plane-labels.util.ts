import { and, eq, inArray } from "drizzle-orm";

import type { MutationRef } from "@portalai/core/contracts";

import { DbService } from "../services/db.service.js";
import {
  curatedViews,
  groups,
  portalResults,
  roles,
  stations,
  users,
} from "../db/schema/index.js";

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

  /** curated view id → label, within the caller's organization. */
  static async views(
    organizationId: string,
    ids: string[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const rows = await DbService.repository.curatedViews.findMany(
      and(
        eq(curatedViews.organizationId, organizationId),
        inArray(curatedViews.id, ids)
      )
    );
    for (const row of rows) out.set(row.id, row.label);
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

  /** A share's principal: a member's email, or a role's name. */
  static async principal(
    organizationId: string,
    type: string,
    id: string
  ): Promise<{ entity: string; label: string }> {
    if (type === "user") {
      const names = await ControlPlaneLabels.users([id]);
      return { entity: "member", label: names.get(id) ?? id };
    }
    if (type === "role") {
      const [row] = await DbService.repository.roles.findMany(
        and(eq(roles.organizationId, organizationId), eq(roles.id, id))
      );
      return { entity: "role", label: row?.name ?? id };
    }
    return { entity: type, label: id };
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
