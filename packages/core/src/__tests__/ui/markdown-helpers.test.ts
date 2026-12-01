export {};

/**
 * #1138: the pure helpers behind `Markdown` — heading demotion (so a page
 * keeps its one `h1`) and which links leave the app.
 */
const { markdownHeadingLevel, isExternalHref } =
  await import("../../ui/Markdown");

describe("markdownHeadingLevel (#1138)", () => {
  it("demotes from h2 by default, capped at h6", () => {
    expect([1, 2, 3, 4, 5, 6].map((d) => markdownHeadingLevel(d))).toEqual([
      2, 3, 4, 5, 6, 6,
    ]);
  });

  it("starts from a given base", () => {
    expect([1, 2, 3, 4].map((d) => markdownHeadingLevel(d, 3))).toEqual([
      3, 4, 5, 6,
    ]);
    expect(markdownHeadingLevel(1, 6)).toBe(6);
  });
});

describe("isExternalHref (#1138)", () => {
  const origin = "https://app.example.test";

  it("is true for an absolute http(s) URL on another origin", () => {
    expect(isExternalHref("https://docs.other.test/a", origin)).toBe(true);
    expect(isExternalHref("http://other.test", origin)).toBe(true);
  });

  it("is false for the same origin, relative URLs, fragments and non-web schemes", () => {
    expect(isExternalHref("https://app.example.test/stations", origin)).toBe(
      false
    );
    expect(isExternalHref("/stations/1", origin)).toBe(false);
    expect(isExternalHref("#fn-1", origin)).toBe(false);
    expect(isExternalHref("mailto:someone@example.test", origin)).toBe(false);
  });
});
