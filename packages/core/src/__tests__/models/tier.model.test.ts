import { describe, it, expect } from "@jest/globals";
import {
  TierSchema,
  TierPolicySchema,
  TierEntitlementsSchema,
  TierCtaSchema,
  AllocationSchema,
  TierPeriodSchema,
  OverageSchema,
  TierModelFactory,
  AllowedModelsSchema,
} from "../../models/tier.model.js";

// ── Helpers ──────────────────────────────────────────────────────────

const validPolicy = {
  tier: "standard",
  period: { kind: "monthly", anchorDay: 1 },
  allocations: {
    free: { unitsPerPeriod: null, ratePerMin: null },
    metered: { unitsPerPeriod: 1000, ratePerMin: 20 },
    expensive: { unitsPerPeriod: 100, ratePerMin: 5 },
  },
  perToolCaps: null,
  overage: "hard-deny",
  agentTurns: { perMin: 3, perDay: 9 },
  entitlements: {
    builtinToolpacks: ["data_query", "web_search"],
    customToolpacks: true,
    customRbac: false,
    advancedViewFilters: false,
    allowedModels: {},
    byoModelCredentials: false,
  },
  maxSeats: null,
};

const validRowFields = {
  slug: "standard",
  displayName: "Standard",
  periodKind: "monthly",
  periodAnchorDay: 1,
  overage: "hard-deny",
  freeUnitsPerPeriod: null,
  freeRatePerMin: null,
  meteredUnitsPerPeriod: 1000,
  meteredRatePerMin: 20,
  expensiveUnitsPerPeriod: 100,
  expensiveRatePerMin: 5,
  agentTurnsPerMin: 3,
  agentTurnsPerDay: 9,
  perToolCaps: null,
  stripePriceId: null,
  selectable: true,
  builtinToolpacks: ["data_query", "web_search"],
  customToolpacks: true,
  customRbac: false,
  advancedViewFilters: false,
  allowedModels: {},
  byoModelCredentials: false,
  cta: "none",
  // #311: marketing-site fields.
  public: false,
  displayOrder: 0,
  description: null,
  visibleToOrganizationId: null,
  maxSeats: null,
};

// ── Tests ────────────────────────────────────────────────────────────

describe("AllocationSchema", () => {
  it("accepts null (unlimited) and non-negative integers", () => {
    expect(
      AllocationSchema.safeParse({ unitsPerPeriod: null, ratePerMin: null })
        .success
    ).toBe(true);
    expect(
      AllocationSchema.safeParse({ unitsPerPeriod: 100, ratePerMin: 5 }).success
    ).toBe(true);
  });

  it("rejects negative values", () => {
    expect(
      AllocationSchema.safeParse({ unitsPerPeriod: -1, ratePerMin: 0 }).success
    ).toBe(false);
  });
});

describe("TierPeriodSchema", () => {
  it("accepts monthly with anchorDay in 1..28", () => {
    expect(
      TierPeriodSchema.safeParse({ kind: "monthly", anchorDay: 1 }).success
    ).toBe(true);
    expect(
      TierPeriodSchema.safeParse({ kind: "monthly", anchorDay: 28 }).success
    ).toBe(true);
  });

  it("rejects anchorDay outside 1..28 and non-monthly kinds", () => {
    expect(
      TierPeriodSchema.safeParse({ kind: "monthly", anchorDay: 0 }).success
    ).toBe(false);
    expect(
      TierPeriodSchema.safeParse({ kind: "monthly", anchorDay: 29 }).success
    ).toBe(false);
    expect(
      TierPeriodSchema.safeParse({ kind: "weekly", anchorDay: 1 }).success
    ).toBe(false);
  });
});

describe("OverageSchema", () => {
  it("accepts the two valid values and rejects others", () => {
    expect(OverageSchema.safeParse("hard-deny").success).toBe(true);
    expect(OverageSchema.safeParse("soft-alert").success).toBe(true);
    expect(OverageSchema.safeParse("explode").success).toBe(false);
  });
});

describe("TierCtaSchema (#241)", () => {
  it("accepts the three card actions and rejects others", () => {
    expect(TierCtaSchema.safeParse("subscribe").success).toBe(true);
    expect(TierCtaSchema.safeParse("contact").success).toBe(true);
    expect(TierCtaSchema.safeParse("none").success).toBe(true);
    expect(TierCtaSchema.safeParse("buy-now").success).toBe(false);
  });
});

describe("TierPolicySchema", () => {
  it("parses a well-formed policy", () => {
    expect(TierPolicySchema.safeParse(validPolicy).success).toBe(true);
  });

  it("rejects a policy missing a cost class", () => {
    const bad = {
      ...validPolicy,
      allocations: {
        free: validPolicy.allocations.free,
        metered: validPolicy.allocations.metered,
        // expensive missing
      },
    };
    expect(TierPolicySchema.safeParse(bad).success).toBe(false);
  });
});

describe("TierSchema", () => {
  it("round-trips through TierModelFactory with audit fields", () => {
    const model = new TierModelFactory()
      .create("SYSTEM")
      .update(validRowFields);
    const parsed = model.parse();

    expect(parsed.slug).toBe("standard");
    expect(parsed.meteredUnitsPerPeriod).toBe(1000);
    expect(parsed.freeUnitsPerPeriod).toBeNull();
    expect(parsed.createdBy).toBe("SYSTEM");
    expect(typeof parsed.created).toBe("number");
    expect(parsed.id).toBeTruthy();
    expect(TierSchema.safeParse(parsed).success).toBe(true);
  });

  // ── Stripe linkage (#176) ───────────────────────────────────────────

  it("round-trips stripePriceId: null (not purchasable) and selectable", () => {
    const parsed = new TierModelFactory()
      .create("SYSTEM")
      .update(validRowFields)
      .parse();

    expect(parsed.stripePriceId).toBeNull();
    expect(parsed.selectable).toBe(true);
  });

  it("accepts a mapped Stripe price id", () => {
    const parsed = new TierModelFactory()
      .create("SYSTEM")
      .update({ ...validRowFields, slug: "pro", stripePriceId: "price_123" })
      .parse();

    expect(parsed.stripePriceId).toBe("price_123");
  });

  it("rejects a row missing `selectable`", () => {
    const { selectable: _selectable, ...rest } = validRowFields;
    const model = new TierModelFactory().create("SYSTEM").update(rest);

    expect(model.validate().success).toBe(false);
  });

  // ── Toolpack entitlements (#214) ────────────────────────────────────

  it("round-trips the entitlement fields", () => {
    const parsed = new TierModelFactory()
      .create("SYSTEM")
      .update(validRowFields)
      .parse();

    expect(parsed.builtinToolpacks).toEqual(["data_query", "web_search"]);
    expect(parsed.customToolpacks).toBe(true);
  });

  it.each(["builtinToolpacks", "customToolpacks"] as const)(
    "rejects a row missing `%s`",
    (field) => {
      const { [field]: _omitted, ...rest } = validRowFields;
      const model = new TierModelFactory().create("SYSTEM").update(rest);

      expect(model.validate().success).toBe(false);
    }
  );

  // ── Card fields (#241) ──────────────────────────────────────────────

  it("round-trips cta + null description + null visibleToOrganizationId", () => {
    const parsed = new TierModelFactory()
      .create("SYSTEM")
      .update(validRowFields)
      .parse();

    expect(parsed.cta).toBe("none");
    expect(parsed.description).toBeNull();
    expect(parsed.visibleToOrganizationId).toBeNull();
  });

  it("round-trips a populated description + org-scoped custom tier", () => {
    const parsed = new TierModelFactory()
      .create("SYSTEM")
      .update({
        ...validRowFields,
        slug: "acme_enterprise",
        cta: "contact",
        description: "Tailored to Acme.",
        visibleToOrganizationId: "org_acme",
      })
      .parse();

    expect(parsed.cta).toBe("contact");
    expect(parsed.description).toBe("Tailored to Acme.");
    expect(parsed.visibleToOrganizationId).toBe("org_acme");
  });

  it.each(["cta", "description", "visibleToOrganizationId"] as const)(
    "rejects a row missing `%s`",
    (field) => {
      const { [field]: _omitted, ...rest } = validRowFields;
      const model = new TierModelFactory().create("SYSTEM").update(rest);

      expect(model.validate().success).toBe(false);
    }
  );
});

describe("TierEntitlementsSchema (#214)", () => {
  it("accepts the fail-closed shape and a permissive shape", () => {
    expect(
      TierEntitlementsSchema.safeParse({
        builtinToolpacks: [],
        customToolpacks: false,
        customRbac: false,
        advancedViewFilters: false,
        allowedModels: {},
        byoModelCredentials: false,
      }).success
    ).toBe(true);
    expect(
      TierEntitlementsSchema.safeParse({
        builtinToolpacks: ["data_query", "statistics", "web_search"],
        customToolpacks: true,
        customRbac: true,
        advancedViewFilters: false,
        allowedModels: { agent: ["claude-opus-4-8"] },
        byoModelCredentials: true,
      }).success
    ).toBe(true);
  });

  it("rejects non-string allowlist entries and missing fields", () => {
    expect(
      TierEntitlementsSchema.safeParse({
        builtinToolpacks: [42],
        customToolpacks: true,
      }).success
    ).toBe(false);
    expect(
      TierEntitlementsSchema.safeParse({ builtinToolpacks: [] }).success
    ).toBe(false);
  });
});

describe("AllowedModelsSchema (#1177)", () => {
  it("accepts {} and a partial per-role map", () => {
    expect(AllowedModelsSchema.safeParse({}).success).toBe(true);
    expect(
      AllowedModelsSchema.safeParse({
        agent: ["claude-haiku-4-5-20251001", "claude-opus-4-8"],
        chart_codegen: [],
      }).success
    ).toBe(true);
  });

  it("rejects a key that isn't a model role", () => {
    expect(
      AllowedModelsSchema.safeParse({ assistant: ["claude-opus-4-8"] }).success
    ).toBe(false);
  });

  it("rejects an empty id and a non-array value", () => {
    expect(AllowedModelsSchema.safeParse({ agent: [""] }).success).toBe(false);
    expect(
      AllowedModelsSchema.safeParse({ agent: "claude-opus-4-8" }).success
    ).toBe(false);
  });

  it.each(["allowedModels", "byoModelCredentials"] as const)(
    "the entitlements and the row both require `%s`",
    (field) => {
      const { [field]: _e, ...entitlements } = validPolicy.entitlements;
      expect(TierEntitlementsSchema.safeParse(entitlements).success).toBe(
        false
      );
      const { [field]: _r, ...rest } = validRowFields;
      expect(
        new TierModelFactory().create("SYSTEM").update(rest).validate().success
      ).toBe(false);
    }
  );
});

describe("TierPolicySchema.entitlements (#214)", () => {
  it("requires entitlements on the policy", () => {
    expect(TierPolicySchema.safeParse(validPolicy).success).toBe(true);

    const { entitlements: _entitlements, ...withoutEntitlements } = validPolicy;
    expect(TierPolicySchema.safeParse(withoutEntitlements).success).toBe(false);
  });
});

// ── #498 — the un-charged agent-turn ceiling fields ───────────────────

const validRowParseable = () =>
  new TierModelFactory().create("SYSTEM").update(validRowFields).toJSON();

describe("agent turn ceiling fields (#498)", () => {
  it("TierPolicySchema requires agentTurns (top-level, not a cost class) and accepts nulls", () => {
    expect(TierPolicySchema.safeParse(validPolicy).success).toBe(true);
    expect(validPolicy.agentTurns).toBeDefined();
    expect(
      TierPolicySchema.safeParse({
        ...validPolicy,
        agentTurns: { perMin: null, perDay: null },
      }).success
    ).toBe(true);
    const { agentTurns: _omitted, ...withoutTurns } = validPolicy;
    expect(TierPolicySchema.safeParse(withoutTurns).success).toBe(false);
  });

  it("TierSchema rejects negative turn ceilings and accepts nulls", () => {
    expect(
      TierSchema.safeParse({
        ...validRowParseable(),
        agentTurnsPerMin: -1,
      }).success
    ).toBe(false);
    expect(
      TierSchema.safeParse({
        ...validRowParseable(),
        agentTurnsPerMin: null,
        agentTurnsPerDay: null,
      }).success
    ).toBe(true);
  });
});

describe("TierEntitlementsSchema (#622 customRbac)", () => {
  it("requires customRbac alongside customToolpacks + builtinToolpacks", () => {
    expect(
      TierEntitlementsSchema.safeParse({
        builtinToolpacks: [],
        customToolpacks: false,
        customRbac: true,
        advancedViewFilters: false,
        allowedModels: {},
        byoModelCredentials: false,
      }).success
    ).toBe(true);
    // Missing customRbac is rejected (fail-closed contract, no implicit default).
    expect(
      TierEntitlementsSchema.safeParse({
        builtinToolpacks: [],
        customToolpacks: false,
      }).success
    ).toBe(false);
  });
});
