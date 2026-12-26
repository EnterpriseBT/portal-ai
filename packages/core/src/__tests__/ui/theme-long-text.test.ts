import { readFileSync } from "node:fs";
import { describe, it, expect } from "@jest/globals";

// #1422: a user-authored name with no spaces (an entity label up to 120
// characters) ran past its card. `[data-long-text]` lets such text wrap at
// any point, and lets it shrink as a flex child, in both theme JSONs.

const jsonBaseline = (file: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../assets/themes/${file}`, import.meta.url),
      "utf8"
    )
  ).components.MuiCssBaseline.styleOverrides as Record<
    string,
    Record<string, unknown>
  >;

describe("long text theme rule (#1422)", () => {
  it("wraps an unbroken name anywhere and lets it shrink in a flex row", () => {
    expect(jsonBaseline("brand-theme.json")["[data-long-text]"]).toEqual({
      overflowWrap: "anywhere",
      minWidth: 0,
    });
  });

  it("is identical in both theme JSONs", () => {
    expect(jsonBaseline("brand-theme-dark.json")["[data-long-text]"]).toEqual(
      jsonBaseline("brand-theme.json")["[data-long-text]"]
    );
  });
});
