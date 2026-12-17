import {
  BUILTIN_TOOLPACKS,
  BUILTIN_TOOLPACK_BY_SLUG,
  BuiltinToolpackSlugSchema,
  isBuiltinToolpackSlug,
  TOOL_AUTHORIZATION,
} from "../../registries/builtin-toolpacks.js";
import { PART_OWNERS } from "../../models/permission.model.js";
import {
  ToolCapabilitySchema,
  deriveToolRole,
} from "../../models/tool-capability.model.js";

/** Names that more than one distinct tool object is registered under. */
function distinctSpecsByName(
  packs: ReadonlyArray<{ tools: ReadonlyArray<{ name: string }> }>
): string[] {
  const byName = new Map<string, Set<unknown>>();
  for (const pack of packs) {
    for (const tool of pack.tools) {
      const specs = byName.get(tool.name) ?? new Set();
      specs.add(tool);
      byName.set(tool.name, specs);
    }
  }
  return [...byName].filter(([, specs]) => specs.size > 1).map(([n]) => n);
}

describe("BUILTIN_TOOLPACKS", () => {
  // Case 1
  it("registers exactly thirteen packs", () => {
    expect(BUILTIN_TOOLPACKS.length).toBe(13);
  });

  // Case 2
  it("covers the legacy StationToolPack slugs", () => {
    const expected = [
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
      "rbac_management",
      "view_management",
      "visualize",
      "gis",
      // #1050: platform help, attached explicitly.
      "help",
      // #847: the member roster and invitations.
      "member_management",
      // #1071: the tag catalog and tag assignments.
      "tag_management",
    ];
    const actual = BUILTIN_TOOLPACKS.map((p) => p.slug).sort();
    expect(actual).toEqual([...expected].sort());
  });

  // #1071: the Tags pack carries the catalog tools.
  it("gives the Tags pack its catalog and assignment tools", () => {
    const tags = BUILTIN_TOOLPACK_BY_SLUG.tag_management;
    expect(tags.name).toBe("Tags");
    expect(tags.tools.map((t) => t.name)).toEqual([
      "tag_list",
      "tag_target_list",
      "tag_create",
      "tag_update",
      "tag_delete",
      "tag_assign",
      "tag_unassign",
    ]);
  });

  // Case 3
  it("has unique slugs", () => {
    const slugs = BUILTIN_TOOLPACKS.map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  // Case 4
  it("BUILTIN_TOOLPACK_BY_SLUG matches the array", () => {
    for (const entry of BUILTIN_TOOLPACKS) {
      expect(BUILTIN_TOOLPACK_BY_SLUG[entry.slug]).toBe(entry);
    }
  });

  // Case 5
  it("every pack has at least one tool", () => {
    for (const pack of BUILTIN_TOOLPACKS) {
      expect(pack.tools.length).toBeGreaterThan(0);
    }
  });

  // Case 6
  it("tool names are unique within each pack", () => {
    for (const pack of BUILTIN_TOOLPACKS) {
      const names = pack.tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  // Case 7 (#645): a tool may belong to several packs, but a name always
  // means one definition: every pack that lists it holds the same object.
  it("a tool name used by several packs is one shared definition", () => {
    expect(distinctSpecsByName(BUILTIN_TOOLPACKS)).toEqual([]);
  });

  it("the shared-definition check catches two specs under one name", () => {
    const a = { name: "member_list", description: "one" };
    const b = { name: "member_list", description: "two" };
    expect(
      distinctSpecsByName([{ tools: [a] }, { tools: [b] }, { tools: [a] }])
    ).toEqual(["member_list"]);
  });

  // Case 8
  it("every pack has at least one example on its first tool", () => {
    for (const pack of BUILTIN_TOOLPACKS) {
      const first = pack.tools[0];
      expect(first.examples).toBeDefined();
      expect(first.examples!.length).toBeGreaterThanOrEqual(1);
    }
  });

  // Case 10
  it("every tool's parameterSchema parses as a JSON Schema object", () => {
    for (const pack of BUILTIN_TOOLPACKS) {
      for (const tool of pack.tools) {
        expect(tool.parameterSchema).toBeDefined();
        expect(typeof tool.parameterSchema).toBe("object");
        expect(tool.parameterSchema.type).toBe("object");
        expect(tool.parameterSchema.properties).toBeDefined();
        expect(typeof tool.parameterSchema.properties).toBe("object");
      }
    }
  });

  // Case 11 — #121 child A: every tool carries a coherent capability.
  it("every tool declares a capability that passes the coherence schema", () => {
    for (const pack of BUILTIN_TOOLPACKS) {
      for (const tool of pack.tools) {
        const parsed = ToolCapabilitySchema.safeParse(tool.capability);
        expect(parsed.success).toBe(true);
      }
    }
  });

  // #1156: a control-plane write that shows a card stays a control-plane
  // write: writes:[] (off the per-object gate, on read-only stations), no
  // locks and no TOOL_AUTHORIZATION descriptor.
  it("control-plane writes that show a mutation-result card keep writes:[] and no descriptor", () => {
    const controlPacks = [
      "rbac_management",
      "member_management",
      "view_management",
      "tag_management",
    ] as const;
    const converted: string[] = [];
    for (const slug of controlPacks) {
      for (const tool of BUILTIN_TOOLPACK_BY_SLUG[slug].tools) {
        if (tool.capability.resultKind !== "mutation-result") continue;
        converted.push(tool.name);
        expect(tool.capability.writes).toEqual([]);
        expect(tool.capability.locks).toEqual([]);
        expect(tool.capability.computeShape).toBe("mutate");
        expect(TOOL_AUTHORIZATION[tool.name]).toBeUndefined();
      }
    }
    expect(converted).toEqual(
      expect.arrayContaining(["role_create", "policy_delete"])
    );
  });

  // Case 12 — privilege sanity per pack.
  it("entity_management tools write + lock; pure-math financial tools are pure", () => {
    const em = BUILTIN_TOOLPACK_BY_SLUG.entity_management;
    // bulk_action_start (#1304) is self-authorized: its service checks the
    // permission and takes the lock (writes:[], like the member tools).
    for (const tool of em.tools.filter((t) => t.name !== "bulk_action_start")) {
      expect(tool.capability.writes.length).toBeGreaterThan(0);
      expect(tool.capability.locks.length).toBeGreaterThan(0);
    }
    const fin = BUILTIN_TOOLPACK_BY_SLUG.financial;
    const pureMathNames = [
      "npv",
      "irr",
      "tvm",
      "xnpv",
      "xirr",
      "depreciation",
      "amortize",
      "bond_math",
    ];
    for (const tool of fin.tools) {
      if (pureMathNames.includes(tool.name)) {
        expect(tool.capability.pure).toBe(true);
        expect(tool.capability.consumption.mode).toBe("none");
      }
    }
  });

  // Case 13 — derived role lines up with privilege.
  it("readers derive as producers, writers as transformers, pure-math as none", () => {
    const byName = new Map<string, ReturnType<typeof deriveToolRole>>();
    for (const pack of BUILTIN_TOOLPACKS) {
      for (const tool of pack.tools) {
        byName.set(tool.name, deriveToolRole(tool.capability));
      }
    }
    expect(byName.get("sql_query")).toBe("producer");
    expect(byName.get("entity_record_create")).toBe("transformer");
    expect(byName.get("hypothesis_test")).toBe("consumer");
    expect(byName.get("npv")).toBe("none");
  });
});

// #658 — resolve_identity reads through the caller's curated views; its
// mirror must tell the agent matches are per view and capped.
describe("data_query resolve_identity mirror (#658)", () => {
  const tool = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
    (t) => t.name === "resolve_identity"
  );

  it("describes per-view matches, the sql_query relation name, and truncation", () => {
    expect(tool).toBeDefined();
    for (const term of [
      "viewKey",
      "sql_query",
      "truncated",
      "wideColumnName",
    ]) {
      expect(tool!.description).toContain(term);
    }
  });

  // #1232 smoke walk: a `c_<key>` pattern taught the agent to build column
  // names itself; names come only from `wideColumnName`.
  it("gives no pattern for building a column name", () => {
    expect(tool!.description).not.toMatch(/c_</);
  });
});

// #336 — the visualize_map mirror documents the colorBy.scale gradient mode.
describe("gis pack visualize_map colorBy.scale (#336)", () => {
  const tool = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
    (t) => t.name === "visualize_map"
  );

  it("spec description documents the colorBy.scale gradient mode", () => {
    expect(tool).toBeDefined();
    const specDesc =
      (
        tool!.parameterSchema.properties as Record<
          string,
          { description?: string }
        >
      ).spec.description ?? "";
    expect(specDesc).toContain("scale");
    expect(specDesc.toLowerCase()).toContain("gradient");
  });

  it("steers per-feature colour to colorBy and says lines ignore opacity (#1022)", () => {
    expect(tool!.description).toContain("Colour features with `colorBy`");
    expect(tool!.description).toContain(
      "`color` and `outlineColor` are refused"
    );
    const specDesc =
      (
        tool!.parameterSchema.properties as Record<
          string,
          { description?: string }
        >
      ).spec.description ?? "";
    expect(specDesc).toContain("a lines layer ignores `opacity`");
  });

  it("says categorical colours come from the theme (#1022)", () => {
    // #1232: trimmed to the API tool's wording.
    expect(tool!.description).toContain("Colours come from the theme");
  });
});

// #1355 — neither visualization tool takes an agent-written summary: the
// web describes every chart and map from its data.
describe("no agent-written summary (#1355)", () => {
  it.each(["visualize_d3", "visualize_map"])(
    "%s has no summary property, requirement or example",
    (name) => {
      const tool = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
        (t) => t.name === name
      );
      const schema = tool!.parameterSchema as {
        properties: Record<string, unknown>;
        required?: string[];
      };
      expect(schema.properties).not.toHaveProperty("summary");
      expect(schema.required ?? []).not.toContain("summary");
      for (const example of tool!.examples ?? []) {
        expect(example.input as Record<string, unknown>).not.toHaveProperty(
          "summary"
        );
      }
    }
  );
});

// #269 — the visualize pack + visualize_d3 tool contract.
describe("visualize pack (#269)", () => {
  const pack = BUILTIN_TOOLPACKS.find((p) => p.slug === "visualize");
  const tool = pack?.tools.find((t) => t.name === "visualize_d3");

  it("advertises the 80-unit charge in the mirror description (#499)", () => {
    expect(tool!.description).toContain("80 usage units");
  });

  it("says charts take the theme's palette and label their series (#1022)", () => {
    expect(tool!.description).toContain(
      "Charts use the theme's accessible palette and label their series; you don't choose colours."
    );
  });

  it("exists with exactly the visualize_d3 tool", () => {
    expect(pack).toBeDefined();
    expect(pack!.tools).toHaveLength(1);
    expect(pack!.tools[0].name).toBe("visualize_d3");
  });

  it("visualize_d3 takes intent (sql + instruction + optional title), not a program", () => {
    const schema = tool!.parameterSchema;
    const props = schema.properties as Record<string, unknown>;
    expect(Object.keys(props).sort()).toEqual(["instruction", "sql", "title"]);
    expect(schema.required).toEqual(["sql", "instruction"]);
    // The agent supplies intent — never a program or a chart spec.
    expect(props.d3Program).toBeUndefined();
    expect(props.spec).toBeUndefined();
  });

  // #302 — the declared iconSlug is what the UI renders, so it is part of
  // the pack's contract, not decoration. "AutoGraph" reads as a generated
  // chart and stays distinct from the statistics pack's "BarChart".
  it("declares the AutoGraph icon, not the custom-pack Extension puzzle piece", () => {
    expect(pack!.iconSlug).toBe("AutoGraph");
    expect(pack!.iconSlug).not.toBe("Extension");
  });

  it("visualize_d3 capability: d3 result, expensive (Opus codegen), handle-on-large", () => {
    const cap = tool!.capability;
    expect(cap.resultKind).toBe("d3");
    expect(cap.costHint).toBe("expensive");
    expect(cap.production).toEqual({ kind: "rows", onLarge: "handle" });
    expect(ToolCapabilitySchema.safeParse(cap).success).toBe(true);
  });
});

describe("isBuiltinToolpackSlug", () => {
  // Case 9
  it("returns true for every registered slug", () => {
    expect(isBuiltinToolpackSlug("data_query")).toBe(true);
    expect(isBuiltinToolpackSlug("statistics")).toBe(true);
    expect(isBuiltinToolpackSlug("regression")).toBe(true);
    expect(isBuiltinToolpackSlug("financial")).toBe(true);
    expect(isBuiltinToolpackSlug("web_search")).toBe(true);
    expect(isBuiltinToolpackSlug("entity_management")).toBe(true);
    expect(isBuiltinToolpackSlug("visualize")).toBe(true);
  });

  it("returns false for unknown values", () => {
    expect(isBuiltinToolpackSlug("")).toBe(false);
    expect(isBuiltinToolpackSlug("foo")).toBe(false);
    expect(isBuiltinToolpackSlug("DATA_QUERY")).toBe(false);
    expect(isBuiltinToolpackSlug("data-query")).toBe(false);
  });
});

describe("BuiltinToolpackSlugSchema", () => {
  it("accepts all registered slugs", () => {
    expect(BuiltinToolpackSlugSchema.safeParse("data_query").success).toBe(
      true
    );
    expect(
      BuiltinToolpackSlugSchema.safeParse("entity_management").success
    ).toBe(true);
    expect(BuiltinToolpackSlugSchema.safeParse("visualize").success).toBe(true);
  });

  it("rejects unknown slugs", () => {
    expect(BuiltinToolpackSlugSchema.safeParse("future_pack").success).toBe(
      false
    );
  });
});

// #829: records and field mappings are parts of their entity. Their tools
// authorize as `parts` on the entity, and an entity create names its connector.
describe("TOOL_AUTHORIZATION parts and containers (#829)", () => {
  const entries = Object.entries(TOOL_AUTHORIZATION);
  const PART_TOOLS = [
    "entity_record_create",
    "entity_record_update",
    "entity_record_delete",
    "field_mapping_create",
    "field_mapping_update",
    "field_mapping_delete",
    "bulk_geocode_records",
    "transform_entity_records",
  ];

  it("every record and mapping tool is a parts descriptor on the entity", () => {
    for (const name of PART_TOOLS) {
      const a = TOOL_AUTHORIZATION[name];
      expect([name, a?.mode, a?.resourceType, a?.verb]).toEqual([
        name,
        "parts",
        "entity",
        "write",
      ]);
    }
    expect(
      entries
        .filter(([, a]) => a.mode === "parts")
        .map(([n]) => n)
        .sort()
    ).toEqual([...PART_TOOLS].sort());
  });

  it("every partType names a part with an owner", () => {
    for (const [name, a] of entries) {
      if (a.partType) {
        expect([name, PART_OWNERS[a.partType].ownerType]).toEqual([
          name,
          "entity",
        ]);
      }
    }
  });

  it("#832: field_mapping_create read-checks each item's column definition", () => {
    expect(TOOL_AUTHORIZATION.field_mapping_create?.references).toEqual([
      {
        resourceType: "column_definition",
        paths: ["items[].columnDefinitionId"],
      },
    ]);
  });

  it("field_mapping_delete also checks each counterpart's entity", () => {
    expect(TOOL_AUTHORIZATION.field_mapping_delete?.counterparts).toBe(true);
  });

  it("transform reads its source and writes every target", () => {
    expect(TOOL_AUTHORIZATION.transform_entity_records?.readPaths).toEqual([
      "sourceConnectorEntityId",
    ]);
    expect(TOOL_AUTHORIZATION.transform_entity_records?.objectPaths).toEqual([
      "expression.writes[].targetConnectorEntityId",
    ]);
    expect(TOOL_AUTHORIZATION.connector_entity_create?.containerPaths).toEqual([
      "items[].connectorInstanceId",
    ]);
  });
});

// #829: each record and mapping tool tells the agent the entity governs it,
// and the core mirror says the same as the tool (checked by the tool tests).
describe("part tool descriptions (#829)", () => {
  const description = (name: string) =>
    BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find((t) => t.name === name)
      ?.description ?? "";

  it.each([
    "entity_record_update",
    "entity_record_delete",
    "field_mapping_update",
    "field_mapping_delete",
  ])("%s says the entity decides, whoever created the part", (name) => {
    expect(description(name)).toMatch(
      /Needs write permission on the (record|mapping)'s entity, whoever created the (record|mapping)\./
    );
  });

  it("entity update needs only the entity's write", () => {
    expect(description("connector_entity_update")).toContain(
      "Needs write permission on the entity."
    );
    expect(description("connector_entity_update")).not.toContain(
      "connector instance"
    );
  });
});

describe("member_management pack (#847)", () => {
  const pack = BUILTIN_TOOLPACK_BY_SLUG.member_management;

  it("carries the roster, role assignment, invitation and seat tools", () => {
    expect(pack.name).toBe("Members");
    expect(pack.tools.map((t) => t.name)).toEqual([
      "member_invite",
      "member_list",
      "member_set_roles",
      "invitation_list",
      "invitation_show",
      "invitation_revoke",
      "member_remove",
      "seat_usage",
      "bulk_action_start",
    ]);
  });

  it("shares member_list and member_set_roles with rbac_management as the same definitions", () => {
    for (const name of ["member_list", "member_set_roles"]) {
      const mine = pack.tools.find((t) => t.name === name);
      const rbac = BUILTIN_TOOLPACK_BY_SLUG.rbac_management.tools.find(
        (t) => t.name === name
      );
      expect(mine).toBeDefined();
      expect(mine).toBe(rbac);
    }
  });

  it("is control-plane and free: no entity writes, locks or authorization descriptor", () => {
    for (const tool of pack.tools) {
      expect(tool.capability.writes).toEqual([]);
      expect(tool.capability.locks).toEqual([]);
      expect(tool.capability.costHint).toBe("free");
      expect(TOOL_AUTHORIZATION[tool.name]).toBeUndefined();
    }
  });

  it("shows invitations as invitation blocks, never a link", () => {
    const kind = (n: string) =>
      pack.tools.find((t) => t.name === n)!.capability.resultKind;
    expect(kind("member_invite")).toBe("invitation");
    expect(kind("invitation_show")).toBe("invitation");
    // Reads stay plain values; #1156's writes show a change card.
    for (const n of ["invitation_list", "seat_usage"]) {
      expect(kind(n)).toBe("scalar");
    }
    for (const n of ["invitation_revoke", "member_remove"]) {
      expect(kind(n)).toBe("mutation-result");
    }
  });
});

describe("view_management pack (#645)", () => {
  const pack = BUILTIN_TOOLPACK_BY_SLUG.view_management;

  it("carries the curated-view tools, the entity lookup and the member lookup", () => {
    expect(pack.tools.map((t) => t.name)).toEqual([
      "curated_view_list",
      "curated_view_get",
      "curated_view_entity_list",
      "curated_view_create",
      "curated_view_update",
      "curated_view_delete",
      "curated_view_share",
      "station_list",
      "curated_view_attach",
      "curated_view_detach",
      "member_list",
      "share_grantee_search",
    ]);
  });

  it("#845: shares share_grantee_search with rbac_management as the same definition", () => {
    const fromViews = pack.tools.find((t) => t.name === "share_grantee_search");
    const fromRbac = BUILTIN_TOOLPACK_BY_SLUG.rbac_management.tools.find(
      (t) => t.name === "share_grantee_search"
    );
    expect(fromViews).toBeDefined();
    expect(fromViews).toBe(fromRbac);
  });

  it("shares member_list with rbac_management as the same definition", () => {
    const fromViews = pack.tools.find((t) => t.name === "member_list");
    const fromRbac = BUILTIN_TOOLPACK_BY_SLUG.rbac_management.tools.find(
      (t) => t.name === "member_list"
    );
    expect(fromViews).toBeDefined();
    expect(fromViews).toBe(fromRbac);
  });

  it("is control-plane: no entity writes, locks or authorization descriptor", () => {
    for (const tool of pack.tools) {
      expect(tool.capability.writes).toEqual([]);
      expect(tool.capability.locks).toEqual([]);
      expect(tool.capability.costHint).toBe("free");
      expect(TOOL_AUTHORIZATION[tool.name]).toBeUndefined();
    }
  });

  it("offers attaching and detaching views on stations (#1036)", () => {
    const names = pack.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["curated_view_attach", "curated_view_detach"])
    );
    // Both take the views and an optional station, defaulting to the session's.
    for (const name of ["curated_view_attach", "curated_view_detach"]) {
      const schema = pack.tools.find((t) => t.name === name)!
        .parameterSchema as { required?: string[] };
      expect(schema.required).toEqual(["curatedViewIds"]);
    }
  });
});

// #615: mirror wording the schema-parity guard (apps/api) can't see, because
// it compares field names, not descriptions.
describe("mirror descriptions match tool behaviour (#615)", () => {
  const tool = (name: string) => {
    const found = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
      (t) => t.name === name
    );
    if (!found) throw new Error(`no mirror for ${name}`);
    return found;
  };

  it("sql_query describes the cost gate, not a database connection", () => {
    const sql = tool("sql_query");
    expect(sql.description).not.toMatch(/database connection/i);
    // #1232: the gate's steps live on the `acknowledgeCost` field.
    expect(JSON.stringify(sql)).toContain("SQL_QUERY_COST_NOT_ACKNOWLEDGED");
    expect(
      (sql.parameterSchema as { properties: Record<string, unknown> })
        .properties
    ).toHaveProperty("acknowledgeCost");
  });

  it("transform_entity_records says its source is locked during the job", () => {
    const text = JSON.stringify(tool("transform_entity_records"));
    expect(text).not.toMatch(/not locked/);
    expect(text).toMatch(/locked for the duration of the job/);
  });

  it("bulk_geocode_records names its cost class, which is expensive", () => {
    const text = JSON.stringify(tool("bulk_geocode_records"));
    expect(text).not.toMatch(/\bmetered\b/i);
    expect(text).toMatch(/expensive allocation/);
  });
});

// #1161: a share replaces the principal's earlier share, and an undo that
// revokes left the person with nothing. The mirrors carry the same rule the
// tools state: read `replaced`, and re-share at it to undo.
describe("share and revoke mirrors explain replacement and undo (#1161)", () => {
  const find = (name: string) =>
    BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find((t) => t.name === name);

  it.each(["grant_share", "grant_revoke", "curated_view_share"])(
    "%s names `replaced`",
    (name) => {
      const tool = find(name);
      expect(tool).toBeDefined();
      expect(tool!.description).toContain("`replaced`");
    }
  );
});

// #1173: an undo is conditional. The share mirrors name the precondition, and
// the revoke mirror says a GRANT_NOT_FOUND during an undo means the share
// changed, so the agent stops.
describe("share and revoke mirrors make the undo conditional (#1173)", () => {
  const find = (name: string) =>
    BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find((t) => t.name === name);

  it.each(["grant_share", "curated_view_share"])(
    "%s names expectedAccess and the refusal",
    (name) => {
      const description = find(name)!.description;
      expect(description).toContain("`expectedAccess`");
      expect(description).toContain("`GRANT_SHARE_CHANGED`");
    }
  );

  it("grant_revoke says an undo's GRANT_NOT_FOUND means the share changed", () => {
    expect(find("grant_revoke")!.description).toContain("`GRANT_NOT_FOUND`");
  });
});
