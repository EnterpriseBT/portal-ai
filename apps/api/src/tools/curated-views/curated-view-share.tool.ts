import { z } from "zod";
import { tool } from "ai";

import {
  ExpectedAccessSchema,
  ShareGranteeSchema,
} from "@portalai/core/contracts";

import { Tool } from "../../types/tools.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import { GrantService } from "../../services/grant.service.js";
import type { PermissionContext } from "../../services/permission.service.js";
import { AGENT_AUDIT, TEAM_TARGET } from "../rbac/rbac-tool.util.js";
import { runViewTool, viewCardItems } from "./curated-view-tool.util.js";

const InputSchema = z
  .object({
    curatedViewId: z
      .string()
      .min(1)
      .describe("Id of the curated view, from curated_view_list"),
    grantee: ShareGranteeSchema.describe(
      'Who to share with: { "type": "user", "userId": … } for one member (find the userId with member_list), or { "type": "team" } for the whole organization'
    ),
    access: z
      .enum(["read", "read-write", "none"])
      .describe(
        "read, read-write (never conveys delete), or none to stop sharing with the grantee"
      ),
    expectedAccess: ExpectedAccessSchema.optional().describe(
      "Only when undoing: the access your own earlier share set (read, read-write, or none). The change is refused if the grantee's access has changed since."
    ),
  })
  .strict();

/**
 * #645: share a curated view with a member or the team, or stop sharing it
 * (`access: "none"`). Wraps `GrantService`, which requires share on the view
 * and refuses access beyond the caller's own.
 */
export class CuratedViewShareTool extends Tool<typeof InputSchema> {
  slug = "curated_view_share";
  name = "curated_view_share";
  description =
    "Shares a curated view with one member or the whole team at read or read-write access, replacing any share that grantee already had (the result's `replaced` names that access, or is null; to undo the share, share again at `replaced` rather than stopping sharing, passing `expectedAccess` set to the access your share set, only when undoing), or stops sharing it with access \"none\". A change refused with `GRANT_SHARE_CHANGED` means the share changed since: tell the person, don't retry. The user must be allowed to share the view, and can't give access they don't have. The chat shows the result as a change card.";

  get schema() {
    return InputSchema;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runViewTool(ApiCode.CURATED_VIEW_SHARE_FAILED, async () => {
          const { curatedViewId, grantee, access, expectedAccess } =
            this.validate(input);
          // #1156: the view and the grantee, for the change card.
          const items = await viewCardItems(ctx, [curatedViewId]);
          const targetFor = (principalLabel: string) =>
            grantee.type === "team"
              ? { ...TEAM_TARGET }
              : { entity: "member", label: principalLabel };
          if (access !== "none") {
            const { grant, replaced } = await GrantService.share(
              ctx,
              {
                resourceType: "curated_view",
                resourceId: curatedViewId,
                grantee,
                access,
                expectedAccess,
              },
              AGENT_AUDIT
            );
            return {
              success: true as const,
              operation: "shared" as const,
              entity: "curated view",
              // #1161: the card says what the share replaced, as `previously`.
              items: items.map((item) => ({
                ...item,
                summary: replaced
                  ? { access, previously: replaced.access }
                  : { access },
              })),
              target: targetFor(grant.principalLabel),
              grant,
              // #1161: what this share replaced (null if nothing).
              replaced,
            };
          }
          // #1173: one locked, conditional step, so an undo that stops
          // sharing can't remove a share someone changed since.
          const { revoked } = await GrantService.unshare(
            ctx,
            {
              resourceType: "curated_view",
              resourceId: curatedViewId,
              grantee,
              expectedAccess,
            },
            AGENT_AUDIT
          );
          if (!revoked) return { success: true, revoked: false };
          return {
            success: true as const,
            operation: "revoked" as const,
            entity: "curated view",
            items,
            target: targetFor(revoked.principalLabel),
            revoked: true,
          };
        }),
    });
  }
}
