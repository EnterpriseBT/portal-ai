import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { MutationToolResultSchema } from "@portalai/core/contracts";

import type { PermissionContext } from "../../services/permission.service.js";

/**
 * #1156: every rbac_management write returns the standard mutation result,
 * so the transcript shows a card. Services are mocked; the shapes are what
 * the card is built from.
 */

type Fn = (...args: unknown[]) => Promise<unknown>;
const policy = {
  create: jest.fn<Fn>(),
  update: jest.fn<Fn>(),
  remove: jest.fn<Fn>(),
};
const role = {
  create: jest.fn<Fn>(),
  update: jest.fn<Fn>(),
  remove: jest.fn<Fn>(),
};
const group = {
  create: jest.fn<Fn>(),
  update: jest.fn<Fn>(),
  remove: jest.fn<Fn>(),
};
jest.unstable_mockModule("../../services/policy.service.js", () => ({
  PolicyService: policy,
}));
jest.unstable_mockModule("../../services/role.service.js", () => ({
  RoleService: role,
}));
const groupSetMembers = jest.fn<Fn>();
const setGroupsForUser = jest.fn<Fn>();
jest.unstable_mockModule("../../services/group.service.js", () => ({
  GroupService: {
    ...group,
    setMembers: groupSetMembers,
    setGroupsForUser,
  },
}));
const setMemberRoles = jest.fn<Fn>();
jest.unstable_mockModule("../../services/seat.service.js", () => ({
  SeatService: { setMemberRoles },
}));
const grantShare = jest.fn<Fn>();
const grantRevoke = jest.fn<Fn>();
jest.unstable_mockModule("../../services/grant.service.js", () => ({
  GrantService: { share: grantShare, revoke: grantRevoke },
}));
const labels = {
  users: jest.fn<Fn>(),
  rolesBySlug: jest.fn<Fn>(),
  groups: jest.fn<Fn>(),
  resource: jest.fn<Fn>(),
  principal: jest.fn<Fn>(),
  grant: jest.fn<Fn>(),
};
jest.unstable_mockModule("../../tools/control-plane-labels.util.js", () => ({
  ControlPlaneLabels: labels,
}));

const { PolicyCreateTool, PolicyUpdateTool, PolicyDeleteTool } =
  await import("../../tools/rbac/policy.tool.js");
const { RoleCreateTool, RoleUpdateTool, RoleDeleteTool } =
  await import("../../tools/rbac/role.tool.js");
const {
  GroupCreateTool,
  GroupUpdateTool,
  GroupDeleteTool,
  GroupSetMembersTool,
} = await import("../../tools/rbac/group.tool.js");
const { MemberSetRolesTool, MemberSetGroupsTool } =
  await import("../../tools/rbac/member.tool.js");
const { GrantShareTool, GrantRevokeTool } =
  await import("../../tools/rbac/grant.tool.js");

const ctx: PermissionContext = {
  userId: "u-1",
  organizationId: "org-1",
  roles: [],
};

type Executable = { execute: (i: unknown, o: unknown) => Promise<unknown> };
const exec = (built: unknown, input: unknown) =>
  (built as Executable).execute(input, { toolCallId: "t", messages: [] });

const statements = [
  {
    effect: "allow" as const,
    verb: "read" as const,
    resourceType: "station" as const,
    resourceId: null,
    condition: null,
  },
];

function expectCard(
  result: unknown,
  card: { operation: string; entity: string; id: string; label: string }
) {
  const parsed = MutationToolResultSchema.safeParse(result);
  expect(parsed.success).toBe(true);
  expect(result).toMatchObject({
    success: true,
    operation: card.operation,
    entity: card.entity,
    items: [{ entityId: card.id, label: card.label }],
  });
  // Roles, policies and groups have no detail page: no ref, so no link.
  expect(
    (result as { items: { ref?: unknown }[] }).items[0].ref
  ).toBeUndefined();
}

type ToolClass = new () => { build: (...args: never[]) => unknown };
type Svc = typeof policy;

async function expectCrudCards(
  entity: string,
  [Create, Update, Delete]: [ToolClass, ToolClass, ToolClass],
  svc: Svc,
  body: Record<string, unknown>
) {
  svc.create.mockResolvedValue({ id: `${entity}-1`, name: "Readers" });
  svc.update.mockResolvedValue({ id: `${entity}-1`, name: "Readers 2" });
  svc.remove.mockResolvedValue({ id: `${entity}-1`, name: "Readers 2" });
  const build = (T: ToolClass, ...args: unknown[]) =>
    (new T().build as (...a: unknown[]) => unknown)(...args);

  // The saved object stays in the result for the agent's next call: a
  // role's slug feeds member_set_roles (#1156 code review).
  expect(await exec(build(Create, ctx, null), body)).toMatchObject({
    [entity]: { id: `${entity}-1`, name: "Readers" },
  });
  expect(
    await exec(build(Update, ctx), { id: `${entity}-1`, ...body })
  ).toMatchObject({ [entity]: { id: `${entity}-1`, name: "Readers 2" } });
  expect(await exec(build(Delete, ctx), { id: `${entity}-1` })).toMatchObject({
    id: `${entity}-1`,
  });
  expectCard(await exec(build(Create, ctx, null), body), {
    operation: "created",
    entity,
    id: `${entity}-1`,
    label: "Readers",
  });
  expectCard(await exec(build(Update, ctx), { id: `${entity}-1`, ...body }), {
    operation: "updated",
    entity,
    id: `${entity}-1`,
    label: "Readers 2",
  });
  expectCard(await exec(build(Delete, ctx), { id: `${entity}-1` }), {
    operation: "deleted",
    entity,
    id: `${entity}-1`,
    label: "Readers 2",
  });
}

describe("rbac_management create/update/delete results (#1156)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("policy create, update and delete each return a card", async () => {
    await expectCrudCards(
      "policy",
      [PolicyCreateTool, PolicyUpdateTool, PolicyDeleteTool],
      policy,
      { name: "Readers", statements }
    );
  });

  it("role create, update and delete each return a card", async () => {
    await expectCrudCards(
      "role",
      [RoleCreateTool, RoleUpdateTool, RoleDeleteTool],
      role,
      { name: "Readers", policyIds: ["pol-1"] }
    );
  });

  it("group create, update and delete each return a card", async () => {
    await expectCrudCards(
      "group",
      [GroupCreateTool, GroupUpdateTool, GroupDeleteTool],
      group,
      { name: "Readers", policyIds: ["pol-1"] }
    );
  });
});

describe("rbac_management relationship results (#1156)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    labels.users.mockResolvedValue(
      new Map([
        ["u-2", "bo@example.com"],
        ["u-3", "cy@example.com"],
      ])
    );
  });

  it("group_set_members sets the group's members, the group as target", async () => {
    groupSetMembers.mockResolvedValue({ id: "g-1", name: "Analysts" });
    const r = await exec(new GroupSetMembersTool().build(ctx), {
      id: "g-1",
      userIds: ["u-2", "u-3"],
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toEqual({
      success: true,
      operation: "set",
      entity: "member",
      items: [
        { entityId: "u-2", label: "bo@example.com" },
        { entityId: "u-3", label: "cy@example.com" },
      ],
      target: { entity: "group", label: "Analysts" },
      group: { id: "g-1", name: "Analysts" },
    });
  });

  it("lists a repeated id once on each set card", async () => {
    groupSetMembers.mockResolvedValue({ id: "g-1", name: "Analysts" });
    const members = (await exec(new GroupSetMembersTool().build(ctx), {
      id: "g-1",
      userIds: ["u-2", "u-2", "u-3"],
    })) as { items: { entityId: string }[] };
    expect(members.items.map((i) => i.entityId)).toEqual(["u-2", "u-3"]);

    setMemberRoles.mockResolvedValue({ roleSlugs: ["member", "member"] });
    labels.rolesBySlug.mockResolvedValue(
      new Map([["member", { id: "r-m", name: "member" }]])
    );
    const roles = (await exec(new MemberSetRolesTool().build(ctx), {
      userId: "u-2",
      roleSlugs: ["member", "member"],
    })) as { items: { entityId: string }[] };
    expect(roles.items).toHaveLength(1);

    setGroupsForUser.mockResolvedValue({ groupIds: ["g-1", "g-1"] });
    labels.groups.mockResolvedValue(new Map([["g-1", "Analysts"]]));
    const groups = (await exec(new MemberSetGroupsTool().build(ctx), {
      userId: "u-2",
      groupIds: ["g-1", "g-1"],
    })) as { items: { entityId: string }[] };
    expect(groups.items).toHaveLength(1);
  });

  it("member_set_roles sets the member's roles, the member as target", async () => {
    setMemberRoles.mockResolvedValue({
      roles: [],
      roleSlugs: ["member", "analyst"],
    });
    labels.rolesBySlug.mockResolvedValue(
      new Map([
        ["member", { id: "r-m", name: "Member" }],
        ["analyst", { id: "r-a", name: "Analyst" }],
      ])
    );
    const r = await exec(new MemberSetRolesTool().build(ctx), {
      userId: "u-2",
      roleSlugs: ["member", "analyst"],
    });
    expect(r).toEqual({
      success: true,
      operation: "set",
      entity: "role",
      items: [
        { entityId: "r-m", label: "Member" },
        { entityId: "r-a", label: "Analyst" },
      ],
      target: { entity: "member", label: "bo@example.com" },
    });
  });

  it("member_set_groups sets the member's groups", async () => {
    setGroupsForUser.mockResolvedValue({ userId: "u-2", groupIds: ["g-1"] });
    labels.groups.mockResolvedValue(new Map([["g-1", "Analysts"]]));
    const r = await exec(new MemberSetGroupsTool().build(ctx), {
      userId: "u-2",
      groupIds: ["g-1"],
    });
    expect(r).toEqual({
      success: true,
      operation: "set",
      entity: "group",
      items: [{ entityId: "g-1", label: "Analysts" }],
      target: { entity: "member", label: "bo@example.com" },
    });
  });

  it("grant_share shares the resource with the principal, linking a station", async () => {
    grantShare.mockResolvedValue({
      grant: {
        id: "gr-1",
        principalType: "user",
        principalId: "u-2",
        principalLabel: "bo@example.com",
        access: "read",
      },
      replaced: null,
    });
    labels.resource.mockResolvedValue({
      label: "Sales",
      ref: { type: "station", id: "s-1" },
    });
    const r = await exec(new GrantShareTool().build(ctx), {
      resourceType: "station",
      resourceId: "s-1",
      grantee: { type: "user", userId: "u-2" },
      access: "read",
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toEqual({
      success: true,
      operation: "shared",
      entity: "station",
      items: [
        {
          entityId: "s-1",
          label: "Sales",
          ref: { type: "station", id: "s-1" },
          summary: { access: "read" },
        },
      ],
      target: { entity: "member", label: "bo@example.com" },
      // The grant stays for the agent: its id feeds grant_revoke.
      grant: {
        id: "gr-1",
        principalType: "user",
        principalId: "u-2",
        principalLabel: "bo@example.com",
        access: "read",
      },
      // #1161: nothing was replaced, so an undo is a revoke.
      replaced: null,
    });
  });

  it("grant_share over an earlier share says what it replaced, on the card and for an undo (#1161)", async () => {
    grantShare.mockResolvedValue({
      grant: {
        id: "gr-3",
        principalType: "user",
        principalId: "u-2",
        principalLabel: "bo@example.com",
        access: "read-write",
      },
      replaced: { access: "read" },
    });
    labels.resource.mockResolvedValue({
      label: "Sales",
      ref: { type: "station", id: "s-1" },
    });
    const r = await exec(new GrantShareTool().build(ctx), {
      resourceType: "station",
      resourceId: "s-1",
      grantee: { type: "user", userId: "u-2" },
      access: "read-write",
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({
      operation: "shared",
      items: [
        {
          entityId: "s-1",
          summary: { access: "read-write", previously: "read" },
        },
      ],
      replaced: { access: "read" },
    });
  });

  it("grant_share with the team names it 'the team', as a revoke does", async () => {
    grantShare.mockResolvedValue({
      grant: {
        id: "gr-2",
        principalType: "role",
        principalId: "sysrole:org-1:member",
        principalLabel: "The team",
        access: "read",
      },
      replaced: null,
    });
    labels.resource.mockResolvedValue({
      label: "Sales",
      ref: { type: "station", id: "s-1" },
    });
    const r = await exec(new GrantShareTool().build(ctx), {
      resourceType: "station",
      resourceId: "s-1",
      grantee: { type: "team" },
      access: "read",
    });
    expect(r).toMatchObject({ target: { entity: "the team" } });
    expect((r as { target: { label?: string } }).target.label).toBeUndefined();
  });

  it("grant_revoke revokes the share, read before it's removed", async () => {
    labels.grant.mockResolvedValue({
      principalType: "user",
      principalId: "u-2",
      resourceType: "curated_view",
      resourceId: "v-1",
    });
    labels.resource.mockResolvedValue({
      label: "Top customers",
      ref: { type: "curated_view", id: "v-1" },
    });
    labels.principal.mockResolvedValue({
      entity: "member",
      label: "bo@example.com",
    });
    grantRevoke.mockResolvedValue({ id: "gr-1" });
    const r = await exec(new GrantRevokeTool().build(ctx), { grantId: "gr-1" });
    expect(labels.grant.mock.invocationCallOrder[0]).toBeLessThan(
      grantRevoke.mock.invocationCallOrder[0]
    );
    expect(r).toEqual({
      success: true,
      operation: "revoked",
      entity: "curated view",
      items: [
        {
          entityId: "v-1",
          label: "Top customers",
          ref: { type: "curated_view", id: "v-1" },
        },
      ],
      target: { entity: "member", label: "bo@example.com" },
    });
  });
});
