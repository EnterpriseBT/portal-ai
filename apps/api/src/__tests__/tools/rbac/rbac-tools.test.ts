import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { ApiError } from "../../../services/http.service.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import type { PermissionContext } from "../../../services/permission.service.js";

/**
 * Unit coverage for the rbac_management tools (#629 slice 3). Each tool is a
 * thin wrapper that routes to a self-gating RBAC service; these tests pin the
 * two behaviors the gate depends on: a 403 from the service **propagates** (so
 * `wrapWithPermissionGate` converts it to TOOL_PERMISSION_DENIED), while any
 * other failure is returned as a relayable `{ error }` tool result.
 */

const policyCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const policyList = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const logError = jest.fn();
jest.unstable_mockModule("../../../utils/logger.util.js", () => ({
  createLogger: () => ({
    error: logError,
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  }),
}));
jest.unstable_mockModule("../../../services/policy.service.js", () => ({
  PolicyService: { create: policyCreate, list: policyList },
}));

const grantShare = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../../services/grant.service.js", () => ({
  GrantService: { share: grantShare },
}));

const setMemberRoles = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const listMembers = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const removeMember = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const seatUsage = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../../services/seat.service.js", () => ({
  SeatService: { setMemberRoles, listMembers, removeMember, seatUsage },
}));
// #1156: the label lookup the change cards use.
jest.unstable_mockModule("../../../tools/control-plane-labels.util.js", () => ({
  ControlPlaneLabels: {
    users: async (ids: string[]) =>
      new Map(ids.map((id) => [id, `${id}@example.com`])),
    rolesBySlug: async (_org: string, slugs: string[]) =>
      new Map(slugs.map((s) => [s, { id: `role-${s}`, name: s }])),
    groups: async (_org: string, ids: string[]) =>
      new Map(ids.map((id) => [id, id])),
    resource: async (_org: string, _type: string, id: string) => ({
      label: id,
    }),
    principal: async (_ctx: unknown, type: string, id: string) => ({
      entity: type === "user" ? "member" : type,
      label: `${type}:${id}`,
    }),
    grant: async () => null,
    invitationEmail: async () => "alice@example.com",
  },
}));

const { PolicyCreateTool, PolicyListTool } =
  await import("../../../tools/rbac/policy.tool.js");
const { GrantShareTool, GrantRevokeTool } =
  await import("../../../tools/rbac/grant.tool.js");
const { RoleCreateTool, RoleUpdateTool } =
  await import("../../../tools/rbac/role.tool.js");
const { GroupCreateTool, GroupUpdateTool } =
  await import("../../../tools/rbac/group.tool.js");
const { PolicyUpdateTool } = await import("../../../tools/rbac/policy.tool.js");
const { MemberSetRolesTool, MemberListTool, MemberRemoveTool, SeatUsageTool } =
  await import("../../../tools/rbac/member.tool.js");
const { AGENT_AUDIT } = await import("../../../tools/rbac/rbac-tool.util.js");

const ctx: PermissionContext = {
  userId: "u-1",
  organizationId: "org-1",
  roles: [],
};

type Executable = { execute: (i: unknown, o: unknown) => Promise<unknown> };
const exec = (built: unknown, input: unknown) =>
  (built as Executable).execute(input, { toolCallId: "t", messages: [] });

const validStatements = [
  {
    effect: "allow" as const,
    verb: "read" as const,
    resourceType: "station" as const,
    resourceId: null,
    condition: null,
  },
];

describe("rbac_management tools (#629)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("policy_list routes to PolicyService.list and returns the policies", async () => {
    policyList.mockResolvedValue([{ id: "pol_1" }]);
    const r = await exec(new PolicyListTool().build(ctx), {});
    expect(policyList).toHaveBeenCalledWith(ctx);
    expect(r).toEqual({ policies: [{ id: "pol_1" }] });
  });

  it("policy_create routes to the service with the caller ctx + the agent audit stamp", async () => {
    policyCreate.mockResolvedValue({ id: "pol_9", name: "P" });
    const input = { name: "P", statements: validStatements };
    const r = await exec(new PolicyCreateTool().build(ctx, "portal-1"), input);
    // #641: the portal session reaches the service as provenance.
    expect(policyCreate).toHaveBeenCalledWith(ctx, input, {
      sourceIp: null,
      userAgent: "portal-agent",
      sourcePortalId: "portal-1",
    });
    // #1156: the standard mutation result, rendered as a card.
    expect(r).toEqual({
      success: true,
      operation: "created",
      entity: "policy",
      items: [{ entityId: "pol_9", label: "P" }],
      policy: { id: "pol_9", name: "P" },
    });
  });

  it("a 403 from the service PROPAGATES (so the gate surfaces the denial)", async () => {
    policyCreate.mockRejectedValue(
      new ApiError(403, ApiCode.PERMISSION_DENIED, "not allowed")
    );
    await expect(
      exec(new PolicyCreateTool().build(ctx, null), {
        name: "P",
        statements: validStatements,
      })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("a non-403 service error is returned as a relayable { error }", async () => {
    policyCreate.mockRejectedValue(
      new ApiError(404, ApiCode.POLICY_NOT_FOUND, "policy not found")
    );
    const r = await exec(new PolicyCreateTool().build(ctx, null), {
      name: "P",
      statements: validStatements,
    });
    // #847: with its code, so the agent can tell refusals apart.
    expect(r).toEqual({
      error: "policy not found",
      code: ApiCode.POLICY_NOT_FOUND,
    });
  });

  it("a 5xx is relayed generically with TOOL_EXECUTION_FAILED: its text and code stay on the server (#847, #1161)", async () => {
    policyCreate.mockRejectedValue(
      new ApiError(
        500,
        ApiCode.SEAT_LIMIT_EXCEEDED,
        "Unable to resolve the organization's seat entitlement"
      )
    );
    const r = await exec(new PolicyCreateTool().build(ctx, null), {
      name: "P",
      statements: validStatements,
    });
    expect(r).toEqual({
      error: "The access operation failed.",
      code: ApiCode.TOOL_EXECUTION_FAILED,
    });
    expect(JSON.stringify(r)).not.toContain("seat entitlement");
  });

  it("a non-ApiError failure never relays its text: generic message, TOOL_EXECUTION_FAILED (#1161)", async () => {
    policyCreate.mockRejectedValue(
      new Error(
        'Failed query: insert into "user_group" values ($1) returning "id"'
      )
    );
    const r = await exec(new PolicyCreateTool().build(ctx, null), {
      name: "P",
      statements: validStatements,
    });
    expect(r).toEqual({
      error: "The access operation failed.",
      code: ApiCode.TOOL_EXECUTION_FAILED,
    });
    expect(JSON.stringify(r)).not.toContain("insert into");
    // The original is logged, naming the tool that failed (#1161).
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "policy_create" }),
      expect.any(String)
    );
  });

  it("invalid input is returned as { error }, not a throw", async () => {
    const r = (await exec(new PolicyCreateTool().build(ctx, null), {
      name: "",
      statements: [],
    })) as { error?: string };
    expect(r.error).toBeDefined();
    expect(policyCreate).not.toHaveBeenCalled();
  });

  // #745: the tool inputs are the routes' strict contracts (updates extend
  // them with an id, which keeps strictness), so an extra key the model
  // invents is refused with a relayable error naming it, not dropped.
  it.each([
    [
      "policy_create",
      () => new PolicyCreateTool().build(ctx, null),
      { name: "P", statements: validStatements },
    ],
    [
      "policy_update",
      () => new PolicyUpdateTool().build(ctx),
      { id: "p_1", name: "P", statements: validStatements },
    ],
    [
      "role_create",
      () => new RoleCreateTool().build(ctx, null),
      { name: "R", policyIds: [] },
    ],
    [
      "role_update",
      () => new RoleUpdateTool().build(ctx),
      { id: "r_1", name: "R", policyIds: [] },
    ],
    [
      "group_create",
      () => new GroupCreateTool().build(ctx, null),
      { name: "G", policyIds: [] },
    ],
    [
      "group_update",
      () => new GroupUpdateTool().build(ctx),
      { id: "g_1", name: "G", policyIds: [] },
    ],
    [
      "grant_share",
      () => new GrantShareTool().build(ctx),
      {
        resourceType: "station",
        resourceId: "st_1",
        grantee: { type: "team" },
        access: "read",
      },
    ],
  ])("%s refuses an unknown key, naming it", async (_slug, make, input) => {
    const r = (await exec(make(), { ...input, color: "blue" })) as {
      error?: string;
    };
    expect(r.error).toMatch(/color/);
    expect(policyCreate).not.toHaveBeenCalled();
    expect(grantShare).not.toHaveBeenCalled();
  });

  it("grant_share routes to GrantService.share with the caller ctx", async () => {
    grantShare.mockResolvedValue({
      grant: {
        id: "g_1",
        principalType: "role",
        principalId: "sysrole:org-1:member",
        principalLabel: "The team",
      },
      replaced: null,
    });
    const input = {
      resourceType: "station" as const,
      resourceId: "st_1",
      grantee: { type: "team" as const },
      access: "read" as const,
    };
    const r = await exec(new GrantShareTool().build(ctx), input);
    expect(grantShare).toHaveBeenCalledWith(ctx, input, {
      sourceIp: null,
      userAgent: "portal-agent",
    });
    // #1156: a change card; a team share's target reads "the team", and the
    // grant stays for the agent.
    expect(r).toEqual({
      success: true,
      operation: "shared",
      entity: "station",
      items: [{ entityId: "st_1", label: "st_1", summary: { access: "read" } }],
      target: { entity: "the team" },
      replaced: null,
      grant: {
        id: "g_1",
        principalType: "role",
        principalId: "sysrole:org-1:member",
        principalLabel: "The team",
      },
    });
  });

  it.each([
    [{ type: "group" as const, groupId: "g-9" }, "g-9", "group"],
    [{ type: "role" as const, roleId: "r-9" }, "r-9", "role"],
  ])(
    "#845: a share with %j names the group or role on the card",
    async (grantee, principalId, entity) => {
      grantShare.mockResolvedValue({
        grant: {
          id: "g_2",
          principalType: entity,
          principalId,
          principalLabel: "Finance",
        },
        replaced: null,
      });
      const r = (await exec(new GrantShareTool().build(ctx), {
        resourceType: "curated_view",
        resourceId: "cv_1",
        grantee,
        access: "read",
      })) as { target: unknown };
      expect(r.target).toEqual({ entity, label: "Finance" });
    }
  );

  it("member_list routes to SeatService.listMembers and returns the roster", async () => {
    listMembers.mockResolvedValue([
      {
        userId: "u-2",
        email: "b@x.com",
        roles: ["member"],
        roleSlugs: ["member"],
      },
    ]);
    const r = await exec(new MemberListTool().build(ctx), {});
    expect(listMembers).toHaveBeenCalledWith(ctx);
    expect(r).toEqual({
      members: [
        {
          userId: "u-2",
          email: "b@x.com",
          roles: ["member"],
          roleSlugs: ["member"],
        },
      ],
    });
  });

  it("member_set_roles routes to SeatService.setMemberRoles by slug", async () => {
    setMemberRoles.mockResolvedValue({
      userId: "u-2",
      roles: ["member"],
      roleSlugs: ["member", "analyst"],
    });
    const r = await exec(new MemberSetRolesTool().build(ctx), {
      userId: "u-2",
      roleSlugs: ["member", "analyst"],
    });
    expect(setMemberRoles).toHaveBeenCalledWith(
      ctx,
      "u-2",
      ["member", "analyst"],
      { sourceIp: null, userAgent: "portal-agent" }
    );
    expect(r).toMatchObject({
      success: true,
      operation: "set",
      entity: "role",
      items: [
        { entityId: "role-member", label: "member" },
        { entityId: "role-analyst", label: "analyst" },
      ],
    });
  });

  // #847: the member_management roster tools.
  it("member_remove removes through SeatService with the agent audit stamp, and relays the last-owner refusal with its code", async () => {
    removeMember.mockResolvedValue(undefined);
    expect(
      await exec(new MemberRemoveTool().build(ctx), { userId: "u-2" })
    ).toEqual({
      success: true,
      operation: "deleted",
      entity: "member",
      items: [{ entityId: "u-2", label: "u-2@example.com" }],
    });
    expect(removeMember).toHaveBeenCalledWith(ctx, "u-2", AGENT_AUDIT);

    removeMember.mockRejectedValue(
      new ApiError(
        409,
        ApiCode.LAST_OWNER_REMOVAL,
        "Cannot remove the last owner"
      )
    );
    expect(
      await exec(new MemberRemoveTool().build(ctx), { userId: "u-1" })
    ).toEqual({
      error: "Cannot remove the last owner",
      code: ApiCode.LAST_OWNER_REMOVAL,
    });
  });

  it("seat_usage returns SeatService.seatUsage's used and max", async () => {
    seatUsage.mockResolvedValue({ used: 3, max: 5 });
    expect(await exec(new SeatUsageTool().build(ctx), {})).toEqual({
      used: 3,
      max: 5,
    });
    expect(seatUsage).toHaveBeenCalledWith(ctx);
  });
});

// #1173: the share and revoke tools tell the agent the undo is conditional:
// pass expectedAccess, and stop on GRANT_SHARE_CHANGED or an undo's
// GRANT_NOT_FOUND rather than retrying.
describe("share and revoke descriptions make the undo conditional (#1173)", () => {
  it("grant_share names expectedAccess, its refusal, and when to pass it", () => {
    const d = new GrantShareTool().description;
    expect(d).toContain("`expectedAccess`");
    expect(d).toContain("`GRANT_SHARE_CHANGED`");
    expect(d).toContain("only when undoing");
  });

  it("grant_revoke says an undo's GRANT_NOT_FOUND means the share changed", () => {
    const d = new GrantRevokeTool().description;
    expect(d).toContain("`GRANT_NOT_FOUND`");
    expect(d).toContain("changed");
  });
});
