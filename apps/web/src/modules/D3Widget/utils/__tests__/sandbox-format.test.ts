import { readFileSync } from "node:fs";

import { formatNumber } from "@portalai/core/utils";

import type { NumberDisplay } from "@portalai/core/utils";

// #1349: the frame can't import core, so `api.format` re-states the
// `formatNumber` rule in the bootstrap. This runs the bootstrap's own
// `format` (cut from its source) against core's for the same inputs.
const source = readFileSync(
  new URL("../sandbox-bootstrap.js", import.meta.url),
  "utf8"
);
const body = source.slice(
  source.indexOf("var DECIMAL"),
  source.indexOf("function renderPass()")
);
type Format = (column: string, value: unknown) => string;
const makeFormat = (displays: Record<string, NumberDisplay>): Format =>
  new Function("numbers", `${body}\nreturn format;`)({
    columns: [],
    displays,
  }) as Format;

const usd: NumberDisplay = {
  scale: 2,
  unit: { currency: "USD", named: null, label: "USD" },
};
const sqft: NumberDisplay = {
  scale: 0,
  unit: {
    currency: null,
    named: { key: "sqft", label: "Square feet", suffix: "sq ft" },
    label: "sq ft",
  },
};
const rate: NumberDisplay = {
  scale: 2,
  unit: { ...sqft.unit!, currency: "USD", label: "USD / sq ft" },
};
const pct: NumberDisplay = {
  scale: 1,
  unit: {
    currency: null,
    named: { key: "percent", label: "Percent", suffix: "%" },
    label: "%",
  },
};
const plain: NumberDisplay = { scale: null, unit: null };

describe("the sandbox's api.format (#1349)", () => {
  const format = makeFormat({ usd, sqft, rate, pct });
  const cases: Array<[string, NumberDisplay, string | number]> = [
    ["usd", usd, "1234.5"],
    ["usd", usd, "1.005"],
    ["usd", usd, 1234.5],
    ["sqft", sqft, "1200"],
    ["rate", rate, "12.5"],
    ["pct", pct, "12.25"],
    ["other", plain, "1234.567"],
    ["other", plain, 1200],
  ];

  it.each(cases)(
    "formats %s %p like formatNumber",
    (column, display, value) => {
      expect(format(column, value)).toBe(
        formatNumber(value, display, undefined)
      );
    }
  );

  it("shows a non-number as it came, and nothing for null", () => {
    expect(format("usd", "n/a")).toBe("n/a");
    expect(format("usd", null)).toBe("");
  });

  it("keeps a computed float to a few places", () => {
    expect(format("other", 0.1 + 0.2)).toBe(formatNumber("0.3", plain));
  });
});
