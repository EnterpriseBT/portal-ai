import { describe, it, expect } from "@jest/globals";

import {
  BUILTIN_UNITS,
  BuiltinUnitKeySchema,
  CURRENCIES,
  CurrencyCodeSchema,
  findCurrency,
} from "../../registries/units.js";

describe("CURRENCIES", () => {
  it("carries ISO 4217 minor units", () => {
    expect(findCurrency("USD")?.minorUnits).toBe(2);
    expect(findCurrency("JPY")?.minorUnits).toBe(0);
    expect(findCurrency("BHD")?.minorUnits).toBe(3);
    expect(findCurrency("XYZ")).toBeUndefined();
  });

  it("lists each code once, uppercase", () => {
    const codes = CURRENCIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3}$/);
  });

  it("validates codes against the list", () => {
    expect(CurrencyCodeSchema.safeParse("EUR").success).toBe(true);
    expect(CurrencyCodeSchema.safeParse("eur").success).toBe(false);
    expect(CurrencyCodeSchema.safeParse("XYZ").success).toBe(false);
  });
});

describe("BUILTIN_UNITS", () => {
  it("keeps keys apart from currency codes, so an org key can't mean both", () => {
    const lowered = new Set(CURRENCIES.map((c) => c.code.toLowerCase()));
    for (const unit of BUILTIN_UNITS) {
      expect(lowered.has(unit.key)).toBe(false);
      expect(unit.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(unit.suffix.length).toBeGreaterThan(0);
    }
    expect(BuiltinUnitKeySchema.safeParse("sqft").success).toBe(true);
    expect(BuiltinUnitKeySchema.safeParse("furlong").success).toBe(false);
  });
});
