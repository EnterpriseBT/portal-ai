import {
  OrganizationDeleteRequestSchema,
  OrganizationDeleteResponseSchema,
  OrganizationGetResponseSchema,
  OrganizationUpdateRequestSchema,
  OrganizationUpdateResponseSchema,
  MemberRolesSetRequestSchema,
} from "../../contracts/organization.contract.js";
import { OrganizationModelFactory } from "../../models/organization.model.js";
import { RESOURCE_PERMISSION_TYPES } from "../../models/permission.model.js";

// ── GET /organization response (#620) ────────────────────────────────

describe("OrganizationGetResponseSchema (#620)", () => {
  const organization = new OrganizationModelFactory()
    .create("user-1")
    .update({ name: "Acme", ownerUserId: "user-1", timezone: "UTC" })
    .parse();

  const capabilities = {
    "billing.manage": true,
    "org.delete": true,
    "org.write": true,
    "org.audit.read": true,
    "ai_model.write": true,
    "ai_credential.manage": true,
    "member.role.assign": true,
    "member.invite": true,
    "member.remove": true,
  };
  const base = {
    organization,
    roles: ["owner"],
    capabilities,
    role: "owner",
  };

  it("requires roles[] and capabilities alongside the organization", () => {
    expect(OrganizationGetResponseSchema.safeParse(base).success).toBe(true);
  });

  it("accepts multiple roles (multi-role principal)", () => {
    const result = OrganizationGetResponseSchema.safeParse({
      ...base,
      roles: ["admin", "member"],
      role: "admin",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a response missing roles[]", () => {
    const { roles: _omit, ...withoutRoles } = base;
    expect(OrganizationGetResponseSchema.safeParse(withoutRoles).success).toBe(
      false
    );
  });

  // #708 (spec case 2): each resourcePermissions entry carries `create`.
  it("accepts resourcePermissions entries carrying `create`", () => {
    const resourcePermissions = Object.fromEntries(
      RESOURCE_PERMISSION_TYPES.map((t) => [
        t,
        { read: true, write: true, delete: true, create: t !== "job" },
      ])
    );
    expect(
      OrganizationGetResponseSchema.safeParse({ ...base, resourcePermissions })
        .success
    ).toBe(true);
    expect(
      OrganizationGetResponseSchema.safeParse({
        ...base,
        resourcePermissions: {
          ...resourcePermissions,
          tag: { read: true, write: true, delete: true },
        },
      }).success
    ).toBe(false);
  });

  it("rejects a response missing capabilities", () => {
    const { capabilities: _omit, ...withoutCaps } = base;
    expect(OrganizationGetResponseSchema.safeParse(withoutCaps).success).toBe(
      false
    );
  });
});

// ── Delete request body ──────────────────────────────────────────────

describe("OrganizationDeleteRequestSchema", () => {
  it("should accept a non-empty confirmationName", () => {
    const result = OrganizationDeleteRequestSchema.safeParse({
      confirmationName: "Acme",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.confirmationName).toBe("Acme");
    }
  });

  it("should reject a missing confirmationName", () => {
    const result = OrganizationDeleteRequestSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("should reject an empty confirmationName", () => {
    const result = OrganizationDeleteRequestSchema.safeParse({
      confirmationName: "",
    });
    expect(result.success).toBe(false);
  });
});

// ── Delete response payload ──────────────────────────────────────────

describe("OrganizationDeleteResponseSchema", () => {
  it("should round-trip the deleted organization id", () => {
    const result = OrganizationDeleteResponseSchema.safeParse({ id: "org-1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe("org-1");
    }
  });

  it("should reject a payload without id", () => {
    const result = OrganizationDeleteResponseSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

// ── Set-the-set member roles request (#620, spec case 1) ─────────────

describe("MemberRolesSetRequestSchema (#620/#622)", () => {
  it("accepts a non-empty roleSlugs array (system + custom slugs)", () => {
    expect(
      MemberRolesSetRequestSchema.safeParse({
        roleSlugs: ["admin", "member", "analyst"],
      }).success
    ).toBe(true);
  });

  it("rejects an empty roleSlugs array (≥1-role guard at the edge)", () => {
    expect(
      MemberRolesSetRequestSchema.safeParse({ roleSlugs: [] }).success
    ).toBe(false);
  });

  it("rejects a missing roleSlugs field", () => {
    expect(MemberRolesSetRequestSchema.safeParse({}).success).toBe(false);
  });

  it("rejects an empty-string slug (per-element min length)", () => {
    expect(
      MemberRolesSetRequestSchema.safeParse({ roleSlugs: [""] }).success
    ).toBe(false);
  });

  it("does not gate slug validity at the schema — the service resolves it (#622)", () => {
    // Unlike the old enum, an arbitrary slug parses; whether it names a real
    // role is checked server-side against the org's roles.
    expect(
      MemberRolesSetRequestSchema.safeParse({ roleSlugs: ["anything"] }).success
    ).toBe(true);
  });
});

// ── PATCH /organization/:id request (#907) ───────────────────────────

describe("OrganizationUpdateRequestSchema (#907)", () => {
  it("accepts a name", () => {
    expect(
      OrganizationUpdateRequestSchema.safeParse({ name: "Acme" }).success
    ).toBe(true);
  });

  it("rejects an empty body as nothing to update (#1407)", () => {
    const result = OrganizationUpdateRequestSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Nothing to update");
  });

  // #1407: the org's time zone is editable.
  it.each([["America/New_York"], ["UTC"], ["Asia/Kolkata"]])(
    "accepts a time zone alone: %s",
    (timezone) => {
      expect(
        OrganizationUpdateRequestSchema.safeParse({ timezone }).success
      ).toBe(true);
    }
  );

  it.each([
    ["america/new_york", "America/New_York"],
    ["US/Pacific-New", "America/Los_Angeles"],
  ])("stores %p by its canonical name, %p", (timezone, canonical) => {
    const result = OrganizationUpdateRequestSchema.safeParse({ timezone });
    expect(result.success).toBe(true);
    expect(result.data?.timezone).toBe(canonical);
  });

  it("accepts a name and a time zone together", () => {
    expect(
      OrganizationUpdateRequestSchema.safeParse({
        name: "Acme",
        timezone: "Europe/London",
      }).success
    ).toBe(true);
  });

  it.each([["Mars/Olympus"], [""], ["EST5"]])(
    "rejects a zone that isn't one: %j",
    (timezone) => {
      const result = OrganizationUpdateRequestSchema.safeParse({ timezone });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        "Choose a time zone from the list"
      );
    }
  );

  // #1114: the default station is gone; the strict schema names the key.
  it.each([
    [{ defaultStationId: "st-1" }],
    [{ defaultStationId: null }],
    [{ name: "Acme", defaultStationId: "st-1" }],
  ])("rejects defaultStationId as an unknown key: %j", (body) => {
    const result = OrganizationUpdateRequestSchema.safeParse(body);
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.some(
        (i) =>
          i.code === "unrecognized_keys" &&
          (i as { keys?: string[] }).keys?.includes("defaultStationId")
      )
    ).toBe(true);
  });

  it("rejects an unknown key", () => {
    expect(
      OrganizationUpdateRequestSchema.safeParse({
        name: "Acme",
        locale: "en-GB",
      }).success
    ).toBe(false);
  });

  it("rejects a blank or whitespace name", () => {
    for (const name of ["", "   "]) {
      const result = OrganizationUpdateRequestSchema.safeParse({ name });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("Name is required");
    }
  });

  it("rejects a name over 120 characters", () => {
    expect(
      OrganizationUpdateRequestSchema.safeParse({ name: "a".repeat(121) })
        .success
    ).toBe(false);
    expect(
      OrganizationUpdateRequestSchema.safeParse({ name: "a".repeat(120) })
        .success
    ).toBe(true);
  });

  it("rejects a name with a line break", () => {
    for (const name of ["Acme\nCorp", "Acme\r\nCorp", "Acme\rCorp"]) {
      const result = OrganizationUpdateRequestSchema.safeParse({ name });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        "Name can't contain line breaks"
      );
    }
    // A tab is not a line break.
    expect(
      OrganizationUpdateRequestSchema.safeParse({ name: "Acme\tCorp" }).success
    ).toBe(true);
  });

  it("trims the name", () => {
    expect(OrganizationUpdateRequestSchema.parse({ name: "  Acme  " })).toEqual(
      { name: "Acme" }
    );
  });
});

describe("OrganizationUpdateResponseSchema (#907)", () => {
  it("wraps the updated organization", () => {
    const organization = new OrganizationModelFactory()
      .create("user-1")
      .update({ name: "Acme", ownerUserId: "user-1", timezone: "UTC" })
      .parse();
    expect(
      OrganizationUpdateResponseSchema.safeParse({ organization }).success
    ).toBe(true);
  });
});
