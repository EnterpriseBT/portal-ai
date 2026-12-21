import { describe, it, expect } from "@jest/globals";

import {
  OrgUnitModelFactory,
  resolveColumnUnit,
  type OrgUnit,
} from "../../models/unit.model.js";

const orgUnit: OrgUnit = {
  id: "unit-1",
  organizationId: "org-1",
  key: "desk",
  label: "Desks",
  suffix: "desks",
  created: 1,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};
const orgUnits = new Map([[orgUnit.id, orgUnit]]);
const none = { unitCurrency: null, unitBuiltin: null, unitOrgUnitId: null };

describe("resolveColumnUnit", () => {
  it("resolves a currency", () => {
    expect(
      resolveColumnUnit({ ...none, unitCurrency: "USD" }, orgUnits)
    ).toEqual({ currency: "USD", named: null, label: "USD" });
  });

  it("resolves a built-in named unit", () => {
    expect(
      resolveColumnUnit({ ...none, unitBuiltin: "sqft" }, orgUnits)
    ).toEqual({
      currency: null,
      named: { key: "sqft", label: "Square feet", suffix: "sq ft" },
      label: "sq ft",
    });
  });

  it("resolves a rate, currency per named unit", () => {
    expect(
      resolveColumnUnit(
        { ...none, unitCurrency: "USD", unitBuiltin: "sqft" },
        orgUnits
      )?.label
    ).toBe("USD / sq ft");
  });

  it("resolves an org unit", () => {
    expect(
      resolveColumnUnit({ ...none, unitOrgUnitId: "unit-1" }, orgUnits)
    ).toEqual({
      currency: null,
      named: { key: "desk", label: "Desks", suffix: "desks" },
      label: "desks",
    });
  });

  it("is null for a unitless column", () => {
    expect(resolveColumnUnit(none, orgUnits)).toBeNull();
  });

  it("drops an org unit it can't find rather than guessing", () => {
    expect(
      resolveColumnUnit({ ...none, unitOrgUnitId: "gone" }, orgUnits)
    ).toBeNull();
    expect(
      resolveColumnUnit(
        { ...none, unitCurrency: "EUR", unitOrgUnitId: "gone" },
        orgUnits
      )?.label
    ).toBe("EUR");
  });
});

describe("OrgUnitModelFactory", () => {
  it("creates a model stamped with its creator", () => {
    const model = new OrgUnitModelFactory().create("user-1");
    expect(model.toJSON().createdBy).toBe("user-1");
  });
});
