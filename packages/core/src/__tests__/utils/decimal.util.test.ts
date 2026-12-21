import { describe, it, expect } from "@jest/globals";

import {
  compareDecimals,
  compareRecordValues,
  MAX_INTEGER_DIGITS,
  MAX_SCALE,
  parseDecimal,
  roundHalfEven,
  sumDecimals,
} from "../../utils/decimal.util.js";

// #1349: numbers are decimal strings end to end. Expected values are worked
// by hand, never taken from the module's own output.

describe("parseDecimal", () => {
  it("reads a JS number by its shortest round-trip decimal", () => {
    expect(parseDecimal(0.1)).toBe("0.1");
    expect(parseDecimal(1234.5)).toBe("1234.5");
    expect(parseDecimal(-42)).toBe("-42");
  });

  it("keeps a numeric literal's digits exactly", () => {
    expect(parseDecimal("12345678901234567890.123456789")).toBe(
      "12345678901234567890.123456789"
    );
    expect(parseDecimal("+7.50")).toBe("7.5");
    expect(parseDecimal(".5")).toBe("0.5");
  });

  it("never returns an exponent form", () => {
    expect(parseDecimal(1e21)).toBe("1000000000000000000000");
    expect(parseDecimal("1e3")).toBe("1000");
    expect(parseDecimal("2.5E-7")).toBe("0.00000025");
  });

  it("normalises negative zero to zero", () => {
    expect(parseDecimal(-0)).toBe("0");
    expect(parseDecimal("-0.00")).toBe("0");
  });

  it("refuses non-finite numbers and non-numeric text", () => {
    expect(parseDecimal(Number.NaN)).toBeNull();
    expect(parseDecimal(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseDecimal("10 HP")).toBeNull();
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal("1,000")).toBeNull();
  });

  it(`accepts ${MAX_INTEGER_DIGITS} integer digits and refuses one more`, () => {
    const max = "9".repeat(MAX_INTEGER_DIGITS);
    expect(parseDecimal(`${max}.5`)).toBe(`${max}.5`);
    expect(parseDecimal(`1${max}`)).toBeNull();
    expect(parseDecimal(`-1${max}`)).toBeNull();
  });
});

describe("roundHalfEven", () => {
  it("rounds a tie to the even neighbour", () => {
    expect(roundHalfEven("2.345", 2)).toBe("2.34");
    expect(roundHalfEven("2.355", 2)).toBe("2.36");
    expect(roundHalfEven("-2.345", 2)).toBe("-2.34");
    expect(roundHalfEven("0.5", 0)).toBe("0");
    expect(roundHalfEven("1.5", 0)).toBe("2");
  });

  it("rounds a non-tie to the nearer neighbour", () => {
    expect(roundHalfEven("2.3451", 2)).toBe("2.35");
    expect(roundHalfEven("12.344", 2)).toBe("12.34");
  });

  it("pads to the scale", () => {
    expect(roundHalfEven("1", 2)).toBe("1.00");
    expect(roundHalfEven("1.5", 3)).toBe("1.500");
  });

  it("never returns negative zero", () => {
    expect(roundHalfEven("-0.001", 2)).toBe("0.00");
  });

  it(`refuses a scale outside 0–${MAX_SCALE}`, () => {
    expect(() => roundHalfEven("1", -1)).toThrow(RangeError);
    expect(() => roundHalfEven("1", MAX_SCALE + 1)).toThrow(RangeError);
  });
});

describe("sumDecimals", () => {
  it("adds exactly", () => {
    expect(sumDecimals(["0.1", "0.2"])).toBe("0.3");
    expect(sumDecimals(["19.99", "0.01", "-20"])).toBe("0");
  });

  it("sums nothing to zero", () => {
    expect(sumDecimals([])).toBe("0");
  });
});

describe("compareDecimals (#1349)", () => {
  it.each([
    ["1.5", "1.25", 1],
    ["-10", "-5", -1],
    ["25.0", "25", 0],
    ["0.30000000000000004", "0.3", 1],
  ])("orders %p against %p as %p", (a, b, expected) => {
    expect(compareDecimals(a, b)).toBe(expected);
  });
});

describe("compareRecordValues (#1349)", () => {
  it("orders decimal strings and numbers by value, not as text", () => {
    expect(["10", "9", "1.25", "-5", 2].sort(compareRecordValues)).toEqual([
      "-5",
      "1.25",
      2,
      "9",
      "10",
    ]);
  });

  it("orders text as text and puts nulls last", () => {
    expect(["b", null, "a", undefined].sort(compareRecordValues)).toEqual([
      "a",
      "b",
      null,
      undefined,
    ]);
  });
});
