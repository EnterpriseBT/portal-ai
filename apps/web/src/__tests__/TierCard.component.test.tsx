/**
 * Unit tests for the pure `TierCardUI` (#241, cases 23–26). Props-only — no
 * SDK/provider/router mocks (Component File Policy).
 */

import { jest } from "@jest/globals";
import type { BillingTier } from "@portalai/core/contracts";

const { expectNoAxeViolations, render, screen, waitFor, within } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { TierCardUI } = await import("../components/TierCard.component");
import { SUPPORT_MAILTO } from "../utils/contact.util";

// ── Fixtures ─────────────────────────────────────────────────────────

const policy = (tier: string): BillingTier["policy"] => ({
  tier,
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
  maxSeats: 5,
});

const subscribeTier: BillingTier = {
  slug: "pro",
  displayName: "Pro",
  policy: policy("pro"),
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

const contactTier: BillingTier = {
  slug: "acme_enterprise",
  displayName: "Acme Enterprise",
  policy: policy("acme_enterprise"),
  description: "Tailored to Acme.",
  cta: "contact",
  price: null,
  models: [],
};

const noneTier: BillingTier = {
  slug: "standard",
  displayName: "Standard",
  policy: policy("standard"),
  description: null,
  cta: "none",
  price: null,
  models: [],
};

const base = {
  isCurrentPlan: false,
  canManageBilling: true,
  isPending: false,
  onSubscribe: jest.fn(),
};

// ── case 23: subscribe tier ──────────────────────────────────────────

describe("TierCardUI — subscribe", () => {
  it("renders the policy grid and an enabled owner Subscribe button", () => {
    render(<TierCardUI {...base} tier={subscribeTier} />);

    expect(screen.getByRole("heading", { name: "Pro" })).toBeInTheDocument();
    expect(
      screen.getByText("Everything in Standard, plus more.")
    ).toBeInTheDocument();
    // Grid dimensions present.
    expect(screen.getByText(/Metered tools:/)).toBeInTheDocument();
    // #498: the un-charged send ceiling rides the same card.
    expect(screen.getByText(/Agent turns:/)).toBeInTheDocument();
    // #584: the org seat cap rides the same card.
    expect(screen.getByText(/Seats:/)).toBeInTheDocument();
    expect(screen.getByText(/Up to 5 seats/)).toBeInTheDocument();
    expect(
      screen.getByText(/2,500 units \/ period · 20 \/ min/)
    ).toBeInTheDocument();

    const subscribe = screen.getByRole("button", { name: /subscribe/i });
    expect(subscribe).toBeEnabled();
  });

  // #1183: the lists grow with the catalog, so they open in a dialog
  // rather than expanding the card.
  it("opens the plan's toolpacks and AI models in a dialog", async () => {
    const user = userEvent.setup();
    const { container } = render(<TierCardUI {...base} tier={subscribeTier} />);
    expect(screen.queryByText(/Data Query/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "View plan details" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Pro plan details",
    });
    expect(
      within(within(dialog).getByRole("list", { name: "Toolpacks" })).getByText(
        "Data Query"
      )
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("Claude Sonnet 4.6 (default), Claude Haiku 4.5")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("#691: hides Subscribe without billing.manage", () => {
    render(
      <TierCardUI {...base} tier={subscribeTier} canManageBilling={false} />
    );
    expect(screen.queryByRole("button", { name: /subscribe/i })).toBeNull();
  });

  it("invokes onSubscribe with the slug", async () => {
    const onSubscribe = jest.fn();
    render(
      <TierCardUI {...base} tier={subscribeTier} onSubscribe={onSubscribe} />
    );
    await userEvent.click(screen.getByRole("button", { name: /subscribe/i }));
    expect(onSubscribe).toHaveBeenCalledWith("pro");
  });

  it("does NOT offer Subscribe on the current plan (only the chip)", () => {
    render(<TierCardUI {...base} tier={subscribeTier} isCurrentPlan />);

    expect(screen.getByText("Current plan")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /subscribe/i })
    ).not.toBeInTheDocument();
  });

  // #260: on a subscribed org, a non-current priced tier switches, not subscribes.
  it("renders 'Switch to this plan' (not Subscribe) when isSubscribed", async () => {
    const onSwitch = jest.fn();
    const onSubscribe = jest.fn();
    render(
      <TierCardUI
        {...base}
        tier={subscribeTier}
        isSubscribed
        onSwitch={onSwitch}
        onSubscribe={onSubscribe}
      />
    );

    expect(
      screen.queryByRole("button", { name: /^subscribe$/i })
    ).not.toBeInTheDocument();
    const sw = screen.getByRole("button", { name: /switch to this plan/i });
    await userEvent.click(sw);
    expect(onSwitch).toHaveBeenCalledWith("pro");
    expect(onSubscribe).not.toHaveBeenCalled();
  });

  it("#691: hides Switch without billing.manage", () => {
    render(
      <TierCardUI
        {...base}
        tier={subscribeTier}
        isSubscribed
        canManageBilling={false}
        onSwitch={jest.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /switch to this plan/i })
    ).toBeNull();
  });
});

// ── case 24: contact tier as an upgrade teaser (not current) ─────────

describe("TierCardUI — contact (upgrade teaser)", () => {
  it("presents generically: 'Enterprise' label, no specific name/blurb, no grid", () => {
    render(<TierCardUI {...base} tier={contactTier} />);

    // Generic label — NOT the operator's specific plan name.
    expect(
      screen.getByRole("heading", { name: "Enterprise" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Acme Enterprise")).not.toBeInTheDocument();
    // Client-specific blurb is hidden in the teaser.
    expect(screen.queryByText("Tailored to Acme.")).not.toBeInTheDocument();

    const link = screen.getByRole("link", { name: /^contact support$/i });
    // #369: env-derived, so assert against the same source rather than a
    // literal — the old pin was a personal address on an unrelated domain.
    expect(link).toHaveAttribute("href", SUPPORT_MAILTO);

    // Grid is hidden for a teaser.
    expect(screen.queryByText(/Metered tools:/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /subscribe/i })
    ).not.toBeInTheDocument();
  });

  it("flesh-out (#265): centered icon, custom-pricing explanation, and a supporting line under the link", () => {
    render(<TierCardUI {...base} tier={contactTier} />);

    expect(screen.getByTestId("enterprise-teaser-icon")).toBeInTheDocument();
    expect(
      screen.getByText(/tailored to your\s+organization/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/scope a plan for your volume/i)
    ).toBeInTheDocument();
  });
});

// ── case 25: contact tier as the current plan ────────────────────────

describe("TierCardUI — contact (current plan)", () => {
  it("shows the specific plan name, blurb, full grid, and the manage/update CTA", () => {
    render(<TierCardUI {...base} tier={contactTier} isCurrentPlan />);

    // The operator's specific name + blurb appear only when on the plan.
    expect(
      screen.getByRole("heading", { name: "Acme Enterprise" })
    ).toBeInTheDocument();
    expect(screen.getByText("Tailored to Acme.")).toBeInTheDocument();
    expect(screen.getByText("Current plan")).toBeInTheDocument();
    expect(screen.getByText(/Metered tools:/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: /contact support to manage\/update your plan/i,
      })
    ).toBeInTheDocument();

    // #265: the teaser flourish/copy is upsell-only — never on the on-plan card.
    expect(
      screen.queryByTestId("enterprise-teaser-icon")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/scope a plan for your volume/i)
    ).not.toBeInTheDocument();
  });
});

// ── case 26: none tier (free default) ────────────────────────────────

describe("TierCardUI — none (free default)", () => {
  it("shows a current-plan chip, no CTA, and no blurb when description is null", () => {
    render(<TierCardUI {...base} tier={noneTier} isCurrentPlan />);

    expect(screen.getByText("Current plan")).toBeInTheDocument();
    expect(screen.getByText("Free")).toBeInTheDocument();
    // Free default: grid shown, but no action affordance.
    expect(screen.getByText(/Metered tools:/)).toBeInTheDocument();
    // The only button opens the plan's details (#1183); no plan action.
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "View plan details"
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    // No blurb paragraph (description is null).
    expect(screen.queryByText("Tailored to Acme.")).not.toBeInTheDocument();
  });
});

describe("TierCardUI — accessibility", () => {
  it("has no axe violations, as a subscribe tier and a contact tier", async () => {
    const { container } = render(
      <>
        <TierCardUI {...base} tier={subscribeTier} />
        <TierCardUI {...base} tier={contactTier} />
      </>
    );
    await expectNoAxeViolations(container);
  });
});
