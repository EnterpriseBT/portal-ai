import { z } from "zod";
import { tool } from "ai";

import { Tool } from "../../types/tools.js";
import { SeatService } from "../../services/seat.service.js";
import { GroupService } from "../../services/group.service.js";
import type { PermissionContext } from "../../services/permission.service.js";
import { AGENT_AUDIT, runRbac } from "./rbac-tool.util.js";
import { ControlPlaneLabels } from "../control-plane-labels.util.js";

const ListInput = z.object({});
const SetRolesInput = z.object({
  userId: z.string().describe("The member's user id"),
  roleSlugs: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      "The complete set of role slugs to assign; it replaces the member's current roles, so include the ones they keep (their current roleSlugs are in member_list). System roles are owner, admin and member; custom role slugs come from member_list or role_list. At least one, and at least one system role."
    ),
});
const RemoveInput = z
  .object({
    userId: z
      .string()
      .min(1)
      .describe("The member's user id, from member_list"),
  })
  .strict();
const SeatUsageInput = z.object({}).strict();
const SetGroupsInput = z.object({
  userId: z.string().describe("The member's user id"),
  groupIds: z
    .array(z.string())
    .describe(
      "The complete set of group ids (from group_list); replaces the member's current groups"
    ),
});

export class MemberListTool extends Tool<typeof ListInput> {
  slug = "member_list";
  name = "member_list";
  description =
    "Lists the organization's members with each member's userId, email, name, system roles, all role slugs, and group ids. Use this to resolve a person (by email/name) to their userId before assigning roles/groups or sharing something with them, and to read a member's current role/group set before replacing it.";

  get schema() {
    return ListInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: () =>
        runRbac(this.slug, async () => ({
          members: await SeatService.listMembers(ctx),
        })),
    });
  }
}

export class MemberSetRolesTool extends Tool<typeof SetRolesInput> {
  slug = "member_set_roles";
  name = "member_set_roles";
  description =
    "Sets a member's complete role assignment by role slug (the passed slugs replace their current roles). Read the current set first and pass the complete intended set, not just the addition. A member must keep at least one system role. Requires the member.role.assign capability. The chat shows the result as a change card.";

  get schema() {
    return SetRolesInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { userId, roleSlugs } = this.validate(input);
          const result = (await SeatService.setMemberRoles(
            ctx,
            userId,
            roleSlugs,
            AGENT_AUDIT
          )) as { roleSlugs?: string[] };
          // #1156: a card listing the member's roles now.
          const slugs = [...new Set(result.roleSlugs ?? roleSlugs)];
          const [roles, members] = await Promise.all([
            ControlPlaneLabels.rolesBySlug(ctx.organizationId, slugs),
            ControlPlaneLabels.users([userId]),
          ]);
          return {
            success: true as const,
            operation: "set" as const,
            entity: "role",
            items: slugs.map((slug) => {
              const role = roles.get(slug);
              return { entityId: role?.id ?? slug, label: role?.name ?? slug };
            }),
            target: { entity: "member", label: members.get(userId) ?? userId },
          };
        }),
    });
  }
}

export class MemberSetGroupsTool extends Tool<typeof SetGroupsInput> {
  slug = "member_set_groups";
  name = "member_set_groups";
  description =
    "Sets a member's complete group membership (the passed group ids replace their current groups). Read the current set first and pass the complete intended set, not just the addition. Requires custom-RBAC entitlement and the member.role.assign capability. The chat shows the result as a change card.";

  get schema() {
    return SetGroupsInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { userId, groupIds } = this.validate(input);
          const result = (await GroupService.setGroupsForUser(
            ctx,
            userId,
            groupIds,
            AGENT_AUDIT
          )) as { groupIds?: string[] };
          // #1156: a card listing the member's groups now.
          const ids = [...new Set(result.groupIds ?? groupIds)];
          const [groups, members] = await Promise.all([
            ControlPlaneLabels.groups(ctx.organizationId, ids),
            ControlPlaneLabels.users([userId]),
          ]);
          return {
            success: true as const,
            operation: "set" as const,
            entity: "group",
            items: ids.map((id) => ({
              entityId: id,
              label: groups.get(id) ?? id,
            })),
            target: { entity: "member", label: members.get(userId) ?? userId },
          };
        }),
    });
  }
}

/**
 * `member_management` (#847): removes a member through
 * `SeatService.removeMember`, the Settings route's own path, so the last
 * owner can't be removed and the member's roles, groups and grants go with
 * them. Needs `member.remove`.
 */
export class MemberRemoveTool extends Tool<typeof RemoveInput> {
  slug = "member_remove";
  name = "member_remove";
  description =
    "Removes a member from the organization, with their roles, groups and grants. The last owner can't be removed. Resolve the person with member_list first. Needs member.remove. The chat shows the result as a change card.";

  get schema() {
    return RemoveInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { userId } = this.validate(input);
          // #1156: named before removal, for the card.
          const members = await ControlPlaneLabels.users([userId]);
          await SeatService.removeMember(ctx, userId, AGENT_AUDIT);
          return {
            success: true as const,
            operation: "deleted" as const,
            entity: "member",
            items: [{ entityId: userId, label: members.get(userId) ?? userId }],
          };
        }),
    });
  }
}

/**
 * `member_management` (#847): the seat count Settings → Members shows,
 * members plus pending invitations against the plan's limit.
 */
export class SeatUsageTool extends Tool<typeof SeatUsageInput> {
  slug = "seat_usage";
  name = "seat_usage";
  description =
    "Returns the organization's seat usage: used (members plus pending invitations) and max (the plan's limit; null means unlimited).";

  get schema() {
    return SeatUsageInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: () => runRbac(this.slug, () => SeatService.seatUsage(ctx)),
    });
  }
}
