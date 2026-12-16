/**
 * #845: who a caller may share with, for the Share dialog's picker and the
 * agent's `share_grantee_search`: the team, members, and the groups and roles
 * the caller can read (`read group` / `read role`; members read all of them
 * by default, and an admin's `deny read <type>:<id>` hides one), matched by
 * name. A hidden group or role is simply absent, so the list never reveals
 * one the caller can't read.
 *
 * Order: the team, then members, groups and roles, each capped at `limit`,
 * and the whole list capped at `limit`. The base member role is the team and
 * is never listed as a role.
 */

import type { ShareGranteeOption } from "@portalai/core/contracts";

import { DbService } from "./db.service.js";
import type { PermissionContext } from "./permission.service.js";
import { RbacObjectSearchService } from "./rbac-object-search.service.js";
import {
  PrincipalLabelService,
  TEAM_LABEL,
} from "./principal-label.service.js";

export class ShareGranteeService {
  static async search(
    caller: PermissionContext,
    q: string,
    limit: number
  ): Promise<ShareGranteeOption[]> {
    const term = q.trim();
    const teamMatches =
      term === "" || TEAM_LABEL.toLowerCase().includes(term.toLowerCase());
    const teamId = PrincipalLabelService.teamRoleId(caller.organizationId);

    const [members, groups, roles] = await Promise.all([
      DbService.repository.organizationUsers.searchMembers(
        caller.organizationId,
        term,
        limit
      ),
      RbacObjectSearchService.search(caller, "group", term, limit),
      // One extra, since the team's role may be among them.
      RbacObjectSearchService.search(caller, "role", term, limit + 1),
    ]);

    const options: ShareGranteeOption[] = [
      ...(teamMatches
        ? [{ grantee: { type: "team" as const }, label: TEAM_LABEL }]
        : []),
      ...members.map((m) => ({
        grantee: { type: "user" as const, userId: m.userId },
        label: m.label,
      })),
      ...groups.map((g) => ({
        grantee: { type: "group" as const, groupId: g.id },
        label: g.label,
      })),
      ...roles
        .filter((r) => r.id !== teamId)
        .slice(0, limit)
        .map((r) => ({
          grantee: { type: "role" as const, roleId: r.id },
          label: r.label,
        })),
    ];
    return options.slice(0, limit);
  }
}
