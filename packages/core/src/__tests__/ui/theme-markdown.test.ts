import { readFileSync } from "node:fs";
import { describe, it, expect } from "@jest/globals";

import { THEME_MAP, markdownRules } from "../../ui/ThemeProvider";

// #1138: `Markdown` renders MUI components for most elements and native ones
// (lists, quotes, emphasis, footnotes) for the rest; the theme styles those
// under `[data-markdown]`, so no caller carries an `sx`. Literal values live
// in both theme JSONs; palette-derived rules come from `markdownRules`.

type ThemeValue = (typeof THEME_MAP)[keyof typeof THEME_MAP];
const baselineOf = (theme: ThemeValue) =>
  (theme.components?.MuiCssBaseline?.styleOverrides ?? {}) as Record<
    string,
    Record<string, unknown>
  >;

/** The literal rules, identical in every theme. */
const LITERAL = [
  // Doubled: MUI's own `margin: 0` on Typography and Divider is a class
  // of the same weight, injected later (code review).
  "[data-markdown][data-markdown] > * + *",
  "[data-markdown] ul, [data-markdown] ol",
  "[data-markdown] li.task-list-item",
  "[data-markdown] blockquote",
  "[data-markdown] code:not(pre code)",
  "[data-markdown] .sr-only",
  "[data-markdown] > :first-child",
  // Only core's fallback block: web's HighlightedCode reserves its own room
  // for the copy button (code review).
  "[data-markdown] pre[data-markdown-code]",
  '[data-markdown][data-markdown][data-density="compact"] > * + *',
  '[data-markdown][data-tone="example"]',
];

/** A theme JSON's own `MuiCssBaseline` rules, before palette rules merge. */
const jsonBaseline = (file: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../assets/themes/${file}`, import.meta.url),
      "utf8"
    )
  ).components.MuiCssBaseline.styleOverrides as Record<string, unknown>;

describe("markdown theme rules (#1138)", () => {
  it("keeps the literal rules identical in both theme JSONs", () => {
    const light = jsonBaseline("brand-theme.json");
    const dark = jsonBaseline("brand-theme-dark.json");
    for (const selector of LITERAL) {
      expect(light[selector]).toEqual(expect.any(Object));
      expect(dark[selector]).toEqual(light[selector]);
    }
  });

  // Code review: a rule that zeroes a list's or quote's top margin would
  // outrank the spacing between blocks.
  it("never zeroes a block's top margin", () => {
    const light = jsonBaseline("brand-theme.json") as Record<
      string,
      Record<string, unknown>
    >;
    for (const [selector, rule] of Object.entries(light)) {
      if (!selector.startsWith("[data-markdown]")) continue;
      // The spacing rules themselves, the first block (no gap above the
      // answer) and the visually-hidden pattern set top margins by design.
      if (
        selector.includes("> * + *") ||
        selector.endsWith(":first-child") ||
        selector.endsWith(".sr-only")
      ) {
        continue;
      }
      expect([selector, rule.margin, rule.marginTop]).toEqual([
        selector,
        undefined,
        undefined,
      ]);
    }
  });

  it("styles no code block HighlightedCode renders", () => {
    const light = jsonBaseline("brand-theme.json");
    expect(light["[data-markdown] pre[data-code-block]"]).toBeUndefined();
  });

  it.each(Object.keys(THEME_MAP))("%s carries the literal rules", (name) => {
    const rules = baselineOf(THEME_MAP[name as keyof typeof THEME_MAP]);
    for (const selector of LITERAL) {
      expect(rules[selector]).toEqual(expect.any(Object));
    }
  });

  it.each(Object.keys(THEME_MAP))(
    "%s derives the quote, inline code and rules from its palette",
    (name) => {
      const theme = THEME_MAP[name as keyof typeof THEME_MAP];
      const derived = markdownRules(theme.palette);
      const rules = baselineOf(theme);
      expect(derived["[data-markdown] blockquote"]).toEqual({
        borderLeft: `3px solid ${theme.palette.divider}`,
        color: theme.palette.text.secondary,
      });
      expect(derived["[data-markdown] code:not(pre code)"]).toEqual({
        backgroundColor: theme.palette.code.background,
        color: theme.palette.code.text,
      });
      // Merged into the theme beside the literal rules for the same selector.
      expect(rules["[data-markdown] blockquote"]).toMatchObject(
        derived["[data-markdown] blockquote"]
      );
      expect(rules["[data-markdown] .MuiTableCell-root"]).toEqual({
        borderColor: theme.palette.divider,
      });
    }
  );

  it.each(Object.keys(THEME_MAP))(
    "%s sets every code block in the theme's monospace",
    (name) => {
      const rules = baselineOf(THEME_MAP[name as keyof typeof THEME_MAP]);
      expect(rules["[data-code-block][data-code-block]"]).toMatchObject({
        fontFamily: "'Space Mono', 'Courier New', monospace",
      });
    }
  );
});
