/**
 * #845: the one rule for naming a share's principal, behind the share list
 * (`GrantService.list`), the agent's result cards
 * (`ControlPlaneLabels.principal`) and anything else that shows who an
 * object is shared with.
 *
 * - a member: their email, else their name, else their id;
 * - the org's base member role: "The team";
 * - a group or role the caller can read: its name;
 * - one the caller can't read (`deny read group:<id>`): "Hidden group" /
 *   "Hidden role", so a share list never reveals a name the caller is denied;
 * - one that no longer exists (or isn't this org's): "Removed group" /
 *   "Removed role".
 *
 * One query per principal type and one permission set, however many
 * principals are named.
 */

import { and, eq, inArray } from "drizzle-orm";
import type { PolicyPrincipalType } from "@portalai/core/models";

import { DbService } from "./db.service.js";
import {
  PermissionService,
  type PermissionContext,
} from "./permission.service.js";
import type { PermissionSet } from "./permission-set.js";
import { groups, roles, users } from "../db/schema/index.js";

export interface LabelPrincipal {
  principalType: PolicyPrincipalType;
  principalId: string;
}

export const TEAM_LABEL = "The team";

export class PrincipalLabelService {
  /** The map key a principal's label is stored under. */
  static key(principalType: string, principalId: string): string {
    return `${principalType}:${principalId}`;
  }

  /** The org's base member role, which "the team" shares with. */
  static teamRoleId(organizationId: string): string {
    return `sysrole:${organizationId}:member`;
  }

  /** Labels for `principals`, keyed by {@link key}. `set` is the caller's
   *  permission set, loaded once if not given. */
  static async labels(
    caller: PermissionContext,
    principals: LabelPrincipal[],
    set?: PermissionSet
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ids = (type: PolicyPrincipalType) => [
      ...new Set(
        principals
          .filter((p) => p.principalType === type)
          .map((p) => p.principalId)
      ),
    ];
    const teamId = PrincipalLabelService.teamRoleId(caller.organizationId);
    const userIds = ids("user");
    const groupIds = ids("group");
    const roleIds = ids("role").filter((id) => id !== teamId);
    if (ids("role").includes(teamId)) {
      out.set(PrincipalLabelService.key("role", teamId), TEAM_LABEL);
    }

    const [userRows, groupRows, roleRows] = await Promise.all([
      userIds.length
        ? DbService.repository.users.findMany(inArray(users.id, userIds))
        : [],
      groupIds.length
        ? DbService.repository.groups.findMany(
            and(
              eq(groups.organizationId, caller.organizationId),
              inArray(groups.id, groupIds)
            ),
            { includeDeleted: true }
          )
        : [],
      roleIds.length
        ? DbService.repository.roles.findMany(
            and(
              eq(roles.organizationId, caller.organizationId),
              inArray(roles.id, roleIds)
            ),
            { includeDeleted: true }
          )
        : [],
    ]);

    const userById = new Map(userRows.map((u) => [u.id, u]));
    for (const id of userIds) {
      const u = userById.get(id);
      out.set(PrincipalLabelService.key("user", id), u?.email || u?.name || id);
    }

    if (groupIds.length || roleIds.length) {
      const perms = set ?? (await PermissionService.loadSet(caller));
      const name = (
        type: "group" | "role",
        all: string[],
        rows: { id: string; name: string; deleted: number | null }[]
      ) => {
        const byId = new Map(rows.map((r) => [r.id, r]));
        const noun = type === "group" ? "group" : "role";
        for (const id of all) {
          const row = byId.get(id);
          const label =
            !row || row.deleted != null
              ? `Removed ${noun}`
              : !perms.can("resource.read", { type, id })
                ? `Hidden ${noun}`
                : row.name;
          out.set(PrincipalLabelService.key(type, id), label);
        }
      };
      name("group", groupIds, groupRows);
      name("role", roleIds, roleRows);
    }
    return out;
  }

  /** One principal's label. */
  static async label(
    caller: PermissionContext,
    principal: LabelPrincipal,
    set?: PermissionSet
  ): Promise<string> {
    const labels = await PrincipalLabelService.labels(caller, [principal], set);
    return (
      labels.get(
        PrincipalLabelService.key(
          principal.principalType,
          principal.principalId
        )
      ) ?? principal.principalId
    );
  }
}
