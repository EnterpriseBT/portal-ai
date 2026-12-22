import {
  SYSTEM_TOOL_CAPABILITIES,
  ALL_TOOL_CAPABILITIES,
  ALWAYS_ENTITLED_PACKS,
  alwaysAvailableToolNames,
  writeGatedToolNames,
  costGatedToolNames,
  isCostGated,
  isWriteGated,
  entityLockKeys,
} from "../../registries/tool-capabilities.js";
import { BUILTIN_TOOLPACKS } from "../../registries/builtin-toolpacks.js";
import {
  ToolCapabilitySchema,
  type CostHint,
} from "../../models/tool-capability.model.js";

describe("ALL_TOOL_CAPABILITIES", () => {
  it("covers every built-in tool plus the two system tools, all coherent", () => {
    const builtinNames = BUILTIN_TOOLPACKS.flatMap((p) =>
      p.tools.map((t) => t.name)
    );
    const expected = new Set([
      ...builtinNames,
      ...Object.keys(SYSTEM_TOOL_CAPABILITIES),
    ]);
    expect(new Set(Object.keys(ALL_TOOL_CAPABILITIES))).toEqual(expected);
    for (const cap of Object.values(ALL_TOOL_CAPABILITIES)) {
      expect(ToolCapabilitySchema.safeParse(cap).success).toBe(true);
    }
  });
});

// These three assert the metadata projections reproduce today's behavior —
// the child A acceptance criterion. Child B then wires them in, deleting the
// slug/name hardcodes they reproduce.

describe("enablement/enforcement projections reproduce current behavior", () => {
  it("always-available == today's SYSTEM_TOOL_PACKS expansion", () => {
    // tools.service.ts: SYSTEM_TOOL_PACKS = ["station_context"] → its tools.
    // Sorted — `namesWhere` orders alphabetically.
    // #1050: platform_help moved into the `help` pack.
    // #1350: period_lookup is always attached beside current_time.
    expect(alwaysAvailableToolNames()).toEqual([
      "current_time",
      "period_lookup",
      "station_context",
    ]);
  });

  it("write-gated == every entity_management tool + the bulk geocode job", () => {
    // Write-gating is per-tool (#121), keyed on writes[] — any pack. The
    // entity_management tools plus bulk_geocode_records (#315), which writes
    // GeoJSON Points into a geometry column, are the write-gated set.
    const em = BUILTIN_TOOLPACKS.find((p) => p.slug === "entity_management")!;
    // bulk_action_start (#1304) is listed in entity_management but
    // self-authorized (writes:[]), like the member tools it also serves.
    expect(writeGatedToolNames()).toEqual(
      [
        ...em.tools.map((t) => t.name).filter((n) => n !== "bulk_action_start"),
        "bulk_geocode_records",
      ].sort()
    );
  });

  it("cost-gated == the transform + geocode write jobs + the bounded heavy-compute tools", () => {
    // costHint: expensive on the two bounded reduce-tier tools (#130 E2b)
    // alongside the two bulk write jobs. namesWhere() returns them sorted.
    expect(costGatedToolNames()).toEqual([
      "bulk_geocode_records",
      "cluster",
      "logistic_regression",
      "transform_entity_records",
      "visualize_d3",
    ]);
  });
});

describe("predicate sanity", () => {
  it("system tools are always available (or a declared companion, #1370) and not write/cost gated", () => {
    const companions = new Set(
      Object.values(ALL_TOOL_CAPABILITIES).flatMap((c) => c.companions ?? [])
    );
    for (const [slug, cap] of Object.entries(SYSTEM_TOOL_CAPABILITIES)) {
      expect(cap.alwaysAvailable || companions.has(slug as never)).toBe(true);
      expect(isWriteGated(cap)).toBe(false);
      expect(isCostGated(cap)).toBe(false);
      expect(entityLockKeys(cap)).toEqual([]);
    }
  });

  it("the bulk write job declares both a lock and the cost gate", () => {
    const cap = ALL_TOOL_CAPABILITIES.transform_entity_records;
    expect(isCostGated(cap)).toBe(true);
    expect(entityLockKeys(cap).length).toBeGreaterThan(0);
  });
});

// #184 — pin every built-in + system tool's costHint. The type system already
// makes an omitted costHint a compile error, and attachCapabilities() throws on
// a missing capability — but a *value* drift (a billable tool flipped to "free",
// or a new metered/expensive tool shipped "free") is a valid CostHint and slips
// through silently, under-charging the org. This map is the reviewed source of
// truth: changing a tool's class, or adding/removing a tool, must be reflected
// here, and the key-set assertion forces that update to happen.
describe("costHint pin (#184)", () => {
  const EXPECTED_COST_HINTS: Record<string, CostHint> = {
    // metered — application pays a per-call third-party cost (Tavily).
    web_search: "metered",
    // expensive — bounded heavy compute + the bulk write job (cost-ack gated).
    cluster: "expensive",
    logistic_regression: "expensive",
    transform_entity_records: "expensive",
    // expensive — per-call Opus codegen sub-call synthesizes the D3 program (#269).
    visualize_d3: "expensive",
    // free — the agent authors the MapSpec directly, no codegen sub-call (#314).
    visualize_map: "free",
    // metered — external provider calls (Mapbox); a cache hit is charged 0 (#315).
    geocode: "metered",
    reverse_geocode: "metered",
    // expensive — async bulk-column geocode job; bills on success (#315).
    bulk_geocode_records: "expensive",
    bulk_action_start: "free",
    // free — rbac_management control-plane admin tools; never metered (#629).
    policy_list: "free",
    policy_create: "free",
    policy_update: "free",
    policy_delete: "free",
    role_list: "free",
    role_create: "free",
    role_update: "free",
    role_delete: "free",
    group_list: "free",
    group_create: "free",
    group_update: "free",
    group_delete: "free",
    group_set_members: "free",
    member_list: "free",
    share_grantee_search: "free",
    member_set_roles: "free",
    member_set_groups: "free",
    // member_management (#847): roster admin is never metered.
    member_invite: "free",
    invitation_list: "free",
    invitation_show: "free",
    invitation_revoke: "free",
    member_remove: "free",
    seat_usage: "free",
    grant_share: "free",
    grant_revoke: "free",
    grant_list: "free",
    // tag_management (#1071): tag admin is never metered.
    tag_list: "free",
    tag_target_list: "free",
    tag_create: "free",
    tag_update: "free",
    tag_delete: "free",
    tag_assign: "free",
    tag_unassign: "free",
    // free — local/engine compute, pure math, entity writes, system tools.
    amortize: "free",
    bond_math: "free",
    connector_entity_create: "free",
    connector_entity_delete: "free",
    connector_entity_update: "free",
    current_time: "free",
    curated_view_attach: "free",
    curated_view_create: "free",
    curated_view_detach: "free",
    curated_view_delete: "free",
    curated_view_get: "free",
    curated_view_list: "free",
    curated_view_entity_list: "free",
    curated_view_share: "free",
    curated_view_update: "free",
    depreciation: "free",
    display_entity_records: "free",
    entity_record_create: "free",
    entity_record_delete: "free",
    entity_record_update: "free",
    field_mapping_create: "free",
    field_mapping_delete: "free",
    field_mapping_update: "free",
    forecast: "free",
    function_lookup: "free",
    hypothesis_test: "free",
    irr: "free",
    npv: "free",
    // free — platform help is never charged, never denied, never rate-limited
    // (#367). The core portal loop is not a billable surface.
    period_lookup: "free",
    platform_help: "free",
    portfolio_metrics: "free",
    regression: "free",
    resolve_identity: "free",
    station_list: "free",
    sql_query: "free",
    station_context: "free",
    technical_indicator: "free",
    tvm: "free",
    var_cvar: "free",
    xirr: "free",
    xnpv: "free",
  };

  it("locks each tool's costHint to the reviewed value", () => {
    for (const [name, hint] of Object.entries(EXPECTED_COST_HINTS)) {
      expect(ALL_TOOL_CAPABILITIES[name]?.costHint).toBe(hint);
    }
  });

  it("pin key-set == registry key-set (adding/removing a tool forces a pin update)", () => {
    expect(Object.keys(EXPECTED_COST_HINTS).sort()).toEqual(
      Object.keys(ALL_TOOL_CAPABILITIES).sort()
    );
  });

  it("every resolved costHint is a valid CostHint", () => {
    for (const cap of Object.values(ALL_TOOL_CAPABILITIES)) {
      expect(["free", "metered", "expensive"]).toContain(cap.costHint);
    }
  });
});

// ── platform_help (#367, #1050) ─────────────────────────────────────

/**
 * Since #1050 platform help is the `help` pack's tool, not a system tool: a
 * station attaches it explicitly. It stays free and is never gated:
 * `ALWAYS_ENTITLED_PACKS` makes every tier entitled to its pack.
 */
describe("platform_help capability", () => {
  const cap = ALL_TOOL_CAPABILITIES.platform_help;

  it("is no longer a system tool", () => {
    expect(SYSTEM_TOOL_CAPABILITIES).not.toHaveProperty("platform_help");
    expect(cap).toBeDefined();
    expect(cap.alwaysAvailable).toBeFalsy();
  });

  it("belongs to the help pack, alone", () => {
    const help = BUILTIN_TOOLPACKS.find((p) => p.slug === "help")!;
    expect(help.tools.map((t) => t.name)).toEqual(["platform_help"]);
  });

  it("is a valid capability", () => {
    expect(ToolCapabilitySchema.safeParse(cap).success).toBe(true);
  });

  it("is pure: answers from shipped content, never the station (#1050)", () => {
    expect(cap.pure).toBe(true);
    expect(cap.reads).toEqual([]);
  });

  it("writes nothing and holds no locks", () => {
    expect(cap.writes).toEqual([]);
    expect(cap.locks).toEqual([]);
    expect(isWriteGated(cap)).toBe(false);
  });

  it("is free, so the cost gate can never deny it", () => {
    expect(cap.costHint).toBe("free");
    expect(isCostGated(cap)).toBe(false);
  });

  it("renders as a help block (#1049)", () => {
    expect(cap.resultKind).toBe("help");
    expect(cap.production).toEqual({ kind: "value" });
  });
});

describe("ALWAYS_ENTITLED_PACKS (#1050)", () => {
  it("is the help, members and tags packs (#847, #1071)", () => {
    // #847: member management is decided by permissions, not by plan.
    // #1071: so is tagging, like the ungated Tags page.
    expect([...ALWAYS_ENTITLED_PACKS]).toEqual([
      "help",
      "member_management",
      "tag_management",
    ]);
  });

  it("holds only free tools, so entitling every tier costs nothing", () => {
    for (const slug of ALWAYS_ENTITLED_PACKS) {
      const pack = BUILTIN_TOOLPACKS.find((p) => p.slug === slug)!;
      for (const t of pack.tools) {
        expect(ALL_TOOL_CAPABILITIES[t.name].costHint).toBe("free");
      }
    }
  });
});

describe("companions (#1370)", () => {
  it("function_lookup is a system tool built only as a companion", () => {
    expect(SYSTEM_TOOL_CAPABILITIES.function_lookup.alwaysAvailable).toBe(
      false
    );
    expect(alwaysAvailableToolNames()).not.toContain("function_lookup");
  });

  it("sql_query declares function_lookup", () => {
    expect(ALL_TOOL_CAPABILITIES.sql_query.companions).toEqual([
      "function_lookup",
    ]);
  });

  it("no tool lists itself, and every companion has a system capability", () => {
    for (const [name, cap] of Object.entries(ALL_TOOL_CAPABILITIES)) {
      for (const c of cap.companions ?? []) {
        expect(c).not.toBe(name);
        expect(SYSTEM_TOOL_CAPABILITIES[c]).toBeDefined();
      }
    }
  });

  it("every companion that isn't always available has a tool declaring it", () => {
    const declared = new Set(
      Object.values(ALL_TOOL_CAPABILITIES).flatMap((c) => c.companions ?? [])
    );
    for (const [slug, cap] of Object.entries(SYSTEM_TOOL_CAPABILITIES)) {
      if (!cap.alwaysAvailable) expect(declared.has(slug as never)).toBe(true);
    }
  });
});
