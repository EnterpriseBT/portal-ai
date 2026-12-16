import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import type { PermissionContext } from "../../../services/permission.service.js";

jest.unstable_mockModule("../../../utils/logger.util.js", () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
  errorSummary: (e: unknown) => String(e),
}));

const search = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../../services/share-grantee.service.js", () => ({
  ShareGranteeService: { search },
}));

const { ShareGranteeSearchTool } =
  await import("../../../tools/rbac/share-grantee.tool.js");

const ctx: PermissionContext = {
  userId: "u-1",
  organizationId: "org-1",
  roles: [],
};
type Executable = { execute: (i: unknown, o: unknown) => Promise<unknown> };
const exec = (input: unknown) =>
  (new ShareGranteeSearchTool().build(ctx) as unknown as Executable).execute(
    input,
    { toolCallId: "t", messages: [] }
  );

describe("share_grantee_search (#845)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("searches as the caller and returns the options", async () => {
    const options = [
      { grantee: { type: "group", groupId: "g-1" }, label: "Finance analysts" },
    ];
    search.mockResolvedValue(options);
    const r = await exec({ query: "finance" });
    expect(search).toHaveBeenCalledWith(ctx, "finance", 20);
    expect(r).toEqual({ options });
  });

  it("passes a limit through", async () => {
    search.mockResolvedValue([]);
    await exec({ query: "", limit: 5 });
    expect(search).toHaveBeenCalledWith(ctx, "", 5);
  });

  it.each([
    [{ query: "x".repeat(121) }, /120/],
    [{ query: "a", limit: 51 }, /50/],
    [{ query: "a", extra: 1 }, /extra/],
  ])("refuses %j", async (input, field) => {
    const r = (await exec(input)) as { error?: string };
    expect(r.error).toMatch(field);
    expect(search).not.toHaveBeenCalled();
  });

  it("says how to use what it finds", () => {
    const tool = new ShareGranteeSearchTool();
    expect(tool.description).toMatch(/grant_share/);
    expect(tool.description).toMatch(/curated_view_share/);
  });
});
