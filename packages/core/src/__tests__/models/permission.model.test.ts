import { describe, it, expect } from "@jest/globals";
import {
  PermissionStatementSchema,
  PermissionStatementModelFactory,
  PolicySchema,
  PolicyModelFactory,
  PolicyAttachmentModelFactory,
  RoleModelFactory,
  CALLER_CAPABILITY_ACTIONS,
  CapabilityMapSchema,
  PermissionGrantSchema,
  PermissionGrantModelFactory,
  SHAREABLE_RESOURCE_TYPES,
  PUBLISHABLE_RESOURCE_TYPES,
  PERSONAL_RESOURCE_TYPES,
  DATA_RESOURCE_TYPES,
  POLICY_PRINCIPAL_TYPES,
  GroupSchema,
  GroupModelFactory,
  UserGroupSchema,
  UserGroupModelFactory,
  PERMISSION_VERBS,
  PERMISSION_RESOURCE_TYPES,
  NAV_PAGE_IDS,
  MEMBER_VIEW_PAGE_IDS,
  RESOURCE_PERMISSION_TYPES,
  PagePermissionMapSchema,
  ResourcePermissionMapSchema,
  RESOURCE_CAPABILITIES,
  verbsForResource,
  defaultVerbForResource,
  resourceAllowsInstanceScope,
  resourceAllowsOwnership,
  isVerbValidForResource,
  validateStatement,
  validateStatements,
  PART_OWNERS,
  PART_TYPES,
  PERMISSION_CONDITIONS,
  OBJECT_CONTAINERS,
  isContainedType,
  OWNERSHIPLESS_RESOURCE_TYPES,
} from "../../models/permission.model.js";
import { highestRole } from "../../models/organization-user.model.js";

// ── Tests (spec cases 1–2) ───────────────────────────────────────────

describe("PermissionStatementSchema (spec case 1)", () => {
  const base = {
    id: "stmt-1",
    created: 1,
    createdBy: "user-1",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    organizationId: "org-1",
    policyId: "pol-1",
    effect: "allow" as const,
    verb: "read" as const,
    resourceType: "station" as const,
    resourceId: null,
    condition: null,
  };

  it("parses an allow class statement", () => {
    const parsed = new PermissionStatementModelFactory()
      .create("user-1")
      .update(base)
      .parse();
    expect(parsed.effect).toBe("allow");
    expect(parsed.verb).toBe("read");
    expect(parsed.resourceType).toBe("station");
    expect(parsed.resourceId).toBeNull();
    expect(parsed.condition).toBeNull();
    expect(parsed.createdBy).toBe("user-1");
  });

  it("parses a deny instance statement with an ownership condition", () => {
    const parsed = new PermissionStatementModelFactory()
      .create("user-1")
      .update({
        ...base,
        effect: "deny",
        verb: "write",
        resourceId: "station-42",
        condition: "created_by_caller",
      })
      .parse();
    expect(parsed.effect).toBe("deny");
    expect(parsed.resourceId).toBe("station-42");
    expect(parsed.condition).toBe("created_by_caller");
  });

  it("rejects an unknown effect / verb / resourceType / condition", () => {
    for (const bad of [
      { effect: "maybe" },
      { verb: "frobnicate" },
      { resourceType: "spaceship" },
      { condition: "when_full_moon" },
    ]) {
      expect(
        PermissionStatementSchema.safeParse({ ...base, ...bad }).success
      ).toBe(false);
    }
  });

  it("accepts the `*` wildcards (FullAccess)", () => {
    expect(
      PermissionStatementSchema.safeParse({
        ...base,
        verb: "*",
        resourceType: "*",
      }).success
    ).toBe(true);
  });
});

describe("Policy / Role / PolicyAttachment (spec case 2)", () => {
  it("Policy round-trips (kind + nullable description)", () => {
    const parsed = new PolicyModelFactory()
      .create("system")
      .update({
        organizationId: "org-1",
        name: "FullAccess",
        kind: "system",
        description: null,
      })
      .parse();
    expect(parsed.name).toBe("FullAccess");
    expect(parsed.kind).toBe("system");
    expect(parsed.description).toBeNull();
    expect(PolicySchema.safeParse(parsed).success).toBe(true);
  });

  it("Policy rejects an unknown kind", () => {
    expect(
      PolicySchema.safeParse({
        id: "p",
        created: 1,
        createdBy: "u",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId: "org-1",
        name: "X",
        kind: "root",
        description: null,
      }).success
    ).toBe(false);
  });

  it("Role round-trips", () => {
    const parsed = new RoleModelFactory()
      .create("system")
      .update({
        organizationId: "org-1",
        name: "admin",
        slug: "admin",
        kind: "system",
      })
      .parse();
    expect(parsed.name).toBe("admin");
    expect(parsed.slug).toBe("admin");
    expect(parsed.kind).toBe("system");
  });

  it("PolicyAttachment round-trips a role principal", () => {
    const parsed = new PolicyAttachmentModelFactory()
      .create("system")
      .update({
        organizationId: "org-1",
        policyId: "pol-1",
        principalType: "role",
        principalId: "role-1",
      })
      .parse();
    expect(parsed.principalType).toBe("role");
    expect(parsed.principalId).toBe("role-1");
  });
});

// ── Caller capability map (#620, spec case 2) ────────────────────────

describe("CapabilityMapSchema (#620)", () => {
  const fullMap = Object.fromEntries(
    CALLER_CAPABILITY_ACTIONS.map((a) => [a, true])
  );

  it("accepts a map keyed by every caller-capability action", () => {
    const result = CapabilityMapSchema.safeParse(fullMap);
    expect(result.success).toBe(true);
  });

  it("is exhaustive — a partial map is rejected (the server always returns all keys)", () => {
    const result = CapabilityMapSchema.safeParse({ "billing.manage": false });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown action key", () => {
    const result = CapabilityMapSchema.safeParse({
      ...fullMap,
      "not.a.capability": true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a non-boolean value", () => {
    const result = CapabilityMapSchema.safeParse({
      ...fullMap,
      "org.delete": "yes",
    });
    expect(result.success).toBe(false);
  });

  it("exposes the app-level actions the FE gates on, and no object-level ones", () => {
    expect(CALLER_CAPABILITY_ACTIONS).toContain("billing.manage");
    expect(CALLER_CAPABILITY_ACTIONS).toContain("member.role.assign");
    // Object-level (resource.*) gates stay per-object (#621), never in this map.
    expect(
      CALLER_CAPABILITY_ACTIONS.some((a) => a.startsWith("resource."))
    ).toBe(false);
  });
});

// ── highestRole (#620 transitional derivation) ───────────────────────

describe("highestRole (#620)", () => {
  it("ranks owner > admin > member", () => {
    expect(highestRole(["member", "owner", "admin"])).toBe("owner");
    expect(highestRole(["member", "admin"])).toBe("admin");
    expect(highestRole(["member"])).toBe("member");
  });

  it("defaults to member for an empty role set", () => {
    expect(highestRole([])).toBe("member");
  });
});

// ── PermissionGrant (#621) ───────────────────────────────────────────

describe("PermissionGrantSchema (#621)", () => {
  const base = new PermissionGrantModelFactory()
    .create("user-1")
    .update({
      organizationId: "org-1",
      principalType: "user",
      principalId: "u-2",
      effect: "allow",
      verb: "read",
      resourceType: "station",
      resourceId: "st-1",
      condition: null,
    })
    .parse();

  it("round-trips a principal-bearing grant", () => {
    const r = PermissionGrantSchema.safeParse(base);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.principalType).toBe("user");
      expect(r.data.verb).toBe("read");
      expect(r.data.resourceId).toBe("st-1");
    }
  });

  it("accepts a role principal (team share) + a deny effect", () => {
    expect(
      PermissionGrantSchema.safeParse({
        ...base,
        principalType: "role",
        principalId: "sysrole:org-1:member",
        effect: "deny",
        verb: "write",
      }).success
    ).toBe(true);
  });

  it("accepts a group principal (#622)", () => {
    expect(
      PermissionGrantSchema.safeParse({
        ...base,
        principalType: "group",
        principalId: "grp-1",
      }).success
    ).toBe(true);
  });

  it("rejects an unknown principalType", () => {
    expect(
      PermissionGrantSchema.safeParse({ ...base, principalType: "team" })
        .success
    ).toBe(false);
  });

  it("rejects an unknown verb", () => {
    expect(
      PermissionGrantSchema.safeParse({ ...base, verb: "frobnicate" }).success
    ).toBe(false);
  });

  it("SHAREABLE_RESOURCE_TYPES is station + pin + curated_view (#599)", () => {
    expect([...SHAREABLE_RESOURCE_TYPES]).toEqual([
      "station",
      "pin",
      "curated_view",
    ]);
  });
});

// ── Group + UserGroup (#622 slice 1) ─────────────────────────────────

describe("Group / UserGroup schemas (#622)", () => {
  it("POLICY_PRINCIPAL_TYPES includes group", () => {
    expect([...POLICY_PRINCIPAL_TYPES]).toEqual(["user", "role", "group"]);
  });

  it("GroupModelFactory produces a valid group with a nullable description", () => {
    const g = new GroupModelFactory()
      .create("user-1")
      .update({ organizationId: "org-1", name: "Analysts", description: null });
    const r = GroupSchema.safeParse(g.toJSON());
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.name).toBe("Analysts");
      expect(r.data.description).toBeNull();
    }
  });

  it("GroupSchema rejects an empty name", () => {
    const g = new GroupModelFactory()
      .create("user-1")
      .update({ organizationId: "org-1", name: "", description: null });
    expect(GroupSchema.safeParse(g.toJSON()).success).toBe(false);
  });

  it("UserGroupModelFactory round-trips a membership edge", () => {
    const m = new UserGroupModelFactory().create("user-1").update({
      organizationId: "org-1",
      userId: "user-2",
      groupId: "grp-1",
    });
    const r = UserGroupSchema.safeParse(m.toJSON());
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.userId).toBe("user-2");
      expect(r.data.groupId).toBe("grp-1");
    }
  });
});

// ── Page + object permission surfaces (#630) ─────────────────────────

describe("permission vocabulary (#630)", () => {
  it("adds the `view` verb without dropping the existing ones", () => {
    expect(PERMISSION_VERBS).toContain("view");
    for (const v of [
      "read",
      "write",
      "delete",
      "share",
      "manage",
      "invite",
      "*",
    ])
      expect(PERMISSION_VERBS).toContain(v);
  });

  it("adds the six plumbing/page resource types", () => {
    for (const t of [
      "entity_group",
      "tag",
      "column_definition",
      "job",
      "toolpack",
      "page",
    ])
      expect(PERMISSION_RESOURCE_TYPES).toContain(t);
  });

  it("a `view page:<id>` statement parses (verb + type are valid together)", () => {
    expect(
      PermissionStatementSchema.safeParse({
        id: "s",
        created: 1,
        createdBy: "u",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId: "org-1",
        policyId: "pol-1",
        effect: "allow",
        verb: "view",
        resourceType: "page",
        resourceId: "connectors",
        condition: null,
      }).success
    ).toBe(true);
  });

  it("NAV_PAGE_IDS is one id per page (no per-tab ids) and omits Dashboard", () => {
    expect(NAV_PAGE_IDS).toContain("connectors");
    // Tabs are gated by object read, not page ids — connector_catalog is gone.
    expect(NAV_PAGE_IDS).not.toContain("connector_catalog");
    expect(NAV_PAGE_IDS).not.toContain("dashboard");
  });

  it("MEMBER_VIEW_PAGE_IDS is exactly the member pages (Decision A)", () => {
    expect([...MEMBER_VIEW_PAGE_IDS].sort()).toEqual([
      "jobs",
      "pinned",
      "stations",
      "views",
    ]);
    // Admin pages carry no member grant.
    expect([...MEMBER_VIEW_PAGE_IDS]).not.toContain("connectors");
  });
});

describe("PagePermissionMapSchema (#630)", () => {
  const full = Object.fromEntries(NAV_PAGE_IDS.map((id) => [id, true]));

  it("accepts a map keyed by every nav page id", () => {
    expect(PagePermissionMapSchema.safeParse(full).success).toBe(true);
  });

  it("is exhaustive — a partial map is rejected", () => {
    expect(PagePermissionMapSchema.safeParse({ stations: true }).success).toBe(
      false
    );
  });

  it("rejects an unknown page id", () => {
    expect(
      PagePermissionMapSchema.safeParse({ ...full, settings: true }).success
    ).toBe(false);
  });
});

describe("ResourcePermissionMapSchema (#630)", () => {
  const rwx = { read: true, write: false, delete: false, create: false };
  const full = Object.fromEntries(
    RESOURCE_PERMISSION_TYPES.map((t) => [t, rwx])
  );

  it("covers the data + plumbing object types, not page/billing/org", () => {
    expect(RESOURCE_PERMISSION_TYPES).toContain("connector_instance");
    expect(RESOURCE_PERMISSION_TYPES).toContain("connector_definition");
    expect(RESOURCE_PERMISSION_TYPES).toContain("toolpack");
    for (const excluded of ["page", "billing", "org", "member", "audit", "*"])
      expect(RESOURCE_PERMISSION_TYPES).not.toContain(excluded);
  });

  it("renames the `view` object type to `curated_view` (verb/type collision)", () => {
    expect(PERMISSION_RESOURCE_TYPES).toContain("curated_view");
    expect(PERMISSION_RESOURCE_TYPES).not.toContain("view");
    // The `view` VERB still exists (distinct from the type).
    expect(PERMISSION_VERBS).toContain("view");
  });

  it("accepts a full read/write/delete/create map", () => {
    expect(ResourcePermissionMapSchema.safeParse(full).success).toBe(true);
  });

  it("rejects a value missing a verb", () => {
    expect(
      ResourcePermissionMapSchema.safeParse({
        ...full,
        toolpack: { read: true, write: true },
      }).success
    ).toBe(false);
  });

  // #708 (spec case 1): `create` is the create gate, computed by the create
  // route's own check, so the server always sends it.
  it("requires `create` on every entry", () => {
    expect(
      ResourcePermissionMapSchema.safeParse({
        ...full,
        tag: { read: true, write: true, delete: true },
      }).success
    ).toBe(false);
  });
});

describe("RESOURCE_CAPABILITIES — statement validity matrix (#630)", () => {
  it("covers every resource type exactly", () => {
    expect(Object.keys(RESOURCE_CAPABILITIES).sort()).toEqual(
      [...PERMISSION_RESOURCE_TYPES].sort()
    );
  });

  it("every listed verb is a real verb, and each set is non-empty", () => {
    for (const t of PERMISSION_RESOURCE_TYPES) {
      const verbs = verbsForResource(t);
      expect(verbs.length).toBeGreaterThan(0);
      for (const v of verbs) expect(PERMISSION_VERBS).toContain(v);
      // the default is the first offered verb
      expect(verbs).toContain(defaultVerbForResource(t));
    }
  });

  it("`view` pairs with `page` and nothing else — the coupling falls out", () => {
    for (const t of PERMISSION_RESOURCE_TYPES) {
      expect(isVerbValidForResource("view", t)).toBe(t === "page");
    }
    // and `page` is view-only
    expect(verbsForResource("page")).toEqual(["view"]);
    expect(isVerbValidForResource("read", "page")).toBe(false);
  });

  it("object types take read/write/delete (+ share only when shareable)", () => {
    for (const t of RESOURCE_PERMISSION_TYPES) {
      const verbs = verbsForResource(t);
      expect(verbs).toEqual(
        expect.arrayContaining(["read", "write", "delete"])
      );
      const shareable = (
        SHAREABLE_RESOURCE_TYPES as readonly string[]
      ).includes(t);
      expect(verbs.includes("share")).toBe(shareable);
    }
  });

  it("every privileged capability action maps to a valid (verb, resource) pair", () => {
    // The authoritative dotted-action → (verb, resource) mapping (mirrors the
    // engine's ACTION_MAP). The matrix must cover each, so an admin surface can't
    // silently become un-authorable.
    const CAPABILITY_PAIRS: Record<
      (typeof CALLER_CAPABILITY_ACTIONS)[number],
      { verb: string; resourceType: string }
    > = {
      "billing.manage": { verb: "manage", resourceType: "billing" },
      "org.delete": { verb: "delete", resourceType: "org" },
      // #907: rename the organization.
      "org.write": { verb: "write", resourceType: "org" },
      "org.audit.read": { verb: "read", resourceType: "audit" },
      // #1179: change the org's AI model per role.
      "ai_model.write": { verb: "write", resourceType: "ai_model" },
      // #1181: manage the org's own AI provider credentials.
      "ai_credential.manage": { verb: "manage", resourceType: "ai_credential" },
      "member.role.assign": { verb: "manage", resourceType: "member" },
      "member.invite": { verb: "invite", resourceType: "member" },
      "member.remove": { verb: "delete", resourceType: "member" },
    };
    for (const action of CALLER_CAPABILITY_ACTIONS) {
      const { verb, resourceType } = CAPABILITY_PAIRS[action];
      expect(
        isVerbValidForResource(
          verb as (typeof PERMISSION_VERBS)[number],
          resourceType as (typeof PERMISSION_RESOURCE_TYPES)[number]
        )
      ).toBe(true);
    }
  });

  // #1114: the default station is gone, and with it its derived capability.
  it("has no station.default.set caller capability", () => {
    expect(CALLER_CAPABILITY_ACTIONS).not.toContain("station.default.set");
  });

  it("org takes write (rename, #907) and delete", () => {
    expect(isVerbValidForResource("write", "org")).toBe(true);
    expect(isVerbValidForResource("delete", "org")).toBe(true);
    expect(isVerbValidForResource("read", "org")).toBe(false);
  });

  it("privileged singletons + page are class-scoped without ownership; data types own", () => {
    for (const t of ["billing", "org", "member", "audit", "page"] as const) {
      expect(resourceAllowsInstanceScope(t)).toBe(t === "page");
      expect(resourceAllowsOwnership(t)).toBe(false);
    }
    for (const t of RESOURCE_PERMISSION_TYPES) {
      expect(resourceAllowsOwnership(t)).toBe(true);
    }
  });

  it("the global connector catalog is instance-scopable — a catalog-subset grant is authorable (#638)", () => {
    expect(resourceAllowsInstanceScope("connector_definition")).toBe(true);
  });
});

describe("validateStatement — shared statement validity (#630)", () => {
  it("accepts a meaningful data grant, a page view, and a privileged action", () => {
    expect(
      validateStatement({ verb: "read", resourceType: "station" }).valid
    ).toBe(true);
    expect(
      validateStatement({
        verb: "view",
        resourceType: "page",
        resourceId: "connectors",
      }).valid
    ).toBe(true);
    expect(
      validateStatement({ verb: "manage", resourceType: "billing" }).valid
    ).toBe(true);
    expect(validateStatement({ verb: "*", resourceType: "*" }).valid).toBe(
      true
    );
    expect(
      validateStatement({
        verb: "read",
        resourceType: "station",
        condition: "created_by_caller",
      }).valid
    ).toBe(true);
  });

  it("rejects an inert verb/resource pair (read page, manage station, view station)", () => {
    for (const s of [
      { verb: "read", resourceType: "page" },
      { verb: "manage", resourceType: "station" },
      { verb: "view", resourceType: "station" },
    ] as const) {
      const r = validateStatement(s);
      expect(r.valid).toBe(false);
      if (!r.valid) expect(r.reason).toMatch(/not valid for resource/);
    }
  });

  it("rejects an instance scope on a class-only resource", () => {
    const r = validateStatement({
      verb: "manage",
      resourceType: "billing",
      resourceId: "acct-1",
    });
    expect(r.valid).toBe(false);
    if (!r.valid) expect(r.reason).toMatch(/cannot be scoped to a specific/);
  });

  it("rejects an ownership condition on an instance scope or an unowned resource", () => {
    expect(
      validateStatement({
        verb: "read",
        resourceType: "station",
        resourceId: "st-1",
        condition: "created_by_caller",
      }).valid
    ).toBe(false);
    expect(
      validateStatement({
        verb: "view",
        resourceType: "page",
        resourceId: "connectors",
        condition: "created_by_caller",
      }).valid
    ).toBe(false);
  });

  it("validateStatements reports the first offender's index + reason", () => {
    const r = validateStatements([
      { verb: "read", resourceType: "station" },
      { verb: "read", resourceType: "page" }, // invalid
      { verb: "write", resourceType: "pin" },
    ]);
    expect(r.valid).toBe(false);
    if (!r.valid) {
      expect(r.index).toBe(1);
      expect(r.reason).toMatch(/not valid/);
    }
  });
});

describe("objects and parts (#829)", () => {
  it("records and field mappings aren't permission types, and in_curated_view is retired", () => {
    const types: readonly string[] = PERMISSION_RESOURCE_TYPES;
    for (const t of ["entity_record", "field_mapping"]) {
      expect(types).not.toContain(t);
      expect(Object.keys(RESOURCE_CAPABILITIES)).not.toContain(t);
    }
    expect(PERMISSION_CONDITIONS).toEqual([
      "created_by_caller",
      "created_by_system",
    ]);
    expect(CALLER_CAPABILITY_ACTIONS).not.toContain("entity_record.revalidate");
    expect(CALLER_CAPABILITY_ACTIONS).not.toContain("entity_record.clear");
  });

  it("records and field mappings are parts owned by their entity", () => {
    expect(PART_TYPES).toEqual(["entity_record", "field_mapping"]);
    for (const t of PART_TYPES) {
      expect(PART_OWNERS[t]).toEqual({
        ownerType: "entity",
        ownerKey: "connectorEntityId",
      });
    }
  });

  it("an entity is contained in its connector instance", () => {
    expect(OBJECT_CONTAINERS).toEqual({
      entity: {
        containerType: "connector_instance",
        containerKey: "connectorInstanceId",
      },
    });
  });

  it("isContainedType matches own keys only", () => {
    expect(isContainedType("entity")).toBe(true);
    expect(isContainedType("entity_record")).toBe(false);
    expect(isContainedType("toString")).toBe(false);
  });
});

describe("PERSONAL_RESOURCE_TYPES (#1127)", () => {
  it("is just portal, a data type", () => {
    expect(PERSONAL_RESOURCE_TYPES).toEqual(["portal"]);
    for (const t of PERSONAL_RESOURCE_TYPES) {
      expect(DATA_RESOURCE_TYPES as readonly string[]).toContain(t);
    }
  });
});

describe("ai_model permission (#1179)", () => {
  it("ai_model is a class-only resource type with only write (case 8)", () => {
    expect(PERMISSION_RESOURCE_TYPES).toContain("ai_model");
    expect(RESOURCE_CAPABILITIES.ai_model).toEqual({
      verbs: ["write"],
      instanceScope: false,
      ownership: false,
    });
  });

  it("ai_model.write is a caller capability and members don't get ai_model (case 9)", () => {
    expect(CALLER_CAPABILITY_ACTIONS).toContain("ai_model.write");
    expect(DATA_RESOURCE_TYPES as readonly string[]).not.toContain("ai_model");
  });
});

describe("ai_credential permission (#1181)", () => {
  it("ai_credential is a class-only resource type with only manage", () => {
    expect(PERMISSION_RESOURCE_TYPES).toContain("ai_credential");
    expect(RESOURCE_CAPABILITIES.ai_credential).toEqual({
      verbs: ["manage"],
      instanceScope: false,
      ownership: false,
    });
  });

  it("ai_credential.manage is a caller capability and not a data type", () => {
    expect(CALLER_CAPABILITY_ACTIONS).toContain("ai_credential.manage");
    expect(DATA_RESOURCE_TYPES as readonly string[]).not.toContain(
      "ai_credential"
    );
  });
});

describe("group / role read (#845)", () => {
  it.each(["group", "role"] as const)(
    "%s is an instance-scoped, ownerless type with only read",
    (t) => {
      expect(PERMISSION_RESOURCE_TYPES).toContain(t);
      expect(RESOURCE_CAPABILITIES[t]).toEqual({
        verbs: ["read"],
        instanceScope: true,
        ownership: false,
      });
      expect(verbsForResource(t)).toEqual(["read"]);
      expect(OWNERSHIPLESS_RESOURCE_TYPES as readonly string[]).toContain(t);
    }
  );

  it("a deny on one group or role parses, and neither is a data or shareable type", () => {
    for (const t of ["group", "role"] as const) {
      expect(
        validateStatement({
          verb: "read",
          resourceType: t,
          resourceId: "x1",
          condition: null,
        })
      ).toEqual({ valid: true });
      expect(DATA_RESOURCE_TYPES as readonly string[]).not.toContain(t);
      expect(SHAREABLE_RESOURCE_TYPES as readonly string[]).not.toContain(t);
    }
  });
});

// ── #1248: the `publish` verb (whose access a pin runs with) ─────────
describe("publish verb (#1248)", () => {
  it("is a permission verb, published on pins only", () => {
    expect(PERMISSION_VERBS).toContain("publish");
    expect(PUBLISHABLE_RESOURCE_TYPES).toEqual(["pin"]);
  });

  it("is valid on pin and the wildcard, and nowhere else", () => {
    for (const t of PERMISSION_RESOURCE_TYPES) {
      expect(isVerbValidForResource("publish", t)).toBe(
        t === "pin" || t === "*"
      );
    }
  });

  it("is offered on a pin alongside share", () => {
    expect(verbsForResource("pin")).toEqual(
      expect.arrayContaining(["read", "write", "delete", "share", "publish"])
    );
    expect(verbsForResource("station")).not.toContain("publish");
  });

  it("refuses a publish statement on another type", () => {
    expect(
      validateStatement({ verb: "publish", resourceType: "station" }).valid
    ).toBe(false);
    expect(
      validateStatement({
        verb: "publish",
        resourceType: "pin",
        condition: "created_by_caller",
      }).valid
    ).toBe(true);
  });
});
