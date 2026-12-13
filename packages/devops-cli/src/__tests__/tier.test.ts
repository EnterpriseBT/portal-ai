/**
 * `tier apply` (#218) — the Stripe seams (slice 2) and the apply command
 * (slice 3): diff computation, dry-run purity, fail-closed resolution,
 * converge-declared-only, guard + per-slug audit.
 */

import { jest } from "@jest/globals";

import {
  cliEnvMockModule,
  resetCliEnvMocks,
  mocks,
  BUILTIN_ENVIRONMENTS,
  EnvNotConfiguredError,
  EnvConfirmationRequiredError,
} from "./helpers/cli-env-mock.js";

jest.unstable_mockModule("@portalai/cli-env", () => cliEnvMockModule());

// Mock the drizzle/postgres layer so `createTierStore` (and thus
// `openEnvTierStore`) builds without a live database. Only the teardown
// tests exercise this path — every other case injects the store seam. The
// postgres client's `end()` is the spy the teardown tests assert against.
const pgEnd = jest.fn<() => Promise<void>>();
jest.unstable_mockModule("postgres", () => ({
  default: jest.fn(() => ({ end: pgEnd })),
}));
jest.unstable_mockModule("drizzle-orm/postgres-js", () => ({
  drizzle: jest.fn(() => ({})),
}));

// #311: converging tier rows changes the pricing page, so a non-dry-run
// apply with changes asks for a site rebuild. Mocked to assert the hook.
const mockFireSiteRebuild = jest.fn<(reason: string) => Promise<void>>();
jest.unstable_mockModule("../github-dispatch.js", () => ({
  fireSiteRebuild: mockFireSiteRebuild,
}));

const { resolveStripeKey, TierApplyMissingPricesError } =
  await import("../stripe.js");
const { exitCodeFor, jsonError } = await import("../output.js");
const { lookupKey } = await import("../catalog.js");
const {
  tierApply,
  tierCreate,
  tierUpdate,
  tierDescription,
  buildTierCreateValues,
  buildTierUpdateSets,
  computeTierChanges,
  insertValuesFor,
  updateSetsFor,
  openEnvTierStore,
  CONVERGED_POLICY_FIELDS,
  TierAlreadyExistsError,
  TierNotFoundError,
  parseAllowedModelsFlag,
  parseBooleanFlag,
  TierSubscribeNeedsPriceError,
  unknownModelWarnings,
  TierPriceInUseError,
  TierPublicNotScopableError,
  TierCatalogManagedError,
  parseEnumFlag,
} = await import("../commands/tier.js");
const { TIER_CATALOG, TIER_CATALOG_BY_SLUG, TierCatalogEntrySchema } =
  await import("@portalai/core/registries");
const { TierCtaSchema, OverageSchema } = await import("@portalai/core/models");

const local = BUILTIN_ENVIRONMENTS["local"];
const appDev = BUILTIN_ENVIRONMENTS["app-dev"];

// ── Fixtures ──────────────────────────────────────────────────────────

const CATALOG_STANDARD = TIER_CATALOG_BY_SLUG.get("standard")!;

/** A live `tiers` row matching the catalog's standard entry exactly. */
const standardRow = (over: Record<string, unknown> = {}) => ({
  id: "row-standard",
  slug: "standard",
  displayName: CATALOG_STANDARD.displayName,
  periodKind: CATALOG_STANDARD.periodKind,
  periodAnchorDay: CATALOG_STANDARD.periodAnchorDay,
  overage: CATALOG_STANDARD.overage,
  freeUnitsPerPeriod: CATALOG_STANDARD.freeUnitsPerPeriod,
  freeRatePerMin: CATALOG_STANDARD.freeRatePerMin,
  meteredUnitsPerPeriod: CATALOG_STANDARD.meteredUnitsPerPeriod,
  meteredRatePerMin: CATALOG_STANDARD.meteredRatePerMin,
  expensiveUnitsPerPeriod: CATALOG_STANDARD.expensiveUnitsPerPeriod,
  expensiveRatePerMin: CATALOG_STANDARD.expensiveRatePerMin,
  agentTurnsPerMin: CATALOG_STANDARD.agentTurnsPerMin,
  agentTurnsPerDay: CATALOG_STANDARD.agentTurnsPerDay,
  perToolCaps: CATALOG_STANDARD.perToolCaps,
  stripePriceId: null,
  selectable: CATALOG_STANDARD.selectable,
  builtinToolpacks: [...CATALOG_STANDARD.builtinToolpacks],
  customToolpacks: CATALOG_STANDARD.customToolpacks,
  // #701: the seat cap and custom-RBAC entitlement are catalog-owned too.
  customRbac: CATALOG_STANDARD.customRbac,
  advancedViewFilters: CATALOG_STANDARD.advancedViewFilters,
  // #1177: AI model entitlements (catalog-owned).
  allowedModels: CATALOG_STANDARD.allowedModels,
  byoModelCredentials: CATALOG_STANDARD.byoModelCredentials,
  maxSeats: CATALOG_STANDARD.maxSeats,
  cta: CATALOG_STANDARD.cta,
  // #311: marketing-site fields (catalog-owned).
  public: CATALOG_STANDARD.public,
  displayOrder: CATALOG_STANDARD.displayOrder,
  description: null,
  visibleToOrganizationId: null,
  ...over,
});

/** A purchasable catalog entry for lookup-key scenarios. */
const proEntry = (over: Record<string, unknown> = {}) => ({
  ...CATALOG_STANDARD,
  slug: "pro",
  displayName: "Pro",
  stripeLookupKey: "pro",
  ...over,
});

/** In-memory TierStore: records applyChanges calls. */
const fakeStore = (rows: ReturnType<typeof standardRow>[]) => {
  const applied: unknown[][] = [];
  const store = {
    readAll: jest.fn(async () => rows as never),
    applyChanges: jest.fn(async (changes: unknown[]) => {
      applied.push(changes);
    }),
    close: jest.fn(async () => {}),
  };
  return { store, applied, factory: jest.fn(async () => store as never) };
};

const ORIGINAL_KEY = process.env.STRIPE_SECRET_KEY;
beforeEach(() => {
  resetCliEnvMocks();
  mockFireSiteRebuild.mockReset();
  mockFireSiteRebuild.mockResolvedValue(undefined);
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
});
afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = ORIGINAL_KEY;
});

// ── spec case 8 — resolveStripeKey (slice 2) ──────────────────────────

describe("resolveStripeKey (#218)", () => {
  it("local (aws: null) reads STRIPE_SECRET_KEY from the process env", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_local_123";
    await expect(resolveStripeKey(local as never)).resolves.toBe(
      "sk_test_local_123"
    );
  });

  it("local without the env var typed-throws EnvNotConfiguredError", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    await expect(resolveStripeKey(local as never)).rejects.toBeInstanceOf(
      EnvNotConfiguredError
    );
  });

  it("aws env delegates to the secret reader with the catalog leaf name", async () => {
    const readSecret = jest.fn(async () => "sk_test_appdev_456");
    await expect(
      resolveStripeKey(appDev as never, readSecret as never)
    ).resolves.toBe("sk_test_appdev_456");
    expect(readSecret).toHaveBeenCalledWith(appDev, "stripe-secret-key");
  });
});

// ── the config-catalog pin (slice 2) ──────────────────────────────────

describe("STRIPE_SECRET_KEY config-catalog entry (#218)", () => {
  it("resolves as a Secrets Manager entry with the stripe-secret-key leaf", () => {
    const entry = lookupKey("STRIPE_SECRET_KEY");
    expect(entry.kind).toBe("secret");
    expect(entry.name).toBe("stripe-secret-key");
  });
});

describe("TierApplyMissingPricesError (#218)", () => {
  it("names every missing lookup key and the runbook", () => {
    const err = new TierApplyMissingPricesError(["pro", "scale"]);
    expect(err.missingLookupKeys).toEqual(["pro", "scale"]);
    expect(err.message).toContain("pro");
    expect(err.message).toContain("scale");
    expect(err.message).toMatch(/create the price/i);
  });

  it("carries a typed code → exit 8 + non-UNKNOWN --json envelope (#254)", () => {
    const err = new TierApplyMissingPricesError(["pro"]);
    expect(err.code).toBe("TIER_APPLY_MISSING_PRICES");
    expect(exitCodeFor(err)).toBe(8);
    const env = JSON.parse(jsonError(err));
    expect(env.error.code).toBe("TIER_APPLY_MISSING_PRICES");
    expect(env.error.code).not.toBe("UNKNOWN");
  });
});

// ── spec case 3 — dry-run purity ──────────────────────────────────────

describe("tierApply --dry-run (#218 case 3)", () => {
  it("computes the diff with NO guard, NO writes, NO audit", async () => {
    const { store, factory } = fakeStore([
      standardRow({ selectable: false }), // drifted
      standardRow({ id: "row-ent", slug: "enterprise-x" }), // undeclared
    ]);

    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(result.dryRun).toBe(true);
    const standard = result.changes.find((c) => c.slug === "standard")!;
    expect(standard.action).toBe("update");
    expect(standard.fields).toEqual({
      selectable: { from: false, to: true },
    });
    expect(result.unmanaged).toEqual(["enterprise-x"]);

    expect(mocks.assertOperationAllowed).not.toHaveBeenCalled();
    expect(store.applyChanges).not.toHaveBeenCalled();
    expect(mocks.recordAudit).not.toHaveBeenCalled();
    expect(store.close).toHaveBeenCalled();
  });
});

// ── spec case 4 — fail-closed on missing prices ───────────────────────

describe("tierApply missing lookup keys (#218 case 4)", () => {
  it("throws TierApplyMissingPricesError before any DB contact", async () => {
    const { factory } = fakeStore([]);
    const resolvePrices = jest.fn(async () => new Map<string, string>());

    await expect(
      tierApply(
        local as never,
        {},
        {
          catalog: [proEntry()] as never,
          resolvePrices: resolvePrices as never,
          store: factory as never,
        }
      )
    ).rejects.toBeInstanceOf(TierApplyMissingPricesError);

    expect(resolvePrices).toHaveBeenCalledWith("sk_test_fixture", ["pro"]);
    expect(factory).not.toHaveBeenCalled(); // no DB contact
  });
});

// ── spec case 5 — field-level convergence ─────────────────────────────

describe("tierApply convergence (#218 case 5)", () => {
  it("adopts the resolved price id and diffs jsonb fields", async () => {
    const { store, factory } = fakeStore([
      standardRow({
        id: "row-pro",
        slug: "pro",
        displayName: "Pro",
        stripePriceId: null,
        builtinToolpacks: ["data_query"], // narrower than catalog
      }),
    ]);
    const resolvePrices = jest.fn(
      async () => new Map([["pro", "price_env_123"]])
    );

    const result = await tierApply(
      local as never,
      { yes: true },
      {
        catalog: [proEntry()] as never,
        resolvePrices: resolvePrices as never,
        store: factory as never,
      }
    );

    const pro = result.changes.find((c) => c.slug === "pro")!;
    expect(pro.action).toBe("update");
    expect(pro.fields.stripePriceId).toEqual({
      from: null,
      to: "price_env_123",
    });
    expect(pro.fields.builtinToolpacks).toEqual({
      from: ["data_query"],
      to: [...CATALOG_STANDARD.builtinToolpacks],
    });
    expect(store.applyChanges).toHaveBeenCalledTimes(1);
  });

  // #311: a live row that predates the marketing site (is_public=false,
  // display_order=0) is flipped public by apply — the "no code change to
  // publish a tier" acceptance criterion.
  it("converges public/displayOrder from the catalog (#311)", async () => {
    const { factory } = fakeStore([
      standardRow({ public: false, displayOrder: 0 }),
    ]);

    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    const standard = result.changes.find((c) => c.slug === "standard")!;
    expect(standard.action).toBe("update");
    expect(standard.fields.public).toEqual({
      from: false,
      to: CATALOG_STANDARD.public,
    });
    expect(standard.fields.displayOrder).toEqual({
      from: 0,
      to: CATALOG_STANDARD.displayOrder,
    });
  });

  it("a null stripeLookupKey converges stripe_price_id back to NULL", async () => {
    const { factory } = fakeStore([
      standardRow({ stripePriceId: "price_stale_999" }),
    ]);

    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    const standard = result.changes.find((c) => c.slug === "standard")!;
    expect(standard.fields.stripePriceId).toEqual({
      from: "price_stale_999",
      to: null,
    });
  });

  it("an absent row becomes an insert carrying every converged field", async () => {
    const { factory } = fakeStore([]);

    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    const standard = result.changes.find((c) => c.slug === "standard")!;
    expect(standard.action).toBe("insert");
    expect(standard.fields.displayName).toEqual({
      from: null,
      to: "Standard",
    });
    expect(standard.fields.selectable).toEqual({ from: null, to: true });
    expect(standard.stripePriceId).toBeNull();
  });
});

describe("tierApply converges seats and custom RBAC (#701)", () => {
  it("an insert carries the catalog's maxSeats and customRbac", async () => {
    const { factory } = fakeStore([]);
    const result = await tierApply(
      local as never,
      { dryRun: true },
      {
        store: factory as never,
        catalog: [
          { ...CATALOG_STANDARD, maxSeats: 25, customRbac: true },
        ] as never,
      }
    );
    const change = result.changes.find((c) => c.slug === "standard")!;
    expect(change.action).toBe("insert");
    expect(change.fields.maxSeats).toEqual({ from: null, to: 25 });
    expect(change.fields.customRbac).toEqual({ from: null, to: true });
  });

  it("a drifted row is updated back to the catalog (was a permanent noop)", async () => {
    const { factory } = fakeStore([
      standardRow({ maxSeats: null, customRbac: !CATALOG_STANDARD.customRbac }),
    ]);
    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );
    const change = result.changes.find((c) => c.slug === "standard")!;
    expect(change.action).toBe("update");
    expect(change.fields.maxSeats).toEqual({
      from: null,
      to: CATALOG_STANDARD.maxSeats,
    });
    expect(change.fields.customRbac).toEqual({
      from: !CATALOG_STANDARD.customRbac,
      to: CATALOG_STANDARD.customRbac,
    });
  });
});

describe("tierApply converges advanced view filters (#644)", () => {
  it("an insert carries the catalog's advancedViewFilters", async () => {
    const { factory } = fakeStore([]);
    const result = await tierApply(
      local as never,
      { dryRun: true },
      {
        store: factory as never,
        catalog: [{ ...CATALOG_STANDARD, advancedViewFilters: true }] as never,
      }
    );
    const change = result.changes.find((c) => c.slug === "standard")!;
    expect(change.action).toBe("insert");
    expect(change.fields.advancedViewFilters).toEqual({ from: null, to: true });
  });

  it("a drifted row is updated back to the catalog", async () => {
    const { factory } = fakeStore([
      standardRow({
        advancedViewFilters: !CATALOG_STANDARD.advancedViewFilters,
      }),
    ]);
    const result = await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );
    const change = result.changes.find((c) => c.slug === "standard")!;
    expect(change.action).toBe("update");
    expect(change.fields.advancedViewFilters).toEqual({
      from: !CATALOG_STANDARD.advancedViewFilters,
      to: CATALOG_STANDARD.advancedViewFilters,
    });
  });
});

describe("tierApply converges AI model entitlements (#1177)", () => {
  it("an insert carries the catalog's allowedModels and byoModelCredentials", () => {
    const pro = TIER_CATALOG_BY_SLUG.get("pro")!;
    const { changes } = computeTierChanges([pro] as never, [], new Map());
    expect(changes[0].fields.allowedModels.to).toEqual(pro.allowedModels);
    expect(changes[0].fields.byoModelCredentials.to).toBe(true);
  });

  it("a drifted allowedModels is updated back to the catalog", () => {
    const { changes } = computeTierChanges(
      [CATALOG_STANDARD] as never,
      [
        standardRow({
          allowedModels: { agent: ["claude-opus-4-8"] },
          byoModelCredentials: true,
        }) as never,
      ],
      new Map()
    );
    expect(changes[0].action).toBe("update");
    expect(changes[0].fields.allowedModels).toEqual({
      from: { agent: ["claude-opus-4-8"] },
      to: {},
    });
    expect(changes[0].fields.byoModelCredentials).toEqual({
      from: true,
      to: false,
    });
  });

  it("a custom tier is created with each role's default only", () => {
    const values = buildTierCreateValues({
      slug: "acme_enterprise",
      displayName: "Acme",
    });
    expect(values.allowedModels).toEqual({});
    expect(values.byoModelCredentials).toBe(false);
  });
});

describe("custom-tier AI model flags (#1177)", () => {
  it("--allowed-models parses a per-role map", () => {
    expect(
      parseAllowedModelsFlag('{"agent":["gpt-oss-120b","qwen3-27b"]}')
    ).toEqual({ agent: ["gpt-oss-120b", "qwen3-27b"] });
  });

  it("--allowed-models refuses invalid JSON, naming the problem", () => {
    expect(() => parseAllowedModelsFlag("{agent:")).toThrow(/JSON/);
  });

  it("--allowed-models refuses a key that isn't a model role", () => {
    expect(() =>
      parseAllowedModelsFlag('{"assistant":["gpt-oss-120b"]}')
    ).toThrow(/assistant|role/);
  });

  it("--allowed-models refuses __proto__ and constructor keys (#1177 adversarial)", () => {
    // JSON.parse makes "__proto__" an own key, and the schema silently drops
    // it, so `tier update` used to exit 0 and wipe the tier's lists.
    expect(() =>
      parseAllowedModelsFlag('{"__proto__":{"agent":["claude-opus-4-8"]}}')
    ).toThrow(/__proto__/);
    expect(() =>
      parseAllowedModelsFlag('{"constructor":["claude-opus-4-8"]}')
    ).toThrow(/constructor/);
    expect(({} as Record<string, unknown>).agent).toBeUndefined();
  });

  it("--allowed-models refuses a value that isn't an object", () => {
    expect(() => parseAllowedModelsFlag('["claude-opus-4-8"]')).toThrow(/role/);
    expect(() => parseAllowedModelsFlag("null")).toThrow(/role/);
  });

  it("--byo-model-credentials takes true or false only", () => {
    expect(parseBooleanFlag("true")).toBe(true);
    expect(parseBooleanFlag("false")).toBe(false);
    expect(() => parseBooleanFlag("maybe")).toThrow(/true or false/);
  });

  it("create carries both fields; update writes only the ones given", () => {
    const allowedModels = { agent: ["gpt-oss-120b"] };
    const values = buildTierCreateValues({
      slug: "acme_enterprise",
      displayName: "Acme",
      allowedModels,
      byoModelCredentials: true,
    });
    expect(values.allowedModels).toEqual(allowedModels);
    expect(values.byoModelCredentials).toBe(true);

    const sets = buildTierUpdateSets({
      slug: "acme_enterprise",
      allowedModels,
    });
    expect(sets.allowedModels).toEqual(allowedModels);
    expect(sets).not.toHaveProperty("byoModelCredentials");
    expect(sets).not.toHaveProperty("displayName");
  });
});

describe("custom-tier feature switches (#1279)", () => {
  it("create leaves both switches off unless a flag turns one on", () => {
    const off = buildTierCreateValues({
      slug: "acme_enterprise",
      displayName: "Acme",
    });
    expect(off.advancedViewFilters).toBe(false);
    expect(off.customRbac).toBe(false);

    const on = buildTierCreateValues({
      slug: "acme_enterprise",
      displayName: "Acme",
      advancedViewFilters: true,
    });
    expect(on.advancedViewFilters).toBe(true);
    expect(on.customRbac).toBe(false);
  });

  it("update writes only the switch given", () => {
    const sets = buildTierUpdateSets({
      slug: "acme_enterprise",
      customRbac: true,
    });
    expect(sets.customRbac).toBe(true);
    expect(sets).not.toHaveProperty("advancedViewFilters");

    const off = buildTierUpdateSets({
      slug: "acme_enterprise",
      advancedViewFilters: false,
    });
    expect(off.advancedViewFilters).toBe(false);
    expect(off).not.toHaveProperty("customRbac");
  });
});

describe("every catalog field is converged or deliberately excluded (#701)", () => {
  // A new TierCatalogEntry field must either join CONVERGED_POLICY_FIELDS or
  // be named here with why; #584 (maxSeats) and #622 (customRbac) were added
  // to the catalog and silently never reached the DB.
  const NOT_CONVERGED: Record<string, string> = {
    slug: "the row's identity, not a policy field",
    stripeLookupKey: "resolved to stripePriceId, which apply converges",
  };

  it("leaves no catalog field unaccounted for", () => {
    const catalogFields = Object.keys(TierCatalogEntrySchema.shape);
    const converged = new Set<string>(CONVERGED_POLICY_FIELDS);
    const missing = catalogFields.filter(
      (f) => !converged.has(f) && !(f in NOT_CONVERGED)
    );
    expect(missing).toEqual([]);
  });

  it("every converged field is a real catalog field", () => {
    const catalogFields = new Set(Object.keys(TierCatalogEntrySchema.shape));
    expect(
      CONVERGED_POLICY_FIELDS.filter((f) => !catalogFields.has(f))
    ).toEqual([]);
  });
});

// ── spec case 6 — undeclared rows untouched ───────────────────────────

describe("tierApply converge-declared-only (#218 case 6)", () => {
  it("never writes undeclared rows; lists them as unmanaged", async () => {
    const { store, factory } = fakeStore([
      standardRow({ selectable: false }),
      standardRow({
        id: "row-ent",
        slug: "enterprise-acme",
        displayName: "Acme Deal",
      }),
    ]);

    const result = await tierApply(
      local as never,
      { yes: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(result.unmanaged).toEqual(["enterprise-acme"]);
    const written = store.applyChanges.mock.calls[0][0] as {
      slug: string;
    }[];
    expect(written.map((c) => c.slug)).toEqual(["standard"]);
  });
});

// ── spec case 7 — real run: guard once, audit per changed slug ────────

describe("tierApply real run (#218 case 7)", () => {
  it("guards once, applies dirty changes only, audits per changed slug", async () => {
    const { store, factory } = fakeStore([standardRow({ selectable: false })]);

    const result = await tierApply(
      local as never,
      { yes: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(result.dryRun).toBe(false);
    expect(mocks.assertOperationAllowed).toHaveBeenCalledTimes(1);
    expect(mocks.assertOperationAllowed).toHaveBeenCalledWith(
      local,
      expect.objectContaining({ destructive: false, confirmed: true })
    );
    expect(store.applyChanges).toHaveBeenCalledTimes(1);
    expect(mocks.recordAudit).toHaveBeenCalledTimes(1);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        env: "local",
        operator: "portalops",
        command: "tier apply",
        args: expect.objectContaining({
          slug: "standard",
          action: "update",
          fields: ["selectable"],
        }),
      })
    );
  });

  it("an all-noop run needs no guard, writes nothing, audits nothing", async () => {
    const { store, factory } = fakeStore([standardRow()]);

    const result = await tierApply(
      local as never,
      {},
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(result.changes[0].action).toBe("noop");
    expect(mocks.assertOperationAllowed).not.toHaveBeenCalled();
    expect(store.applyChanges).not.toHaveBeenCalled();
    expect(mocks.recordAudit).not.toHaveBeenCalled();
  });
});

// ── insert/update value builders (the real store's row shaping) ───────

describe("insertValuesFor / updateSetsFor (#218)", () => {
  it("insert values stamp id/created/createdBy portalops + all fields", () => {
    const { changes } = computeTierChanges(
      TIER_CATALOG as never,
      [],
      new Map()
    );
    const values = insertValuesFor(changes[0]);
    expect(values.slug).toBe("standard");
    expect(values.createdBy).toBe("portalops");
    expect(typeof values.id).toBe("string");
    expect(typeof values.created).toBe("number");
    expect(values.displayName).toBe("Standard");
    expect(values.selectable).toBe(true);
  });

  it("update sets carry changed fields + updated/updatedBy stamps only", () => {
    const { changes } = computeTierChanges(
      TIER_CATALOG as never,
      [standardRow({ selectable: false }) as never],
      new Map()
    );
    const sets = updateSetsFor(changes[0]);
    expect(sets.selectable).toBe(true);
    expect(sets.updatedBy).toBe("portalops");
    expect(typeof sets.updated).toBe("number");
    expect(sets).not.toHaveProperty("displayName"); // unchanged
    expect(sets).not.toHaveProperty("createdBy");
  });
});

describe("jsonb comparison ignores object key order (#1177)", () => {
  it("a map read back with its keys reordered is no change", () => {
    const caps = {
      web_search: { unitsPerPeriod: 10 },
      geocode: { unitsPerPeriod: 5 },
    };
    const { changes } = computeTierChanges(
      [{ ...CATALOG_STANDARD, perToolCaps: caps }] as never,
      [
        standardRow({
          // Postgres jsonb returns keys in its own order.
          perToolCaps: {
            geocode: { unitsPerPeriod: 5 },
            web_search: { unitsPerPeriod: 10 },
          },
        }) as never,
      ],
      new Map()
    );
    expect(changes[0].action).toBe("noop");
  });

  it("a reordered array is still a change", () => {
    const { changes } = computeTierChanges(
      [CATALOG_STANDARD] as never,
      [
        standardRow({
          builtinToolpacks: [...CATALOG_STANDARD.builtinToolpacks].reverse(),
        }) as never,
      ],
      new Map()
    );
    expect(changes[0].action).toBe("update");
    expect(Object.keys(changes[0].fields)).toEqual(["builtinToolpacks"]);
  });
});

// ── #242 — the default store disposes the tunnel on close ─────────────

describe("openEnvTierStore teardown (#242)", () => {
  /** A fake EnvConnection whose db()/dispose() are spies; `dispose` is the
   *  tunnel teardown the leak omitted. */
  const fakeConnection = () => {
    const dispose = jest.fn(async () => {});
    const handleClose = jest.fn(async () => {});
    const db = jest.fn(async () => ({
      connectionString: "postgres://u:p@localhost:5999/db",
      close: handleClose,
    }));
    const resolve = jest.fn(async (_name: string) => ({
      env: "app-dev",
      kind: "staging",
      apiBaseUrl: "",
      db,
      token: jest.fn(async () => ""),
      dispose,
    }));
    return { resolve, db, dispose };
  };

  beforeEach(() => pgEnd.mockReset().mockResolvedValue(undefined));

  it("close() ends the postgres client AND disposes the connection/tunnel", async () => {
    const order: string[] = [];
    pgEnd.mockImplementation(async () => {
      order.push("client.end");
    });
    const { resolve, dispose } = fakeConnection();
    dispose.mockImplementation(async () => {
      order.push("connection.dispose");
    });

    const store = await openEnvTierStore("app-dev", resolve as never);
    await store.close();

    expect(resolve).toHaveBeenCalledWith("app-dev");
    expect(pgEnd).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    // client closed first, tunnel freed after.
    expect(order).toEqual(["client.end", "connection.dispose"]);
  });

  it("disposes the connection even when the client close rejects (finally)", async () => {
    pgEnd.mockRejectedValue(new Error("pool already ended"));
    const { resolve, dispose } = fakeConnection();

    const store = await openEnvTierStore("app-dev", resolve as never);
    await expect(store.close()).rejects.toThrow("pool already ended");

    expect(dispose).toHaveBeenCalledTimes(1); // tunnel freed regardless
  });
});

// ── #241 — tier create / update / description commands ────────────────

/** In-memory write store: records create/update/description calls. */
const fakeWriteStore = (rows: ReturnType<typeof standardRow>[]) => {
  const store = {
    readAll: jest.fn(async () => rows as never),
    applyChanges: jest.fn(async () => {}),
    createTier: jest.fn(async (_v: Record<string, unknown>) => {}),
    updateTier: jest.fn(
      async (_slug: string, _sets: Record<string, unknown>) => {}
    ),
    setDescription: jest.fn(async (_slug: string, _value: string | null) => {}),
    close: jest.fn(async () => {}),
  };
  return { store, factory: jest.fn(async () => store as never) };
};

// ── spec case 16 — create builds correct values, writes once, audits ──

describe("tierCreate (#241 case 16)", () => {
  it("builds enterprise defaults, writes once, audits", async () => {
    const { store, factory } = fakeWriteStore([]);

    const res = await tierCreate(
      local as never,
      {
        slug: "acme_enterprise",
        displayName: "Acme Enterprise",
        visibleToOrganizationId: "org_acme",
        description: "Tailored.",
      },
      { yes: true },
      { store: factory as never }
    );

    expect(res).toEqual({ slug: "acme_enterprise", action: "insert" });
    expect(store.createTier).toHaveBeenCalledTimes(1);
    const values = store.createTier.mock.calls[0][0] as Record<string, unknown>;
    expect(values).toMatchObject({
      slug: "acme_enterprise",
      displayName: "Acme Enterprise",
      cta: "contact", // default
      overage: "hard-deny", // default
      selectable: true,
      customToolpacks: true,
      meteredUnitsPerPeriod: null, // unlimited default
      visibleToOrganizationId: "org_acme",
      description: "Tailored.",
      createdBy: "portalops",
    });
    expect(values.builtinToolpacks).toEqual(
      expect.arrayContaining(["data_query"])
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ command: "tier create" })
    );
  });

  // ── spec case 17 — create on an existing slug → conflict (exit 9) ────
  it("throws TierAlreadyExistsError (code TIER_ALREADY_EXISTS) on a duplicate slug; no write", async () => {
    const { store, factory } = fakeWriteStore([standardRow()]);

    const err = await tierCreate(
      local as never,
      { slug: "standard", displayName: "Dup" },
      { yes: true },
      { store: factory as never }
    ).catch((e) => e);

    expect(err).toBeInstanceOf(TierAlreadyExistsError);
    expect(err.code).toBe("TIER_ALREADY_EXISTS");
    expect(store.createTier).not.toHaveBeenCalled();
    expect(store.close).toHaveBeenCalled();
  });
});

// ── spec case 18 — update changes only provided fields; 404 on miss ───

describe("tierUpdate (#241 case 18)", () => {
  it("updates only the provided fields + audit stamps", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme_enterprise" }),
    ]);

    const res = await tierUpdate(
      local as never,
      { slug: "acme_enterprise", description: "New copy." },
      { yes: true },
      { store: factory as never }
    );

    expect(res.fields).toEqual(["description"]);
    const [slug, sets] = store.updateTier.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(slug).toBe("acme_enterprise");
    expect(sets).toMatchObject({
      description: "New copy.",
      updatedBy: "portalops",
    });
    expect(sets).not.toHaveProperty("displayName");
  });

  it("a feature switch is written and audited by name (#1279)", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme_enterprise" }),
    ]);

    const res = await tierUpdate(
      local as never,
      { slug: "acme_enterprise", customRbac: true },
      { yes: true },
      { store: factory as never }
    );

    expect(res.fields).toEqual(["customRbac"]);
    const sets = store.updateTier.mock.calls[0][1] as Record<string, unknown>;
    expect(sets.customRbac).toBe(true);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        args: { slug: "acme_enterprise", fields: ["customRbac"] },
      })
    );
  });

  it("throws TierNotFoundError (exit 8) for a missing slug", async () => {
    const { store, factory } = fakeWriteStore([]);

    const err = await tierUpdate(
      local as never,
      { slug: "ghost", cta: "contact" },
      { yes: true },
      { store: factory as never }
    ).catch((e) => e);

    expect(err).toBeInstanceOf(TierNotFoundError);
    expect(err.code).toBe("TIER_NOT_FOUND");
    expect(store.updateTier).not.toHaveBeenCalled();
  });
});

// ── spec case 19 — description set / clear; 404 on miss ───────────────

describe("tierDescription (#241 case 19)", () => {
  it("sets the blurb", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme_enterprise" }),
    ]);

    await tierDescription(
      local as never,
      "acme_enterprise",
      "A tailored plan.",
      { yes: true },
      { store: factory as never }
    );

    expect(store.setDescription).toHaveBeenCalledWith(
      "acme_enterprise",
      "A tailored plan."
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "tier description",
        args: expect.objectContaining({ cleared: false }),
      })
    );
  });

  it("clears the blurb (null)", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme_enterprise" }),
    ]);

    await tierDescription(
      local as never,
      "acme_enterprise",
      null,
      { yes: true },
      { store: factory as never }
    );

    expect(store.setDescription).toHaveBeenCalledWith("acme_enterprise", null);
  });

  it("throws TierNotFoundError for a missing slug", async () => {
    const { store, factory } = fakeWriteStore([]);

    await expect(
      tierDescription(
        local as never,
        "ghost",
        "x",
        { yes: true },
        { store: factory as never }
      )
    ).rejects.toBeInstanceOf(TierNotFoundError);
    expect(store.setDescription).not.toHaveBeenCalled();
  });
});

// ── spec case 20 — the mutation guard fires before any write ──────────

describe("tier write guard (#241 case 20)", () => {
  it("guards the mutation and aborts before writing when the guard throws", async () => {
    mocks.assertOperationAllowed.mockImplementation(() => {
      throw new EnvConfirmationRequiredError("--yes required on app-dev");
    });
    const { store, factory } = fakeWriteStore([]);

    await expect(
      tierCreate(
        appDev as never,
        { slug: "acme_enterprise", displayName: "Acme" },
        {}, // no --yes
        { store: factory as never }
      )
    ).rejects.toBeInstanceOf(EnvConfirmationRequiredError);

    expect(mocks.assertOperationAllowed).toHaveBeenCalledWith(
      appDev,
      expect.objectContaining({ destructive: false, confirmed: false })
    );
    expect(store.createTier).not.toHaveBeenCalled();
    expect(store.close).toHaveBeenCalled(); // finally still runs
  });
});

// ── spec case 21 — convergence set pins ───────────────────────────────

describe("CONVERGED_POLICY_FIELDS (#241 case 21)", () => {
  it("includes cta (catalog-owned) and excludes description/visibility", () => {
    expect(CONVERGED_POLICY_FIELDS).toContain("cta");
    expect(CONVERGED_POLICY_FIELDS).not.toContain("description");
    expect(CONVERGED_POLICY_FIELDS).not.toContain("visibleToOrganizationId");
  });

  // #311: the marketing-site fields are catalog-owned policy.
  it("includes public and displayOrder (#311)", () => {
    expect(CONVERGED_POLICY_FIELDS).toContain("public");
    expect(CONVERGED_POLICY_FIELDS).toContain("displayOrder");
  });

  it("buildTierUpdateSets omits unprovided fields", () => {
    const sets = buildTierUpdateSets({ slug: "x", cta: "contact" });
    expect(sets).toMatchObject({ cta: "contact", updatedBy: "portalops" });
    expect(sets).not.toHaveProperty("description");
    expect(sets).not.toHaveProperty("displayName");
  });

  it("buildTierCreateValues stamps a fresh id + created", () => {
    const v = buildTierCreateValues({ slug: "x", displayName: "X" });
    expect(typeof v.id).toBe("string");
    expect(typeof v.created).toBe("number");
    expect(v.cta).toBe("contact");
  });

  // #311: custom (per-client) tiers are never public — the DB CHECK forbids
  // public + org-scoped, and create defaults must sit below it.
  it("buildTierCreateValues defaults public:false / displayOrder:0 (#311)", () => {
    const v = buildTierCreateValues({
      slug: "acme",
      displayName: "Acme",
      visibleToOrganizationId: "org_acme",
    });
    expect(v.public).toBe(false);
    expect(v.displayOrder).toBe(0);
  });
});

// ── #311 slice 4: the site-rebuild hook on tier convergence ──────────

describe("tierApply site-rebuild dispatch (#311)", () => {
  it("fires once after a non-dry-run apply that changed rows", async () => {
    const { factory } = fakeStore([
      standardRow({ public: false, displayOrder: 0 }),
    ]);

    await tierApply(
      local as never,
      { yes: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(mockFireSiteRebuild).toHaveBeenCalledTimes(1);
    expect(mockFireSiteRebuild.mock.calls[0][0]).toContain("standard");
  });

  it("does not fire on a dry run — nothing was published", async () => {
    const { factory } = fakeStore([
      standardRow({ public: false, displayOrder: 0 }),
    ]);

    await tierApply(
      local as never,
      { dryRun: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(mockFireSiteRebuild).not.toHaveBeenCalled();
  });

  it("does not fire when the diff is empty (every change a noop)", async () => {
    const { factory } = fakeStore([standardRow()]);

    const result = await tierApply(
      local as never,
      { yes: true },
      { store: factory as never, catalog: [CATALOG_STANDARD] as never }
    );

    expect(result.changes.every((c) => c.action === "noop")).toBe(true);
    expect(mockFireSiteRebuild).not.toHaveBeenCalled();
  });
});

describe("--cta / --overage values (#1251)", () => {
  it("accepts every allowed value of both enums", () => {
    for (const v of TierCtaSchema.options) {
      expect(parseEnumFlag(TierCtaSchema)(v)).toBe(v);
    }
    for (const v of OverageSchema.options) {
      expect(parseEnumFlag(OverageSchema)(v)).toBe(v);
    }
  });

  it("refuses anything else, listing the allowed values", () => {
    for (const bad of ["bogus", "", "Contact", " contact"]) {
      expect(() => parseEnumFlag(TierCtaSchema)(bad)).toThrow(
        "must be one of: subscribe, contact, none"
      );
    }
    expect(() => parseEnumFlag(OverageSchema)("soft")).toThrow(
      "must be one of: hard-deny, soft-alert"
    );
  });
});

describe("a subscribe card needs a price before any write (#1251)", () => {
  // tiers_cta_price_check enforced this at the DB, so the CLI exited 1
  // (UNKNOWN) with the generated SQL. It's a usage error: exit 2, no write.
  it("create --cta subscribe with no price is refused, nothing written", async () => {
    const { store, factory } = fakeWriteStore([]);
    const err = await tierCreate(
      local as never,
      { slug: "acme", displayName: "Acme", cta: "subscribe" },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierSubscribeNeedsPriceError);
    expect((err as Error).message).toMatch(/--stripe-price-id/);
    expect(exitCodeFor(err)).toBe(2);
    expect(store.createTier).not.toHaveBeenCalled();
  });

  it("create --cta subscribe with a price goes through", async () => {
    const { store, factory } = fakeWriteStore([]);
    await tierCreate(
      local as never,
      {
        slug: "acme",
        displayName: "Acme",
        cta: "subscribe",
        stripePriceId: "price_123",
      },
      { yes: true },
      { store: factory as never }
    );
    expect(store.createTier).toHaveBeenCalledTimes(1);
  });

  it("update to subscribe on a row with no price is refused", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme", cta: "contact", stripePriceId: null }),
    ]);
    const err = await tierUpdate(
      local as never,
      { slug: "acme", cta: "subscribe" },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierSubscribeNeedsPriceError);
    expect(store.updateTier).not.toHaveBeenCalled();
  });

  it("update to subscribe keeps a price already on the row", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme", cta: "contact", stripePriceId: "price_1" }),
    ]);
    await tierUpdate(
      local as never,
      { slug: "acme", cta: "subscribe" },
      { yes: true },
      { store: factory as never }
    );
    expect(store.updateTier).toHaveBeenCalledTimes(1);
  });

  it("create refuses before the env guard or any store opens (#1251 review)", async () => {
    const factory = jest.fn(async () => {
      throw new Error("store must not open");
    });
    const err = await tierCreate(
      appDev as never,
      { slug: "acme", displayName: "Acme", cta: "subscribe" },
      {},
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierSubscribeNeedsPriceError);
    expect(factory).not.toHaveBeenCalled();
    expect(mocks.assertOperationAllowed).not.toHaveBeenCalled();
  });

  // Not reachable from the CLI today (--stripe-price-id refuses a blank
  // value and has no clear form); pins the rule for any other caller.
  it("clearing the price on a subscribe row is refused", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "acme", cta: "subscribe", stripePriceId: "price_1" }),
    ]);
    const err = await tierUpdate(
      local as never,
      { slug: "acme", stripePriceId: null },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierSubscribeNeedsPriceError);
    expect(store.updateTier).not.toHaveBeenCalled();
  });
});

describe("--allowed-models ids outside the built-in catalog warn (#1253)", () => {
  it("unknownModelWarnings: one line per unknown id, naming its roles", () => {
    const w = unknownModelWarnings({
      agent: ["claude-opsu-4-8", "claude-opus-4-8", "claude-opsu-4-8"],
      chart_codegen: ["claude-opsu-4-8", "my-custom-model"],
    });
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/"claude-opsu-4-8" \(agent, chart_codegen\)/);
    expect(w[1]).toMatch(/"my-custom-model" \(chart_codegen\)/);
    // Says it can't see the env's own catalog.
    expect(w[0]).toMatch(/built-in list only/);
  });

  it("built-in ids, {} and no flag → none", () => {
    expect(
      unknownModelWarnings({
        agent: ["claude-opus-4-8"],
        chart_codegen: ["claude-haiku-4-5-20251001"],
      })
    ).toEqual([]);
    expect(unknownModelWarnings({})).toEqual([]);
    expect(unknownModelWarnings(undefined)).toEqual([]);
  });

  it("create: warns on stderr, adds warnings, still writes", async () => {
    const { store, factory } = fakeWriteStore([]);
    const warn = jest.fn<(line: string) => void>();
    const res = await tierCreate(
      local as never,
      {
        slug: "acme",
        displayName: "Acme",
        allowedModels: { agent: ["claude-opsu-4-8"] },
      },
      { yes: true },
      { store: factory as never, warn }
    );
    expect(store.createTier).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/^warning: .*claude-opsu-4-8/);
    expect(res).toMatchObject({
      warnings: [expect.stringMatching(/claude-opsu-4-8/)],
    });
  });

  it("update: warns and writes; built-in ids add no warnings key", async () => {
    const { store, factory } = fakeWriteStore([standardRow({ slug: "acme" })]);
    const warn = jest.fn<(line: string) => void>();
    const bad = await tierUpdate(
      local as never,
      { slug: "acme", allowedModels: { agent: ["claude-opsu-4-8"] } },
      { yes: true },
      { store: factory as never, warn }
    );
    expect(store.updateTier).toHaveBeenCalledTimes(1);
    expect(bad).toHaveProperty("warnings");
    const good = await tierUpdate(
      local as never,
      { slug: "acme", allowedModels: { agent: ["claude-opus-4-8"] } },
      { yes: true },
      { store: factory as never, warn }
    );
    expect(good).not.toHaveProperty("warnings");
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("#1253 review: warnings come before the guard and the write", () => {
  it("create: the warning prints even when the store never opens", async () => {
    const factory = jest.fn(async () => {
      throw new Error("store down");
    });
    const warn = jest.fn<(line: string) => void>();
    await tierCreate(
      local as never,
      {
        slug: "acme",
        displayName: "Acme",
        allowedModels: { agent: ["claude-opsu-4-8"] },
      },
      { yes: true },
      { store: factory as never, warn }
    ).catch(() => undefined);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("update: the warning prints before a guard refusal", async () => {
    mocks.assertOperationAllowed.mockImplementationOnce(() => {
      throw Object.assign(new Error("needs --yes"), {
        code: "ENV_CONFIRMATION_REQUIRED",
      });
    });
    const { factory } = fakeWriteStore([standardRow({ slug: "acme" })]);
    const warn = jest.fn<(line: string) => void>();
    const err = await tierUpdate(
      appDev as never,
      { slug: "acme", allowedModels: { agent: ["claude-opsu-4-8"] } },
      {},
      { store: factory as never, warn }
    ).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("ENV_CONFIRMATION_REQUIRED");
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("tier rules checked before the write (#1255)", () => {
  const custom = (over: Record<string, unknown> = {}) =>
    standardRow({ slug: "acme", public: false, stripePriceId: null, ...over });

  it("update to a price another live tier holds → TIER_PRICE_IN_USE (9), nothing written", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "plus", stripePriceId: "price_plus" }),
      custom(),
    ]);
    const err = await tierUpdate(
      local as never,
      { slug: "acme", stripePriceId: "price_plus" },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierPriceInUseError);
    expect((err as Error).message).toMatch(/plus/);
    expect(exitCodeFor(err)).toBe(9);
    expect(store.updateTier).not.toHaveBeenCalled();
  });

  it("create with a price another tier holds is refused too", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "plus", stripePriceId: "price_plus" }),
    ]);
    const err = await tierCreate(
      local as never,
      { slug: "acme", displayName: "Acme", stripePriceId: "price_plus" },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierPriceInUseError);
    expect(store.createTier).not.toHaveBeenCalled();
  });

  it("re-sending the tier's own price is fine", async () => {
    const { store, factory } = fakeWriteStore([
      custom({ stripePriceId: "price_acme" }),
    ]);
    await tierUpdate(
      local as never,
      { slug: "acme", stripePriceId: "price_acme" },
      { yes: true },
      { store: factory as never }
    );
    expect(store.updateTier).toHaveBeenCalledTimes(1);
  });

  it("--visible-to-org on a public tier → TIER_PUBLIC_NOT_SCOPABLE (2), nothing written", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "standard", public: true }),
    ]);
    const err = await tierUpdate(
      local as never,
      { slug: "standard", visibleToOrganizationId: "org_1" },
      { yes: true },
      { store: factory as never }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TierPublicNotScopableError);
    expect(exitCodeFor(err)).toBe(2);
    expect(store.updateTier).not.toHaveBeenCalled();
  });

  // #1279: tier apply converges these fields on a catalog tier, so an update
  // there would be reverted on the next apply with no warning.
  it.each([
    [{ customRbac: true }, "customRbac"],
    [{ advancedViewFilters: true }, "advancedViewFilters"],
    [{ byoModelCredentials: true }, "byoModelCredentials"],
    [{ cta: "contact" as const }, "cta"],
  ])(
    "a catalog-managed field on a catalog tier → TIER_CATALOG_MANAGED (2), nothing opened (%j)",
    async (fields, name) => {
      const { store, factory } = fakeWriteStore([
        standardRow({ slug: "standard" }),
      ]);
      const err = await tierUpdate(
        local as never,
        { slug: "standard", ...fields },
        { yes: true },
        { store: factory as never }
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TierCatalogManagedError);
      expect((err as Error).message).toContain(name);
      expect(exitCodeFor(err)).toBe(2);
      expect(factory).not.toHaveBeenCalled();
      expect(store.updateTier).not.toHaveBeenCalled();
    }
  );

  it("a field the catalog leaves alone still updates a catalog tier", async () => {
    const { store, factory } = fakeWriteStore([
      standardRow({ slug: "standard" }),
    ]);
    await tierUpdate(
      local as never,
      { slug: "standard", description: "Our starter plan." },
      { yes: true },
      { store: factory as never }
    );
    expect(store.updateTier).toHaveBeenCalledTimes(1);
  });

  it("--visible-to-org on a non-public tier goes through", async () => {
    const { store, factory } = fakeWriteStore([custom()]);
    await tierUpdate(
      local as never,
      { slug: "acme", visibleToOrganizationId: "org_1" },
      { yes: true },
      { store: factory as never }
    );
    expect(store.updateTier).toHaveBeenCalledTimes(1);
  });
});
