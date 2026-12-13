/**
 * Pricing-card plan rows (#1183): every plan fact on a card comes from the
 * snapshot through core's shared wording, the same strings Settings →
 * Billing shows for the plan.
 */
import { describe, it, expect } from "@jest/globals";

import { PublicSiteConfigResponseSchema } from "@portalai/core/contracts";

import { planRows } from "../plan-rows.js";
import fixture from "../site-config.fixture.json" with { type: "json" };

const tiers = PublicSiteConfigResponseSchema.parse(fixture).tiers;
const bySlug = (slug: string) => {
  const tier = tiers.find((t) => t.slug === slug);
  if (!tier) throw new Error(`fixture has no ${slug} tier`);
  return tier;
};

describe("planRows", () => {
  it("states seats and agent turns for every plan", () => {
    expect(planRows(bySlug("plus")).allowance).toEqual([
      { label: "Seats", value: "Up to 25 seats" },
      { label: "Agent turns", value: "10/min · 75/day" },
    ]);
    expect(planRows(bySlug("enterprise")).allowance).toEqual([
      { label: "Seats", value: "Unlimited" },
      { label: "Agent turns", value: "Unlimited" },
    ]);
  });

  it("names the portal agent's models, its default marked", () => {
    expect(planRows(bySlug("standard")).agentModels).toEqual({
      label: "Portal agent models",
      value: "Claude Sonnet 4.6 (default)",
    });
    expect(planRows(bySlug("plus")).agentModels?.value).toBe(
      "Claude Sonnet 4.6 (default), Claude Haiku 4.5"
    );
  });

  it("names the providers a plan may use its own account with, or says it isn't included", () => {
    expect(planRows(bySlug("plus")).ownAccount).toEqual({
      label: "Your own AI provider account",
      value: "Anthropic",
    });
    expect(planRows(bySlug("standard")).ownAccount.value).toBe("Not included");
  });

  it("lists every AI feature's models for the disclosure", () => {
    const pro = bySlug("pro");
    const rows = planRows(pro).allModels;
    expect(rows).toHaveLength(pro.models.length);
    expect(rows.map((r) => r.label)).toEqual(
      expect.arrayContaining(["Portal agent", "Chart builder"])
    );
    expect(rows[0].value).toContain("Claude Opus 4.8");
  });

  it("lists each toolpack by its registry name, in the plan's order", () => {
    const plus = bySlug("plus");
    const packs = planRows(plus).toolpacks;
    expect(packs.map((p) => p.slug)).toEqual(plus.builtinToolpacks);
    expect(packs.find((p) => p.slug === "rbac_management")?.label).toBe(
      "Access & Roles"
    );
  });

  it("keeps the own-account providers' ids so each can show its mark", () => {
    expect(planRows(bySlug("plus")).ownProviders).toEqual([
      { provider: "anthropic", name: "Anthropic" },
    ]);
    expect(planRows(bySlug("standard")).ownProviders).toEqual([]);
  });

  it("has no agent row for a plan listing no agent models", () => {
    const tier = { ...bySlug("standard"), models: [] };
    expect(planRows(tier).agentModels).toBeNull();
  });
});
