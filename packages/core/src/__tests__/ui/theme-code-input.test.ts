import { readFileSync } from "node:fs";
import { describe, it, expect } from "@jest/globals";

import { THEME_MAP, codeInputRules } from "../../ui/ThemeProvider";

// #1164: web's CodeInputUI renders a textarea's code highlighted: a
// `data-code-block` <pre> under a textarea with transparent text. Its layout
// lives in both theme JSONs under `[data-code-input]`; its colours come from
// `codeInputRules` over `palette.code`.

const LITERAL = [
  // A field beside its insert chips, one column below `sm` (#1164 review).
  "[data-field-pairs]",
  // #1220: Format and Copy, floating over the field's top-right corner.
  "[data-code-field]",
  "[data-code-field-actions]",
  "[data-code-field-actions] .MuiIconButton-root",
  // A format failure, indented like the helper text above it; doubled to
  // outrank Typography's own margin.
  "[data-code-field-status][data-code-field-status]",
  "[data-code-input]",
  "[data-code-input][data-code-input] > pre, [data-code-input][data-code-input] > textarea",
  "[data-code-input][data-code-input] > pre",
  "[data-code-input][data-code-input] > textarea",
];
const TEXTAREA = "[data-code-input][data-code-input] > textarea";
const SHARED =
  "[data-code-input][data-code-input] > pre, [data-code-input][data-code-input] > textarea";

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

describe("code input theme rules (#1164)", () => {
  it("keeps the layout identical in both theme JSONs", () => {
    const light = jsonBaseline("brand-theme.json");
    const dark = jsonBaseline("brand-theme-dark.json");
    for (const selector of LITERAL) {
      expect(light[selector]).toEqual(expect.any(Object));
      expect(dark[selector]).toEqual(light[selector]);
    }
  });

  it("sets the pre and the textarea in one font and line height, so the caret sits on the text", () => {
    const shared = jsonBaseline("brand-theme.json")[SHARED]!;
    expect(shared).toMatchObject({
      margin: 0,
      padding: 0,
      fontSize: "0.8125rem",
      lineHeight: 1.6,
      whiteSpace: "pre-wrap",
    });
    // Outranks the code block's own font and padding (0,2,0).
    expect(SHARED).toContain("[data-code-input][data-code-input] >");
  });

  it("hides the textarea's text, keeping its caret in the code text colour, in every theme", () => {
    for (const theme of Object.values(THEME_MAP)) {
      const rules = codeInputRules(theme.palette);
      expect(rules[TEXTAREA]).toEqual({
        color: "transparent",
        caretColor: theme.palette.code.text,
        WebkitTextFillColor: "transparent",
      });
      expect(rules[".MuiInputBase-root:has(> [data-code-input])"]).toEqual({
        backgroundColor: theme.palette.code.background,
      });
      // A translucent selection, so the highlighted text shows through.
      expect(String(rules[`${TEXTAREA}::selection`]!.backgroundColor)).toMatch(
        /^rgba\(.*, 0\.3\)$/
      );
      expect(rules[`${TEXTAREA}::placeholder`]).toMatchObject({
        color: theme.palette.text.secondary,
      });
    }
  });

  it("puts the field's actions over its top-right corner, readable over the code (#1220)", () => {
    const light = jsonBaseline("brand-theme.json");
    expect(light["[data-code-field]"]).toEqual({ position: "relative" });
    expect(light["[data-code-field-actions]"]).toMatchObject({
      position: "absolute",
      top: "4px",
      right: "4px",
    });
    for (const theme of Object.values(THEME_MAP)) {
      const rules = codeInputRules(theme.palette);
      expect(
        rules["[data-code-field-actions] .MuiIconButton-root"]
      ).toMatchObject({
        color: theme.palette.code.text,
      });
      expect(
        rules["[data-code-field-actions] .MuiIconButton-root:hover"]
      ).toEqual({ backgroundColor: theme.palette.code.background });
    }
  });

  it("merges into every theme's baseline", () => {
    for (const theme of Object.values(THEME_MAP)) {
      const baseline = (theme.components?.MuiCssBaseline?.styleOverrides ??
        {}) as Record<string, Record<string, unknown>>;
      expect(baseline[TEXTAREA]).toMatchObject({ color: "transparent" });
    }
  });
});
