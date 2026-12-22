import { describe, it, expect } from "@jest/globals";

import {
  formatNumber,
  resultColumnDisplay,
  resultNumberDisplays,
} from "../../utils/number-display.util.js";
import type { ResolvedUnit } from "../../models/unit.model.js";

// #1349: the number display rule. Expected strings are written by hand.

const usd: ResolvedUnit = { currency: "USD", named: null, label: "USD" };
const eur: ResolvedUnit = { currency: "EUR", named: null, label: "EUR" };
const jpy: ResolvedUnit = { currency: "JPY", named: null, label: "JPY" };
const sqft: ResolvedUnit = {
  currency: null,
  named: { key: "sqft", label: "Square feet", suffix: "sq ft" },
  label: "sq ft",
};
const percent: ResolvedUnit = {
  currency: null,
  named: { key: "percent", label: "Percent", suffix: "%" },
  label: "%",
};
const usdPerSqft: ResolvedUnit = {
  currency: "USD",
  named: sqft.named,
  label: "USD / sq ft",
};

describe("formatNumber", () => {
  it("shows a currency with its symbol at the column's scale", () => {
    expect(formatNumber("1234.5", { scale: 2, unit: usd }, "en-US")).toBe(
      "$1,234.50"
    );
  });

  it("shows a zero-decimal currency without decimals", () => {
    expect(formatNumber("1234", { scale: 0, unit: jpy }, "en-US")).toBe(
      "¥1,234"
    );
  });

  it("uses the locale's separators and symbol placement", () => {
    expect(formatNumber("1234.5", { scale: 2, unit: eur }, "de-DE")).toBe(
      "1.234,50\u00a0€"
    );
    expect(formatNumber("1234.5", { scale: 1, unit: null }, "de-DE")).toBe(
      "1.234,5"
    );
  });

  it("puts a named unit after the number", () => {
    expect(formatNumber("1200", { scale: 0, unit: sqft }, "en-US")).toBe(
      "1,200\u00a0sq ft"
    );
  });

  it("shows a percent as stored, never multiplied", () => {
    expect(formatNumber("12.5", { scale: 1, unit: percent }, "en-US")).toBe(
      "12.5%"
    );
  });

  it("shows a rate as currency per unit", () => {
    expect(formatNumber("12.5", { scale: 2, unit: usdPerSqft }, "en-US")).toBe(
      "$12.50 / sq ft"
    );
  });

  it("shows a unitless number with grouping alone", () => {
    expect(formatNumber("1234.5", { scale: 2, unit: null }, "en-US")).toBe(
      "1,234.50"
    );
  });

  it("keeps the stored places when the column declares no scale", () => {
    expect(formatNumber("0.123456", { scale: null, unit: null }, "en-US")).toBe(
      "0.123456"
    );
    expect(formatNumber("7", { scale: null, unit: null }, "en-US")).toBe("7");
  });

  it("keeps every digit of a long value", () => {
    expect(
      formatNumber(
        "12345678901234567890.123456789",
        { scale: null, unit: null },
        "en-US"
      )
    ).toBe("12,345,678,901,234,567,890.123456789");
  });

  it("rounds half-even on the exact digits", () => {
    expect(formatNumber("2.345", { scale: 2, unit: null }, "en-US")).toBe(
      "2.34"
    );
    expect(formatNumber("2.355", { scale: 2, unit: null }, "en-US")).toBe(
      "2.36"
    );
  });

  it("accepts a JS number by its shortest decimal", () => {
    expect(formatNumber(0.1, { scale: null, unit: null }, "en-US")).toBe("0.1");
  });

  it("shows a value that isn't a number as it came", () => {
    expect(formatNumber("n/a", { scale: 2, unit: usd }, "en-US")).toBe("n/a");
  });
});

describe("resultColumnDisplay / resultNumberDisplays (#1349)", () => {
  it("rebuilds a rate, a currency and a named unit from label and currency", () => {
    expect(
      resultColumnDisplay({ unit: "USD / sq ft", scale: 2, currency: "USD" })
    ).toEqual({
      scale: 2,
      unit: {
        currency: "USD",
        named: { key: "sq ft", label: "sq ft", suffix: "sq ft" },
        label: "USD / sq ft",
      },
    });
    expect(
      resultColumnDisplay({ unit: "EUR", scale: 2, currency: "EUR" })
    ).toEqual({
      scale: 2,
      unit: { currency: "EUR", named: null, label: "EUR" },
    });
    // An org unit whose suffix looks like a code is still a named unit.
    expect(resultColumnDisplay({ unit: "BTU", scale: null })).toEqual({
      scale: null,
      unit: {
        currency: null,
        named: { key: "BTU", label: "BTU", suffix: "BTU" },
        label: "BTU",
      },
    });
  });

  it("keeps only columns with a unit or places, from a schema or numberColumns", () => {
    const schema = [
      { name: "rent", unit: "USD", scale: 2, currency: "USD" },
      { name: "total", unit: null, scale: null },
      { name: "area", unit: null, scale: 0 },
    ];
    expect(Object.keys(resultNumberDisplays({ schema }))).toEqual([
      "rent",
      "area",
    ]);
    expect(
      Object.keys(
        resultNumberDisplays({
          numberColumns: {
            n: { unit: null, scale: null },
            fee: { unit: "EUR", scale: 2, currency: "EUR" },
          },
        })
      )
    ).toEqual(["fee"]);
  });
});
