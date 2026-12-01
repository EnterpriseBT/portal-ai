import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { MutationToolResultSchema } from "@portalai/core/contracts";

import type { PermissionContext } from "../../services/permission.service.js";

/** #1156: member_management's writes (apart from member_invite) show a card. */

type Fn = (...args: unknown[]) => Promise<unknown>;
const removeMember = jest.fn<Fn>();
const revoke = jest.fn<Fn>();
jest.unstable_mockModule("../../services/seat.service.js", () => ({
  SeatService: { removeMember, revoke },
}));
const labels = { users: jest.fn<Fn>(), invitationEmail: jest.fn<Fn>() };
jest.unstable_mockModule("../../tools/control-plane-labels.util.js", () => ({
  ControlPlaneLabels: labels,
}));

const { MemberRemoveTool } = await import("../../tools/rbac/member.tool.js");
const { InvitationRevokeTool } =
  await import("../../tools/rbac/invitation.tool.js");

const ctx: PermissionContext = {
  userId: "u-1",
  organizationId: "org-1",
  roles: [],
};
type Executable = { execute: (i: unknown, o: unknown) => Promise<unknown> };
const exec = (built: unknown, input: unknown) =>
  (built as Executable).execute(input, { toolCallId: "t", messages: [] });

describe("member_management results (#1156)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("member_remove deletes the member, named before removal", async () => {
    labels.users.mockResolvedValue(new Map([["u-2", "bo@example.com"]]));
    removeMember.mockResolvedValue(undefined);
    const r = await exec(new MemberRemoveTool().build(ctx), { userId: "u-2" });
    expect(labels.users.mock.invocationCallOrder[0]).toBeLessThan(
      removeMember.mock.invocationCallOrder[0]
    );
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toEqual({
      success: true,
      operation: "deleted",
      entity: "member",
      items: [{ entityId: "u-2", label: "bo@example.com" }],
    });
  });

  it("invitation_revoke revokes the invitation, named by its email", async () => {
    revoke.mockResolvedValue(undefined);
    labels.invitationEmail.mockResolvedValue("new@example.com");
    const r = await exec(new InvitationRevokeTool().build(ctx), {
      invitationId: "inv-1",
    });
    expect(r).toEqual({
      success: true,
      operation: "revoked",
      entity: "invitation",
      items: [{ entityId: "inv-1", label: "new@example.com" }],
    });
  });
});
