import { describe, expect, it } from "@jest/globals";

import { serializeJsonLd } from "../json-ld.js";

// #1301: the layout writes this string straight into a
// <script type="application/ld+json"> block, so nothing in it may let the
// HTML parser end the block early, and it must still parse back unchanged.
describe("serializeJsonLd", () => {
  it("can't close its script block, and parses back to the same value", () => {
    const value = {
      "@context": "https://schema.org",
      "@type": "Offer",
      name: "</script><img src=x onerror=alert(1)>",
    };
    const out = serializeJsonLd(value);
    expect(out).not.toMatch(/[<>]/);
    expect(out).toContain("\\u003c/script\\u003e");
    expect(JSON.parse(out)).toEqual(value);
  });

  it("escapes comment openers, ampersands and the JS line separators", () => {
    const value = { a: "<!-- x -->", b: "R&D Plan", c: "x\u2028y\u2029z" };
    const out = serializeJsonLd(value);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(out).toContain("\\u0026");
    expect(out).toContain("\\u2028");
    expect(out).toContain("\\u2029");
    expect(JSON.parse(out)).toEqual(value);
  });

  it("leaves everything else as JSON.stringify writes it", () => {
    const value = {
      price: "119.00",
      n: 3,
      flag: true,
      none: null,
      list: [{ name: "Café é 日本" }, 2.5],
    };
    expect(serializeJsonLd(value)).toBe(JSON.stringify(value));
  });
});
