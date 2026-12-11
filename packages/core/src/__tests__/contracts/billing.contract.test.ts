import { describe, it, expect } from "@jest/globals";
import {
  BillingTierSchema,
  BillingTiersGetResponseSchema,
  BillingCheckoutRequestSchema,
  BillingCheckoutResponseSchema,
  BillingPortalResponseSchema,
  BillingSyncRequestSchema,
  BillingSyncResponseSchema,
} from "../../contracts/billing.contract.js";
import { TierPolicySchema } from "../../models/tier.model.js";

// ── Helpers ──────────────────────────────────────────────────────────

const policy = {
  tier: "pro",
  period: { kind: "monthly", anchorDay: 1 },
  allocations: {
    free: { unitsPerPeriod: null, ratePerMin: null },
    metered: { unitsPerPeriod: 2500, ratePerMin: 20 },
    expensive: { unitsPerPeriod: 300, ratePerMin: 5 },
  },
  perToolCaps: null,
  agentTurns: { perMin: null, perDay: null },
  overage: "hard-deny",
  entitlements: {
    builtinToolpacks: ["data_query"],
    customToolpacks: true,
    customRbac: false,
    advancedViewFilters: false,
    allowedModels: {},
    byoModelCredentials: false,
  },
  maxSeats: null,
};

// A `subscribe` tier with a live price (#241).
const subscribeTier = {
  slug: "pro",
  displayName: "Pro",
  policy,
  description: "Everything in Standard, plus more.",
  cta: "subscribe",
  price: { unitAmount: 4900, currency: "usd", interval: "month" },
  models: [
    {
      role: "agent",
      models: [
        {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          retiresOn: null,
          provider: "anthropic",
        },
        {
          modelId: "claude-haiku-4-5-20251001",
          displayName: "Claude Haiku 4.5",
          retiresOn: null,
          provider: "anthropic",
        },
      ],
    },
  ],
};

// ── Tests ────────────────────────────────────────────────────────────

describe("BillingTierSchema (#241)", () => {
  it("parses a full enriched tier: embedded policy, blurb, cta, live price", () => {
    expect(BillingTierSchema.safeParse(subscribeTier).success).toBe(true);
  });

  it("accepts cta: subscribe with price: null (degraded price display)", () => {
    const degraded = { ...subscribeTier, price: null };
    expect(BillingTierSchema.safeParse(degraded).success).toBe(true);
  });

  it("accepts a null description (no blurb) and a contact tier", () => {
    const contact = {
      slug: "acme_enterprise",
      displayName: "Acme Enterprise",
      policy: { ...policy, tier: "acme_enterprise" },
      description: null,
      cta: "contact",
      price: null,
      models: [],
    };
    expect(BillingTierSchema.safeParse(contact).success).toBe(true);
  });

  it("rejects a tier missing the embedded policy", () => {
    const { policy: _policy, ...bad } = subscribeTier;
    expect(BillingTierSchema.safeParse(bad).success).toBe(false);
  });

  it("requires each feature's models, naming a known feature (#1180)", () => {
    const { models: _models, ...missing } = subscribeTier;
    expect(BillingTierSchema.safeParse(missing).success).toBe(false);
    expect(
      BillingTierSchema.safeParse({
        ...subscribeTier,
        models: [{ role: "not_a_feature", models: [] }],
      }).success
    ).toBe(false);
  });

  it("rejects an unknown cta", () => {
    const bad = { ...subscribeTier, cta: "buy-now" };
    expect(BillingTierSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown price interval", () => {
    const bad = {
      ...subscribeTier,
      price: { unitAmount: 4900, currency: "usd", interval: "week" },
    };
    expect(BillingTierSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a non-integer unitAmount", () => {
    const bad = {
      ...subscribeTier,
      price: { unitAmount: 49.99, currency: "usd", interval: "month" },
    };
    expect(BillingTierSchema.safeParse(bad).success).toBe(false);
  });
});

describe("BillingTiersGetResponseSchema", () => {
  it("parses a representative tier list", () => {
    const payload = {
      tiers: [
        subscribeTier,
        {
          slug: "standard",
          displayName: "Standard",
          policy: { ...policy, tier: "standard" },
          description: null,
          cta: "none",
          price: null,
          models: [],
        },
      ],
    };
    expect(BillingTiersGetResponseSchema.safeParse(payload).success).toBe(true);
  });
});

describe("BillingPortalRequestSchema (#260)", () => {
  it("accepts a target tier, an empty body (Manage), and rejects a non-string tier", async () => {
    const { BillingPortalRequestSchema } =
      await import("../../contracts/billing.contract.js");
    expect(BillingPortalRequestSchema.safeParse({ tier: "pro" }).success).toBe(
      true
    );
    expect(BillingPortalRequestSchema.safeParse({}).success).toBe(true);
    expect(BillingPortalRequestSchema.safeParse({ tier: 1 }).success).toBe(
      false
    );
  });
});

describe("billing request/response contracts", () => {
  it("BillingCheckoutRequestSchema parses a tier slug", () => {
    expect(
      BillingCheckoutRequestSchema.safeParse({ tier: "pro" }).success
    ).toBe(true);
    expect(BillingCheckoutRequestSchema.safeParse({}).success).toBe(false);
  });

  it("checkout/portal responses carry a session URL", () => {
    expect(
      BillingCheckoutResponseSchema.safeParse({
        url: "https://checkout.stripe.com/c/pay/cs_test_123",
      }).success
    ).toBe(true);
    expect(
      BillingPortalResponseSchema.safeParse({
        url: "https://billing.stripe.com/p/session/test_123",
      }).success
    ).toBe(true);
    expect(BillingCheckoutResponseSchema.safeParse({}).success).toBe(false);
  });
});

// #939: the checkout return converges the plan from Stripe.
describe("Billing sync contracts", () => {
  it("the request is an empty, strict body", () => {
    expect(BillingSyncRequestSchema.safeParse({}).success).toBe(true);
    expect(BillingSyncRequestSchema.safeParse({ tier: "pro" }).success).toBe(
      false
    );
  });

  it("the response names the tier and a live | pending | none subscription", () => {
    for (const subscription of ["live", "pending", "none"]) {
      expect(
        BillingSyncResponseSchema.safeParse({ tier: "plus", subscription })
          .success
      ).toBe(true);
    }
    expect(
      BillingSyncResponseSchema.safeParse({
        tier: "plus",
        subscription: "active",
      }).success
    ).toBe(false);
  });
});

describe("TierPolicySchema key pin (#214 contract guard)", () => {
  it("carries exactly the #172 keys + #214's entitlements — no billing fields leak into the gate contract", () => {
    expect(Object.keys(TierPolicySchema.shape).sort()).toEqual(
      [
        // #498: the un-charged agent-turn ceiling rides the policy so the
        // send gate and Settings read one contract.
        "agentTurns",
        "allocations",
        "entitlements",
        // #584: the org seat cap rides the policy so the billing card and the
        // org usage panel read it from the same resolved contract.
        "maxSeats",
        "overage",
        "perToolCaps",
        "period",
        "tier",
      ].sort()
    );
  });
});
