import { sourceFieldToNormalizedKey } from "@portalai/spreadsheet-parsing";

import { KEY_MAX_LENGTH } from "../../contracts/text-limits.contract.js";
import {
  KEY_PATTERN,
  labelToKey,
  suffixReservedKey,
} from "../../utils/key.util.js";

describe("labelToKey", () => {
  it.each([
    ["Customer Orders", "customer_orders"],
    ["2024 Sales", "f_2024_sales"],
    ["Café Sales", "cafe_sales"],
    ["  --Hello,  World!!  ", "hello_world"],
    ["Ünïcödé", "unicode"],
    ["ß Straße", "stra_e"],
  ])("derives %j as %j", (label, key) => {
    expect(labelToKey(label)).toBe(key);
  });

  it.each(["売上", "!!!", "", "   "])(
    "gives no key for %j, which has no usable characters",
    (label) => {
      expect(labelToKey(label)).toBe("");
    }
  );

  it("clips a long label to the key limit", () => {
    expect(labelToKey("a".repeat(80))).toBe("a".repeat(KEY_MAX_LENGTH));
  });

  it("trims a separator left at the end by the clip", () => {
    expect(labelToKey(`${"a".repeat(57)} b`)).toBe("a".repeat(57));
  });

  it("always gives a valid key or none, whatever the label", () => {
    const pieces = [
      "a",
      "Z",
      "é",
      "Ö",
      "9",
      "0",
      " ",
      "-",
      "_",
      "!",
      ".",
      "売",
      "ß",
      "́",
    ];
    // A fixed linear congruential sequence: deterministic, varied labels.
    let seed = 1481;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let i = 0; i < 200; i++) {
      const length = next() % 121;
      let label = "";
      for (let j = 0; j < length; j++) label += pieces[next() % pieces.length];
      const key = labelToKey(label);
      if (key === "") continue;
      expect(key).toMatch(KEY_PATTERN);
      expect(key.length).toBeLessThanOrEqual(KEY_MAX_LENGTH);
    }
  });

  it.each([
    "Customer Orders",
    "2024 Sales",
    "col_3",
    "Revenue (USD)",
    "x".repeat(70),
  ])("matches the import's derivation for the ASCII text %j", (text) => {
    expect(labelToKey(text)).toBe(sourceFieldToNormalizedKey(text));
  });
});

describe("suffixReservedKey", () => {
  const reserved = (key: string) => key === "fiscal_year";

  it("leaves a key that isn't reserved unchanged", () => {
    expect(suffixReservedKey("sales", reserved, "_set")).toBe("sales");
  });

  it("adds the suffix to a reserved key", () => {
    expect(suffixReservedKey("fiscal_year", reserved, "_set")).toBe(
      "fiscal_year_set"
    );
  });

  it("clips a long reserved key so the suffixed key fits the limit", () => {
    const long = "a".repeat(KEY_MAX_LENGTH);
    const key = suffixReservedKey(long, () => true, "_set");
    expect(key).toBe(`${"a".repeat(KEY_MAX_LENGTH - 4)}_set`);
    expect(key.length).toBe(KEY_MAX_LENGTH);
  });

  it("leaves no key as no key", () => {
    expect(suffixReservedKey("", () => true, "_set")).toBe("");
  });
});
