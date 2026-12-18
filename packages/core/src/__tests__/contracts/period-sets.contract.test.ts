import { describe, it, expect } from "@jest/globals";

import {
  PeriodSetCreateRequestSchema,
  PeriodSetUpdateRequestSchema,
  PeriodResolutionSchema,
} from "../../contracts/period-sets.contract.js";

const sprints = {
  kind: "pattern",
  unit: "cycle",
  startDate: "2025-01-08",
  lengthDays: 14,
  nameTemplate: "Sprint {n}",
};

describe("period set request contracts", () => {
  it("accepts a create with a key, name and definition", () => {
    expect(
      PeriodSetCreateRequestSchema.parse({
        key: "sprints",
        name: "Sprints",
        definition: sprints,
      })
    ).toMatchObject({ key: "sprints", definition: { endDate: null } });
  });

  it("refuses a key on update, since keys are fixed", () => {
    expect(
      PeriodSetUpdateRequestSchema.safeParse({ key: "renamed" }).success
    ).toBe(false);
    expect(
      PeriodSetUpdateRequestSchema.safeParse({ name: "Team sprints" }).success
    ).toBe(true);
  });

  it("shapes a resolution with a null period for a gap", () => {
    expect(
      PeriodResolutionSchema.parse({
        set: "goal",
        setName: "Goal window",
        fiscalYear: false,
        builtin: false,
        period: null,
      })
    ).toMatchObject({ period: null });
  });
});
