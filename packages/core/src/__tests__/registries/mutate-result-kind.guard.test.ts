/**
 * #1156: a built-in tool that changes state shows what it changed. Every
 * `computeShape: "mutate"` tool declares a block kind: `mutation-result`, or
 * `progress` (a bulk job) or `invitation` (member_invite). A mutating tool
 * that returns a plain value leaves no card in the transcript, which is what
 * this ticket fixes for the control-plane packs.
 */
import {
  ToolCapabilitySchema,
  type ToolCapability,
} from "../../models/tool-capability.model.js";
import { ALL_TOOL_CAPABILITIES } from "../../registries/tool-capabilities.js";

const BLOCK_KINDS = new Set(["mutation-result", "progress", "invitation"]);

/**
 * Tools still being converted on #1156's branch. Each conversion slice
 * removes its pack's tools; the last slice deletes this list.
 */
const NOT_YET_CONVERTED = new Set([
  "policy_create",
  "policy_update",
  "policy_delete",
  "role_create",
  "role_update",
  "role_delete",
  "group_create",
  "group_update",
  "group_delete",
  "group_set_members",
  "member_set_roles",
  "member_set_groups",
  "grant_share",
  "grant_revoke",
  "invitation_revoke",
  "member_remove",
  "curated_view_create",
  "curated_view_update",
  "curated_view_delete",
  "curated_view_share",
  "curated_view_attach",
  "curated_view_detach",
  "tag_create",
  "tag_update",
  "tag_delete",
  "tag_assign",
  "tag_unassign",
]);

function violations(caps: Record<string, ToolCapability>): string[] {
  return Object.entries(caps)
    .filter(
      ([name, cap]) =>
        cap.computeShape === "mutate" &&
        !BLOCK_KINDS.has(cap.resultKind) &&
        !NOT_YET_CONVERTED.has(name)
    )
    .map(([name, cap]) => `${name} (${cap.resultKind})`);
}

describe("built-in mutating tools show a block (#1156)", () => {
  it("every computeShape 'mutate' tool declares mutation-result, progress or invitation", () => {
    expect(violations(ALL_TOOL_CAPABILITIES)).toEqual([]);
  });

  it("names a mutating tool that returns a plain value", () => {
    const scalarWriter = ToolCapabilitySchema.parse({
      pure: false,
      reads: [],
      writes: [],
      consumption: { mode: "none" },
      computeShape: "mutate",
      costHint: "free",
      locks: [],
      resultKind: "scalar",
      production: { kind: "value" },
      alwaysAvailable: false,
    });
    expect(violations({ some_new_write: scalarWriter })).toEqual([
      "some_new_write (scalar)",
    ]);
  });

  it("lists only tools that are still unconverted", () => {
    const stale = [...NOT_YET_CONVERTED].filter((name) =>
      BLOCK_KINDS.has(ALL_TOOL_CAPABILITIES[name]?.resultKind ?? "")
    );
    expect(stale).toEqual([]);
  });
});
