/**
 * The catalog tiers' model lists against the SaaS model catalog (#1177).
 *
 * Tier ids are plain strings in core, because the model catalog is install
 * config. At runtime an id the install lacks is ignored, so a typo here would
 * silently shrink a tier to its defaults. This pins every id to the SaaS
 * catalog, for the role it's listed under.
 */

import { describe, it, expect } from "@jest/globals";

import { AI_MODEL_ROLES, TIER_CATALOG } from "@portalai/core/registries";

import { DEFAULT_CATALOG, isRetired } from "../../config/ai-catalog.config.js";

const listed = TIER_CATALOG.flatMap((tier) =>
  AI_MODEL_ROLES.flatMap((role) =>
    (tier.allowedModels[role] ?? []).map((id) => ({
      tier: tier.slug,
      role,
      id,
    }))
  )
);

describe("TIER_CATALOG allowedModels (#1177)", () => {
  it("lists at least one model", () => {
    expect(listed.length).toBeGreaterThan(0);
  });

  it.each(listed)(
    "$tier: $id is a SaaS catalog entry serving $role",
    ({ role, id }) => {
      const entry = DEFAULT_CATALOG.find((e) => e.id === id);
      expect(entry).toBeDefined();
      expect(entry!.roles).toContain(role);
      expect(entry!.byoOnly).toBe(false);
    }
  );

  it("lists no retired model", () => {
    const retired = listed.filter(({ id }) => {
      const entry = DEFAULT_CATALOG.find((e) => e.id === id);
      return entry !== undefined && isRetired(entry, Date.now());
    });
    expect(retired).toEqual([]);
  });
});
