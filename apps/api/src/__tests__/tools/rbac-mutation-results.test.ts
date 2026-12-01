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
jest.unstable_mockModule("../../services/group.service.js", () => ({
  GroupService: group,
}));

const { PolicyCreateTool, PolicyUpdateTool, PolicyDeleteTool } =
  await import("../../tools/rbac/policy.tool.js");
const { RoleCreateTool, RoleUpdateTool, RoleDeleteTool } =
  await import("../../tools/rbac/role.tool.js");
const { GroupCreateTool, GroupUpdateTool, GroupDeleteTool } =
  await import("../../tools/rbac/group.tool.js");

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
