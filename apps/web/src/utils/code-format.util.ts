/**
 * Format for the code fields (#1220). Every formatter refuses rather than
 * mangles: on content it can't parse it changes nothing and says why.
 *
 * JSON (and a JSON template, whose `{{placeholders}}` may stand unquoted)
 * is re-indented in place by `layoutJson`, which changes only whitespace.
 */

import type { CodeLanguage } from "./code-highlight.util";
import { JSON_LAYOUT_MAX_DEPTH, layoutJson } from "./json-layout.util";

export type FormattableLanguage = "json" | "json-template";

export type FormatResult =
  | { ok: true; text: string }
  | { ok: false; reason: string };

/** Above this many characters Format refuses: it would stall the page. */
export const FORMAT_MAX_CHARS = 200_000;

const FORMATTABLE: ReadonlySet<CodeLanguage> = new Set<FormattableLanguage>([
  "json",
  "json-template",
]);

export function isFormattable(
  language: CodeLanguage
): language is FormattableLanguage {
  return FORMATTABLE.has(language);
}

export async function formatCode(
  language: FormattableLanguage,
  text: string
): Promise<FormatResult> {
  if (text.trim() === "") return { ok: true, text };
  if (text.length > FORMAT_MAX_CHARS) {
    return {
      ok: false,
      reason: `Too large to format (over ${FORMAT_MAX_CHARS.toLocaleString("en-US")} characters).`,
    };
  }
  const result = layoutJson(text, {
    placeholders: language === "json-template",
  });
  if (result.ok) return { ok: true, text: result.text };
  if ("tooDeep" in result) {
    return {
      ok: false,
      reason: `Can't format: the JSON nests more than ${JSON_LAYOUT_MAX_DEPTH} levels deep.`,
    };
  }
  return {
    ok: false,
    reason: `Can't format: the JSON isn't valid at line ${result.line}, column ${result.column}.`,
  };
}
