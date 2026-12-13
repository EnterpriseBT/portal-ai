/**
 * Public site-config contract (#311 slice 3) — the wire shape of
 * `GET /api/public/site-config`. A PRESENTATION snapshot, deliberately NOT
 * TierPolicy: strict schemas so billing internals (charge grid, perToolCaps,
 * period, overage) can never leak into the public contract unnoticed.
 */

import { describe, it, expect } from "@jest/globals";

import {
  PublicSiteTierSchema,
  PublicSiteConfigResponseSchema,
} from "../../contracts/site-config.contract";

const validTier = {
  slug: "pro",
  displayName: "Pro",
  description: "For growing teams.",
  cta: "subscribe",
  displayOrder: 3,
  credits: { metered: null, expensive: 1_000_000 },
  builtinToolpacks: ["data_query", "web_search"],
  customToolpacks: true,
  customRbac: false,
  advancedViewFilters: true,
  seats: 25,
  agentTurns: { perMin: 20, perDay: 200 },
  models: [
    {
      role: "agent",
      models: [
        {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          provider: "anthropic",
        },
      ],
    },
  ],
  ownProviderAccounts: ["anthropic"],
  price: { unitAmount: 4900, currency: "usd", interval: "month" },
};

const validSnapshot = {
  tiers: [validTier],
  generatedAt: "2026-08-03T00:00:00.000Z",
};

describe("PublicSiteConfigResponseSchema (#311)", () => {
  // #1183: the pricing page is a projection of these. Required, with no
  // default: the prod site builds after the API deploy it describes, so a
  // payload without one is a broken API, and the build fails rather than
  // publishing a card that's missing a plan fact.
  it.each(["seats", "agentTurns", "models", "ownProviderAccounts"])(
    "rejects a tier missing %s",
    (field) => {
      const tier: Record<string, unknown> = { ...validTier };
      delete tier[field];
      expect(PublicSiteTierSchema.safeParse(tier).success).toBe(false);
    }
  );

  it("parses a plan that offers no own provider accounts and unlimited seats", () => {
    const parsed = PublicSiteTierSchema.parse({
      ...validTier,
      seats: null,
      agentTurns: { perMin: null, perDay: null },
      ownProviderAccounts: [],
    });
    expect(parsed.ownProviderAccounts).toEqual([]);
    expect(parsed.seats).toBeNull();
  });

  // The app's model picker owns retirement dates; the site shows no dates.
  it("rejects a model carrying retiresOn", () => {
    const models = [
      {
        role: "agent",
        models: [{ ...validTier.models[0].models[0], retiresOn: null }],
      },
    ];
    expect(
      PublicSiteTierSchema.safeParse({ ...validTier, models }).success
    ).toBe(false);
  });

  it("rejects an unknown provider or role", () => {
    expect(
      PublicSiteTierSchema.safeParse({
        ...validTier,
        ownProviderAccounts: ["acme-llm"],
      }).success
    ).toBe(false);
    expect(
      PublicSiteTierSchema.safeParse({
        ...validTier,
        models: [{ role: "nope", models: [] }],
      }).success
    ).toBe(false);
  });

  it("parses a full snapshot", () => {
    const parsed = PublicSiteConfigResponseSchema.parse(validSnapshot);
    expect(parsed.tiers[0].slug).toBe("pro");
    expect(parsed.tiers[0].customRbac).toBe(false);
    expect(parsed.tiers[0].advancedViewFilters).toBe(true);
    expect(parsed.generatedAt).toBeTruthy();
  });

  // #615: an absent flag reads as false, from when the prod site build raced
  // the API deploy. Since #1183 it builds after the deploy; the default stays
  // so an older snapshot still parses.
  it.each(["customRbac", "advancedViewFilters"] as const)(
    "reads a tier missing %s as false",
    (field) => {
      const tier: Record<string, unknown> = { ...validTier };
      delete tier[field];
      const parsed = PublicSiteTierSchema.safeParse(tier);
      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data[field]).toBe(false);
    }
  );

  it.each(["customRbac", "advancedViewFilters"])(
    "rejects a non-boolean %s",
    (field) => {
      expect(
        PublicSiteTierSchema.safeParse({ ...validTier, [field]: "yes" }).success
      ).toBe(false);
    }
  );

  // #369: contact addresses left this contract. They are env-derived at build
  // time now — SSM is the single write path — so the API no longer tells the
  // site what its own support address is. `strictObject` is what makes the
  // removal enforceable rather than merely intended.
  it("rejects a contact block — addresses are env-derived since #369", () => {
    const withContact = {
      ...validSnapshot,
      contact: { supportEmail: "support@portalsai.io", salesEmail: "s@x.io" },
    };
    expect(PublicSiteConfigResponseSchema.safeParse(withContact).success).toBe(
      false
    );
  });

  it("price is nullable (the contact card) and round-trips null", () => {
    const contactTier = {
      ...validTier,
      slug: "enterprise",
      cta: "contact",
      price: null,
      credits: { metered: null, expensive: null },
    };
    const parsed = PublicSiteTierSchema.parse(contactTier);
    expect(parsed.price).toBeNull();
    expect(parsed.credits.metered).toBeNull();
  });

  it("rejects billing-internal leakage (strict — unknown keys fail)", () => {
    // The exact fields the discovery's contract-stability lean forbids.
    for (const leak of [
      { perToolCaps: { web_search: { unitsPerPeriod: 5 } } },
      { overage: "hard-deny" },
      { periodKind: "monthly" },
      { meteredRatePerMin: 10 },
      { stripePriceId: "price_123" },
      { visibleToOrganizationId: "org_1" },
    ]) {
      expect(
        PublicSiteTierSchema.safeParse({ ...validTier, ...leak }).success
      ).toBe(false);
    }
    // The envelope is strict too.
    expect(
      PublicSiteConfigResponseSchema.safeParse({
        ...validSnapshot,
        usage: {},
      }).success
    ).toBe(false);
  });
});
