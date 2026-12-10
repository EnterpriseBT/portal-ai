import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ── Mocks ────────────────────────────────────────────────────────────

const mockFindBySlug =
  jest.fn<(slug: string) => Promise<Record<string, unknown> | undefined>>();

const mockFingerprint =
  jest.fn<(opts: { statementTimeoutMs: number }) => Promise<string | null>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      tiers: { findBySlug: mockFindBySlug, changeFingerprint: mockFingerprint },
    },
  },
}));

// #1252: the freshness probe also clears the site-config cache.
jest.unstable_mockModule("../../services/site-config.service.js", () => ({
  SiteConfigService: { clearCache: jest.fn() },
}));

const mockWarn = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    warn: mockWarn,
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { TierService } = await import("../../services/tier.service.js");
const { TierFreshnessService } =
  await import("../../services/tier-freshness.service.js");

// ── Fixtures ─────────────────────────────────────────────────────────

const standardRow = {
  id: "t1",
  created: 1,
  createdBy: "SYSTEM",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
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
  perToolCaps: null,
  stripePriceId: null,
  selectable: true,
  builtinToolpacks: ["data_query", "web_search"],
  customToolpacks: true,
  allowedModels: {},
  byoModelCredentials: false,
};

beforeEach(() => {
  mockFindBySlug.mockReset();
  mockWarn.mockReset();
  TierService.invalidate(); // static cache persists across cases
});

// ── Tests ────────────────────────────────────────────────────────────

describe("TierService.tierPolicyFromRow", () => {
  it("assembles the nested policy; a null charge → null allocation", () => {
    const p = TierService.tierPolicyFromRow(standardRow as never);
    expect(p.tier).toBe("standard");
    expect(p.period).toEqual({ kind: "monthly", anchorDay: 1 });
    expect(p.allocations.free).toEqual({
      unitsPerPeriod: null,
      ratePerMin: null,
    });
    expect(p.allocations.metered).toEqual({
      unitsPerPeriod: 1000,
      ratePerMin: 20,
    });
    expect(p.overage).toBe("hard-deny");
  });

  // ── case 4 (#214) ───────────────────────────────────────────────────
  it("maps the entitlement columns into policy.entitlements, adding the always-entitled packs (#1050)", () => {
    const p = TierService.tierPolicyFromRow(standardRow as never);
    expect(p.entitlements).toEqual({
      builtinToolpacks: [
        "data_query",
        "web_search",
        "help",
        "member_management",
        "tag_management",
      ],
      customToolpacks: true,
      allowedModels: {},
      byoModelCredentials: false,
    });

    // A tier whose stored list is empty (or predates the pack) still gets
    // Help: custom tiers freeze their list at create time.
    const restrictive = TierService.tierPolicyFromRow({
      ...standardRow,
      builtinToolpacks: [],
      customToolpacks: false,
    } as never);
    expect(restrictive.entitlements).toEqual({
      builtinToolpacks: ["help", "member_management", "tag_management"],
      customToolpacks: false,
      allowedModels: {},
      byoModelCredentials: false,
    });
  });

  it("doesn't duplicate an always-entitled pack the row already lists (#1050)", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      builtinToolpacks: ["help", "data_query"],
    } as never);
    expect(p.entitlements.builtinToolpacks).toEqual([
      "help",
      "data_query",
      "member_management",
      "tag_management",
    ]);
  });
});

describe("tierPolicyFromRow model entitlements (#1177)", () => {
  it("maps allowedModels and byoModelCredentials into policy.entitlements", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      allowedModels: { agent: ["claude-opus-4-8"] },
      byoModelCredentials: true,
    } as never);
    expect(p.entitlements.allowedModels).toEqual({
      agent: ["claude-opus-4-8"],
    });
    expect(p.entitlements.byoModelCredentials).toBe(true);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("a malformed stored map fails closed to defaults only, with a warn", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      allowedModels: { assistant: "claude-opus-4-8" },
    } as never);
    expect(p.entitlements.allowedModels).toEqual({});
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "standard" }),
      expect.stringContaining("allowedModels")
    );
  });
});

describe("tierPolicyFromRow keeps the roles it can read (#1177 review)", () => {
  it("drops an unknown role key and keeps the known roles' models", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      allowedModels: {
        agent: ["claude-opus-4-8"],
        retired_role: ["claude-opus-4-8"],
      },
    } as never);
    expect(p.entitlements.allowedModels).toEqual({
      agent: ["claude-opus-4-8"],
    });
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "standard", roles: ["retired_role"] }),
      expect.any(String)
    );
  });

  it("drops a __proto__ key with the warning, keeping the other roles (#1177 adversarial)", () => {
    // The pg driver's JSON.parse makes "__proto__" an own key; the schema
    // used to accept it silently as an empty map.
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      allowedModels: JSON.parse(
        '{"__proto__":["claude-opus-4-8"],"agent":["claude-haiku-4-5-20251001"]}'
      ),
    } as never);
    expect(p.entitlements.allowedModels).toEqual({
      agent: ["claude-haiku-4-5-20251001"],
    });
    expect(
      Object.prototype.hasOwnProperty.call(
        p.entitlements.allowedModels,
        "__proto__"
      )
    ).toBe(false);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "standard", roles: ["__proto__"] }),
      expect.any(String)
    );
  });

  it("a non-object value maps to defaults only", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      allowedModels: ["claude-opus-4-8"],
    } as never);
    expect(p.entitlements.allowedModels).toEqual({});
    expect(mockWarn).toHaveBeenCalled();
  });
});

describe("TierService.resolveTier", () => {
  it("returns the policy for a known slug", async () => {
    mockFindBySlug.mockResolvedValue(standardRow);
    const p = await TierService.resolveTier({ tier: "standard" });
    expect(p.tier).toBe("standard");
    expect(mockFindBySlug).toHaveBeenCalledTimes(1);
  });

  it("caches within the TTL (one fetch for two calls)", async () => {
    mockFindBySlug.mockResolvedValue(standardRow);
    await TierService.resolveTier({ tier: "standard" }, 1000);
    await TierService.resolveTier({ tier: "standard" }, 1001);
    expect(mockFindBySlug).toHaveBeenCalledTimes(1);
  });

  // ── case 5 (#214) ───────────────────────────────────────────────────
  it("carries entitlements through the cache (two reads, one fetch, same shape)", async () => {
    mockFindBySlug.mockResolvedValue(standardRow);
    const first = await TierService.resolveTier({ tier: "standard" }, 1000);
    const second = await TierService.resolveTier({ tier: "standard" }, 1001);

    expect(mockFindBySlug).toHaveBeenCalledTimes(1);
    expect(first.entitlements).toEqual({
      builtinToolpacks: [
        "data_query",
        "web_search",
        "help",
        "member_management",
        "tag_management",
      ],
      customToolpacks: true,
      allowedModels: {},
      byoModelCredentials: false,
    });
    expect(second.entitlements).toEqual(first.entitlements);
  });

  it("falls back to the default tier on an unknown slug and does not throw", async () => {
    mockFindBySlug.mockImplementation(async (slug: string) =>
      slug === "standard" ? standardRow : undefined
    );
    const p = await TierService.resolveTier({ tier: "bogus" });
    expect(p.tier).toBe("standard");
    expect(mockFindBySlug).toHaveBeenCalledWith("bogus");
    expect(mockFindBySlug).toHaveBeenCalledWith("standard");
  });

  it("throws TIER_DEFAULT_MISSING when even the default tier is absent", async () => {
    mockFindBySlug.mockResolvedValue(undefined);
    await expect(
      TierService.resolveTier({ tier: "standard" })
    ).rejects.toMatchObject({ code: "TIER_DEFAULT_MISSING" });
  });

  it("invalidate forces a re-fetch", async () => {
    mockFindBySlug.mockResolvedValue(standardRow);
    await TierService.resolveTier({ tier: "standard" }, 1000);
    TierService.invalidate("standard");
    await TierService.resolveTier({ tier: "standard" }, 1001);
    expect(mockFindBySlug).toHaveBeenCalledTimes(2);
  });
});

describe("TierService.periodIdFor", () => {
  const monthlyAnchor1 = { kind: "monthly" as const, anchorDay: 1 };
  const monthlyAnchor15 = { kind: "monthly" as const, anchorDay: 15 };

  it("yields YYYY-MM for anchorDay=1", () => {
    expect(
      TierService.periodIdFor(monthlyAnchor1, new Date(Date.UTC(2026, 6, 15)))
    ).toBe("2026-07");
  });

  it("shifts to the previous month before the anchor day", () => {
    expect(
      TierService.periodIdFor(monthlyAnchor15, new Date(Date.UTC(2026, 6, 10)))
    ).toBe("2026-06");
    expect(
      TierService.periodIdFor(monthlyAnchor15, new Date(Date.UTC(2026, 6, 20)))
    ).toBe("2026-07");
  });

  it("handles the year boundary", () => {
    expect(
      TierService.periodIdFor(monthlyAnchor15, new Date(Date.UTC(2026, 0, 5)))
    ).toBe("2025-12");
  });

  // ── org-anchor override (#176 Q5) ───────────────────────────────────

  it("null/undefined override falls back to the tier anchor (regression-identical)", () => {
    const at = new Date(Date.UTC(2026, 6, 10));
    expect(TierService.periodIdFor(monthlyAnchor15, at, null)).toBe(
      TierService.periodIdFor(monthlyAnchor15, at)
    );
    expect(TierService.periodIdFor(monthlyAnchor15, at, undefined)).toBe(
      TierService.periodIdFor(monthlyAnchor15, at)
    );
    expect(TierService.periodIdFor(monthlyAnchor1, at, null)).toBe("2026-07");
  });

  it("override 15 straddles the boundary: the 14th is last month's period, the 15th this month's", () => {
    expect(
      TierService.periodIdFor(
        monthlyAnchor1,
        new Date(Date.UTC(2026, 6, 14)),
        15
      )
    ).toBe("2026-06");
    expect(
      TierService.periodIdFor(
        monthlyAnchor1,
        new Date(Date.UTC(2026, 6, 15)),
        15
      )
    ).toBe("2026-07");
  });

  it("override crosses the year boundary like the tier anchor does", () => {
    expect(
      TierService.periodIdFor(
        monthlyAnchor1,
        new Date(Date.UTC(2026, 0, 5)),
        15
      )
    ).toBe("2025-12");
  });
});

// ── #498 — agentTurns mapping ─────────────────────────────────────────

describe("tierPolicyFromRow agentTurns (#498)", () => {
  it("maps the two flat columns into policy.agentTurns", () => {
    const p = TierService.tierPolicyFromRow({
      ...standardRow,
      agentTurnsPerMin: 5,
      agentTurnsPerDay: 13,
    } as never);
    expect(p.agentTurns).toEqual({ perMin: 5, perDay: 13 });

    const unlimited = TierService.tierPolicyFromRow({
      ...standardRow,
      agentTurnsPerMin: null,
      agentTurnsPerDay: null,
    } as never);
    expect(unlimited.agentTurns).toEqual({ perMin: null, perDay: null });
  });
});

describe("a tier write reaches the cache through the freshness probe (#1252)", () => {
  beforeEach(() => {
    TierFreshnessService.resetForTests();
    mockFingerprint.mockReset();
  });

  it("serves the cached policy until a probe sees a change, then re-reads inside the TTL (case 17)", async () => {
    const acme = {
      ...standardRow,
      id: "t9",
      slug: "acme",
      allowedModels: { agent: ["claude-opus-4-8"] },
    };
    mockFindBySlug.mockResolvedValue(acme);
    mockFingerprint.mockResolvedValueOnce("v1");
    await TierFreshnessService.probe(); // baseline

    const before = await TierService.resolveTier({ tier: "acme" });
    expect(before.entitlements.allowedModels.agent).toEqual([
      "claude-opus-4-8",
    ]);

    // The operator shrinks the list; the cache still serves the old policy.
    mockFindBySlug.mockResolvedValue({ ...acme, allowedModels: {} });
    expect(
      (await TierService.resolveTier({ tier: "acme" })).entitlements
        .allowedModels.agent
    ).toEqual(["claude-opus-4-8"]);
    expect(mockFindBySlug).toHaveBeenCalledTimes(1);

    // The next probe sees the write and clears; the next read is fresh.
    mockFingerprint.mockResolvedValueOnce("v2");
    expect(await TierFreshnessService.probe()).toBe(true);
    const after = await TierService.resolveTier({ tier: "acme" });
    expect(mockFindBySlug).toHaveBeenCalledTimes(2);
    expect(after.entitlements.allowedModels.agent ?? []).toEqual([]);
  });

  it("an org moved to another plan resolves that plan at once, no probe needed (case 18)", async () => {
    mockFindBySlug.mockImplementation(async (slug) =>
      slug === "plus"
        ? { ...standardRow, id: "t2", slug: "plus", displayName: "Plus" }
        : standardRow
    );
    expect((await TierService.resolveTier({ tier: "standard" })).tier).toBe(
      "standard"
    );
    expect((await TierService.resolveTier({ tier: "plus" })).tier).toBe("plus");
    expect(mockFingerprint).not.toHaveBeenCalled();
  });
});

describe("a load that began before invalidate isn't cached after it (#1252 review)", () => {
  it("the next resolveTier reads the row again", async () => {
    let release!: (row: Record<string, unknown>) => void;
    mockFindBySlug.mockReturnValueOnce(
      new Promise((r) => {
        release = r;
      })
    );
    const inFlight = TierService.resolveTier({ tier: "standard" });
    TierService.invalidate(); // the probe clears while the old row is in flight
    release(standardRow);
    await inFlight;
    mockFindBySlug.mockResolvedValueOnce(standardRow);
    await TierService.resolveTier({ tier: "standard" });
    expect(mockFindBySlug).toHaveBeenCalledTimes(2);
  });
});
