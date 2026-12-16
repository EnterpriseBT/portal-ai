import { z } from "zod";
import { tool } from "ai";

import {
  ShareGrantRequestSchema,
  ShareResourceTypeSchema,
} from "@portalai/core/contracts";

import { Tool } from "../../types/tools.js";
import { GrantService } from "../../services/grant.service.js";
import type { PermissionContext } from "../../services/permission.service.js";
import { AGENT_AUDIT, TEAM_TARGET, runRbac } from "./rbac-tool.util.js";
import { ControlPlaneLabels } from "../control-plane-labels.util.js";

/** #1156: how a shared resource reads on a card. */
function shareEntity(resourceType: string): string {
  return resourceType === "curated_view" ? "curated view" : resourceType;
}

const ShareInput = ShareGrantRequestSchema;
const RevokeInput = z.object({
  grantId: z
    .string()
    .describe("Id of the grant (share) to revoke, from grant_list"),
});
const ListInput = z.object({
  resourceType: ShareResourceTypeSchema.describe("The shared object's type"),
  resourceId: z.string().describe("The shared object's id"),
});

export class GrantShareTool extends Tool<typeof ShareInput> {
  slug = "grant_share";
  name = "grant_share";
  description =
    "Shares a station, pin, or curated view with a member, the whole team, a group or a role (find them with share_grantee_search) at read or read-write access; read-write never conveys delete. It replaces that principal's share on the object: the result's `replaced` names the access it replaced, or is null. To undo, share again at `replaced`, passing `expectedAccess` set to the access your share set, only when undoing. A refusal with `GRANT_SHARE_CHANGED` means the share changed since: tell the person, don't retry. The caller must be able to share the object.";

  get schema() {
    return ShareInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const req = this.validate(input);
          const { grant, replaced } = await GrantService.share(
            ctx,
            req,
            AGENT_AUDIT
          );
          // #1156: a card naming the resource and who it's shared with.
          const resource = await ControlPlaneLabels.resource(
            ctx.organizationId,
            req.resourceType,
            req.resourceId
          );
          return {
            success: true as const,
            operation: "shared" as const,
            entity: shareEntity(req.resourceType),
            // #1161: the card says what the share replaced, as `previously`.
            items: [
              {
                entityId: req.resourceId,
                ...resource,
                summary: replaced
                  ? { access: req.access, previously: replaced.access }
                  : { access: req.access },
              },
            ],
            target:
              // A role grantee naming the base member role is the team.
              req.grantee.type === "team" ||
              grant.principalId === `sysrole:${ctx.organizationId}:member`
                ? { ...TEAM_TARGET }
                : {
                    entity:
                      req.grantee.type === "user" ? "member" : req.grantee.type,
                    label: grant.principalLabel,
                  },
            // The grant stays for the agent: its id feeds grant_revoke.
            grant,
            // #1161: what this share replaced (null if nothing). Undoing it
            // means re-sharing at this access, not revoking.
            replaced,
          };
        }),
    });
  }
}

export class GrantRevokeTool extends Tool<typeof RevokeInput> {
  slug = "grant_revoke";
  name = "grant_revoke";
  description =
    "Revokes a share: every access a principal holds on the object through that grant. To undo a grant_share whose `replaced` named an access, call grant_share at that access instead; revoke only when `replaced` was null. If an undo's revoke answers `GRANT_NOT_FOUND`, the share changed after yours: tell the person, and don't look it up again to revoke it. The caller must be able to share the object.";

  get schema() {
    return RevokeInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { grantId } = this.validate(input);
          // #1156: read the grant's sides before it's removed, for the card.
          const sides = await ControlPlaneLabels.grant(
            ctx.organizationId,
            grantId
          );
          const revoked = await GrantService.revoke(ctx, grantId, AGENT_AUDIT);
          if (!sides) return { success: true as const, ...revoked };
          const [resource, principal] = await Promise.all([
            ControlPlaneLabels.resource(
              ctx.organizationId,
              sides.resourceType,
              sides.resourceId
            ),
            ControlPlaneLabels.principal(
              ctx,
              sides.principalType,
              sides.principalId
            ),
          ]);
          return {
            success: true as const,
            operation: "revoked" as const,
            entity: shareEntity(sides.resourceType),
            items: [{ entityId: sides.resourceId, ...resource }],
            target: principal,
          };
        }),
    });
  }
}

export class GrantListTool extends Tool<typeof ListInput> {
  slug = "grant_list";
  name = "grant_list";
  description =
    "Lists who a station, pin, or curated view is shared with and at what access. Use this to discover grant ids before revoking a share.";

  get schema() {
    return ListInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { resourceType, resourceId } = this.validate(input);
          return {
            grants: await GrantService.list(ctx, resourceType, resourceId),
          };
        }),
    });
  }
}
