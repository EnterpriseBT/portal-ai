import { describe, it, expect } from "@jest/globals";

import {
  UnitCreateRequestBodySchema,
  UnitInUseDetailsSchema,
  UnitUpdateRequestBodySchema,
} from "../../contracts/units.contract.js";

describe("UnitCreateRequestBodySchema (#1349)", () => {
  const valid = { key: "desk", label: "Desks", suffix: "desks" };

  it("accepts a key, label and suffix", () => {
    expect(UnitCreateRequestBodySchema.parse(valid)).toEqual(valid);
  });

  it("refuses a key that isn't lowercase snake case", () => {
    expect(
      UnitCreateRequestBodySchema.safeParse({ ...valid, key: "Desk" }).success
    ).toBe(false);
    expect(
      UnitCreateRequestBodySchema.safeParse({ ...valid, key: "1desk" }).success
    ).toBe(false);
  });

  it("trims the suffix and holds it to 16 characters", () => {
    expect(
      UnitCreateRequestBodySchema.parse({ ...valid, suffix: " desks " }).suffix
    ).toBe("desks");
    expect(
      UnitCreateRequestBodySchema.safeParse({
        ...valid,
        suffix: "x".repeat(17),
      }).success
    ).toBe(false);
    expect(
      UnitCreateRequestBodySchema.safeParse({ ...valid, suffix: "  " }).success
    ).toBe(false);
  });

  it("refuses an unknown key", () => {
    expect(
      UnitCreateRequestBodySchema.safeParse({ ...valid, scale: 2 }).success
    ).toBe(false);
  });
});

describe("UnitUpdateRequestBodySchema (#1349)", () => {
  it("can't change the key", () => {
    expect(UnitUpdateRequestBodySchema.safeParse({ key: "seat" }).success).toBe(
      false
    );
    expect(UnitUpdateRequestBodySchema.parse({ label: "Seats" })).toEqual({
      label: "Seats",
    });
  });
});

describe("UnitInUseDetailsSchema (#1349)", () => {
  it("names column definitions and counts hidden ones", () => {
    expect(
      UnitInUseDetailsSchema.parse({
        referrers: [{ type: "column_definition", id: "c1", name: "Desks" }],
        hiddenCount: 2,
      }).hiddenCount
    ).toBe(2);
  });
});
