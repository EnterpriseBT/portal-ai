import { z } from "zod";
import { tool } from "ai";

import { Tool } from "../../types/tools.js";
import { ShareGranteeService } from "../../services/share-grantee.service.js";
import type { PermissionContext } from "../../services/permission.service.js";
import { runRbac } from "./rbac-tool.util.js";

const SearchInput = z
  .object({
    query: z
      .string()
      .max(120)
      .describe("A name or email to match; empty lists the first few"),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

/**
 * #845: who the caller may share with, the Share dialog's search
 * (`ShareGranteeService`), listed in `rbac_management` and
 * `view_management`. Each option's `grantee` goes as-is into `grant_share`
 * or `curated_view_share`. A group or role the caller can't read is absent.
 */
export class ShareGranteeSearchTool extends Tool<typeof SearchInput> {
  slug = "share_grantee_search";
  name = "share_grantee_search";
  description =
    "Finds who to share with by name or email: the team, members, groups and roles. Pass an option's `grantee` as-is to grant_share or curated_view_share. If several match, ask which one.";

  get schema() {
    return SearchInput;
  }

  build(ctx: PermissionContext) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runRbac(this.slug, async () => {
          const { query, limit } = this.validate(input);
          return {
            options: await ShareGranteeService.search(ctx, query, limit ?? 20),
          };
        }),
    });
  }
}
