import { describe, it, expect } from "@jest/globals";
import {
  ShareGrantRequestSchema,
  GrantViewSchema,
  GrantListResponseSchema,
  ShareGrantResponseSchema,
  GrantShareChangedDetailsSchema,
  ShareGranteeSearchRequestQuerySchema,
  ShareGranteeSearchResponseSchema,
} from "../../contracts/grant.contract.js";

describe("ShareGrantRequestSchema (#621)", () => {
  it("accepts a user grantee at read", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        resourceType: "station",
        resourceId: "st-1",
        grantee: { type: "user", userId: "u-2" },
        access: "read",
      }).success
    ).toBe(true);
  });

  it("accepts a team grantee at read-write", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        resourceType: "pin",
        resourceId: "p-1",
        grantee: { type: "team" },
        access: "read-write",
      }).success
    ).toBe(true);
  });

  it("rejects an unknown access level", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        resourceType: "station",
        resourceId: "st-1",
        grantee: { type: "user", userId: "u-2" },
        access: "admin",
      }).success
    ).toBe(false);
  });

  it("rejects a non-shareable resource type", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        resourceType: "entity",
        resourceId: "e-1",
        grantee: { type: "team" },
        access: "read",
      }).success
    ).toBe(false);
  });

  it("rejects a user grantee missing userId", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        resourceType: "station",
        resourceId: "st-1",
        grantee: { type: "user" },
        access: "read",
      }).success
    ).toBe(false);
  });
});

describe("GrantView / GrantListResponse (#621)", () => {
  const view = {
    id: "g-1",
    principalType: "user" as const,
    principalId: "u-2",
    principalLabel: "a@b.com",
    access: "read-write" as const,
  };

  it("GrantView round-trips", () => {
    expect(GrantViewSchema.safeParse(view).success).toBe(true);
  });

  it("GrantView rejects a bad access", () => {
    expect(
      GrantViewSchema.safeParse({ ...view, access: "owner" }).success
    ).toBe(false);
  });

  it("GrantListResponse wraps a grants array", () => {
    expect(GrantListResponseSchema.safeParse({ grants: [view] }).success).toBe(
      true
    );
  });
});

describe("ShareGrantResponse (#1161)", () => {
  const grant = {
    id: "g-1",
    principalType: "user",
    principalId: "u-1",
    principalLabel: "sam@example.com",
    access: "read-write",
  };

  it("carries what the share replaced, or null", () => {
    expect(
      ShareGrantResponseSchema.safeParse({ grant, replaced: null }).success
    ).toBe(true);
    expect(
      ShareGrantResponseSchema.safeParse({
        grant,
        replaced: { access: "read" },
      }).success
    ).toBe(true);
  });

  it("requires replaced, so a caller can't confuse 'nothing replaced' with 'unknown'", () => {
    expect(ShareGrantResponseSchema.safeParse({ grant }).success).toBe(false);
    expect(
      ShareGrantResponseSchema.safeParse({
        grant,
        replaced: { access: "admin" },
      }).success
    ).toBe(false);
  });
});

// #1173: a conditional share names the access it expects the principal to hold
// now; a mismatch is a 409 whose details say what it is.
describe("ShareGrantRequestSchema expectedAccess (#1173)", () => {
  const base = {
    resourceType: "station",
    resourceId: "st-1",
    grantee: { type: "user", userId: "u-2" },
    access: "read",
  };

  it("is optional", () => {
    expect(ShareGrantRequestSchema.safeParse(base).success).toBe(true);
  });

  it("accepts read, read-write and none, and nothing else", () => {
    for (const expectedAccess of ["read", "read-write", "none"]) {
      expect(
        ShareGrantRequestSchema.safeParse({ ...base, expectedAccess }).success
      ).toBe(true);
    }
    expect(
      ShareGrantRequestSchema.safeParse({ ...base, expectedAccess: "admin" })
        .success
    ).toBe(false);
  });

  // The agent reads the field's description from the tool's input schema
  // (grant_share's input is this schema), so it says when to send it.
  it("tells the agent to send it only when undoing", () => {
    expect(ShareGrantRequestSchema.shape.expectedAccess.description).toMatch(
      /^Only when undoing:/
    );
  });

  it("stays strict: an unknown key is refused", () => {
    expect(
      ShareGrantRequestSchema.safeParse({ ...base, expected: "read" }).success
    ).toBe(false);
  });

  it("GrantShareChangedDetails carries the current access, none included", () => {
    expect(
      GrantShareChangedDetailsSchema.safeParse({ currentAccess: "none" })
        .success
    ).toBe(true);
    expect(GrantShareChangedDetailsSchema.safeParse({}).success).toBe(false);
  });
});

describe("group and role grantees (#845)", () => {
  const base = {
    resourceType: "station" as const,
    resourceId: "st-1",
    access: "read" as const,
  };

  it("accepts a group grantee and a role grantee", () => {
    for (const grantee of [
      { type: "group", groupId: "g-1" },
      { type: "role", roleId: "r-1" },
    ]) {
      const parsed = ShareGrantRequestSchema.safeParse({ ...base, grantee });
      expect(parsed.success).toBe(true);
    }
  });

  it("refuses a group or role grantee with a missing or empty id", () => {
    for (const grantee of [
      { type: "group" },
      { type: "group", groupId: "" },
      { type: "role" },
      { type: "role", roleId: "" },
    ]) {
      expect(
        ShareGrantRequestSchema.safeParse({ ...base, grantee }).success
      ).toBe(false);
    }
  });

  it("refuses a grantee with an unknown key (adversarial walk)", () => {
    for (const grantee of [
      { type: "user", userId: "u-1", extra: 1 },
      { type: "team", extra: 1 },
      { type: "group", groupId: "g-1", extra: 1 },
      { type: "role", roleId: "r-1", extra: 1 },
    ]) {
      expect(
        ShareGrantRequestSchema.safeParse({ ...base, grantee }).success
      ).toBe(false);
    }
  });

  it("refuses an unknown grantee type", () => {
    expect(
      ShareGrantRequestSchema.safeParse({
        ...base,
        grantee: { type: "everyone" },
      }).success
    ).toBe(false);
  });
});

describe("share grantee search (#845)", () => {
  it("defaults q to empty and limit to 20, and coerces a query-string limit", () => {
    expect(ShareGranteeSearchRequestQuerySchema.parse({})).toEqual({
      q: "",
      limit: 20,
    });
    expect(
      ShareGranteeSearchRequestQuerySchema.parse({ q: "fin", limit: "5" })
    ).toEqual({ q: "fin", limit: 5 });
  });

  it("bounds limit to 1–50 and q to 120 characters", () => {
    for (const bad of [
      { limit: "0" },
      { limit: "51" },
      { limit: "abc" },
      { q: "x".repeat(121) },
    ]) {
      expect(ShareGranteeSearchRequestQuerySchema.safeParse(bad).success).toBe(
        false
      );
    }
  });

  it("each option carries a grantee and a label", () => {
    expect(
      ShareGranteeSearchResponseSchema.safeParse({
        options: [
          { grantee: { type: "team" }, label: "The team" },
          { grantee: { type: "group", groupId: "g" }, label: "Finance" },
        ],
      }).success
    ).toBe(true);
    expect(
      ShareGranteeSearchResponseSchema.safeParse({
        options: [{ grantee: { type: "group" }, label: "x" }],
      }).success
    ).toBe(false);
  });
});
