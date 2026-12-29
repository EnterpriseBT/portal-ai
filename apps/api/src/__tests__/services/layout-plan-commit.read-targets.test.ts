import { describe, it, expect } from "@jest/globals";

import type { DriftReport, LayoutPlan } from "@portalai/core/contracts";

import { LayoutPlanCommitService } from "../../services/layout-plan-commit.service.js";

// #1458: the targets commit reconciles, and so reaps when they read nothing.
const plan = (regions: { id: string; target: string }[]) =>
  ({
    regions: regions.map((r) => ({
      id: r.id,
      sheet: "Sheet1",
      targetEntityDefinitionId: r.target,
    })),
  }) as unknown as LayoutPlan;

const drift = (missing: string[]) =>
  ({
    regionDrifts: missing.map((regionId) => ({
      regionId,
      kinds: ["sheet-missing"],
    })),
  }) as unknown as DriftReport;

describe("LayoutPlanCommitService.readTargets", () => {
  it("reads every target whose sheet is present", () => {
    expect(
      LayoutPlanCommitService.readTargets(
        plan([
          { id: "a", target: "people" },
          { id: "b", target: "deals" },
        ]),
        drift([])
      )
    ).toEqual(new Set(["people", "deals"]));
  });

  it("leaves out a target whose region's sheet is missing", () => {
    expect(
      LayoutPlanCommitService.readTargets(
        plan([
          { id: "a", target: "people" },
          { id: "b", target: "deals" },
        ]),
        drift(["b"])
      )
    ).toEqual(new Set(["people"]));
  });

  // Commit refuses two regions on one target (C1) before replay, so this
  // can't arise today; if it ever does, the missing sheet's records stay.
  it("leaves out a target when any of its regions' sheets is missing", () => {
    expect(
      LayoutPlanCommitService.readTargets(
        plan([
          { id: "a", target: "people" },
          { id: "b", target: "people" },
        ]),
        drift(["b"])
      )
    ).toEqual(new Set());
  });
});
