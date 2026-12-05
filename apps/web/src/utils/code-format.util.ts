/**
 * Format for the code fields (#1220). Every formatter refuses rather than
 * mangles: on content it can't parse it changes nothing and says why.
 *
 * JSON (and a JSON template, whose `{{placeholders}}` may stand unquoted)
 * is re-indented in place by `layoutJson`, which changes only whitespace.
 * GraphQL goes through prettier (it keeps `#` comments, which graphql-js's
 * printer drops) and SQL through sql-formatter (`sql-format.loader.ts`).
 * Both load on the first
 * Format that needs them, in their own chunks, never in the first load
 * (`code-lazy-imports.guard.test.ts`).
 */

import type { CodeLanguage } from "./code-highlight.util";
import { graphqlMeaning } from "./graphql-meaning.util";
import { JSON_LAYOUT_MAX_DEPTH, layoutJson } from "./json-layout.util";

export type FormattableLanguage = "json" | "json-template" | "graphql" | "sql";

export type FormatResult =
  | { ok: true; text: string }
  | { ok: false; reason: string };

/** Above this many characters Format refuses: it would stall the page. */
export const FORMAT_MAX_CHARS = 200_000;

const FORMATTABLE: ReadonlySet<CodeLanguage> = new Set<FormattableLanguage>([
  "json",
  "json-template",
  "graphql",
  "sql",
]);

const LOAD_FAILED: FormatResult = {
  ok: false,
  reason: "Couldn't load the formatter. Try again.",
};

/** The formatter modules, as dynamic imports; tests pass failing ones. */
export interface FormatterImports {
  prettier: () => Promise<{
    standalone: typeof import("prettier/standalone");
    graphql: typeof import("prettier/plugins/graphql");
  }>;
  sqlFormatter: () => Promise<typeof import("./sql-format.loader")>;
}

const IMPORTS: FormatterImports = {
  prettier: async () => {
    const [standalone, graphql] = await Promise.all([
      import("prettier/standalone"),
      import("prettier/plugins/graphql"),
    ]);
    return { standalone, graphql };
  },
  sqlFormatter: () => import("./sql-format.loader"),
};

/** "… line 3, column 7" from a parser's message, if it names one. */
function positionIn(message: string): { line: number; column: number } | null {
  const m = /line (\d+),? column (\d+)/i.exec(message);
  return m ? { line: Number(m[1]), column: Number(m[2]) } : null;
}

async function formatGraphql(
  text: string,
  imports: FormatterImports
): Promise<FormatResult> {
  let mods: Awaited<ReturnType<FormatterImports["prettier"]>>;
  try {
    mods = await imports.prettier();
  } catch {
    return LOAD_FAILED;
  }
  try {
    const out = await mods.standalone.format(text, {
      parser: "graphql",
      plugins: [mods.graphql],
      printWidth: 80,
    });
    const formatted = out.replace(/\n$/, "");
    // Only what GraphQL ignores may change, so the request means the same.
    if (graphqlMeaning(formatted) !== graphqlMeaning(text)) {
      return {
        ok: false,
        reason: "Can't format this query without changing it.",
      };
    }
    return { ok: true, text: formatted };
  } catch (err) {
    const loc = (
      err as { loc?: { start?: { line?: number; column?: number } } }
    ).loc?.start;
    return {
      ok: false,
      reason:
        loc?.line && loc.column
          ? `Can't format: the query isn't valid at line ${loc.line}, column ${loc.column}.`
          : "Can't format: the query isn't valid.",
    };
  }
}

async function formatSql(
  text: string,
  imports: FormatterImports
): Promise<FormatResult> {
  let mod: Awaited<ReturnType<FormatterImports["sqlFormatter"]>>;
  try {
    mod = await imports.sqlFormatter();
  } catch {
    return LOAD_FAILED;
  }
  let out: string;
  try {
    out = mod.formatPostgres(text);
  } catch (err) {
    const at = positionIn(err instanceof Error ? err.message : "");
    return {
      ok: false,
      reason: at
        ? `Can't format: the SQL isn't valid at line ${at.line}, column ${at.column}.`
        : "Can't format: the SQL isn't valid.",
    };
  }
  // Only whitespace may change, so a saved filter selects the same rows.
  if (out.replace(/\s+/g, "") !== text.replace(/\s+/g, "")) {
    return {
      ok: false,
      reason: "Can't format this filter without changing it.",
    };
  }
  return { ok: true, text: out };
}

export function isFormattable(
  language: CodeLanguage
): language is FormattableLanguage {
  return FORMATTABLE.has(language);
}

export async function formatCode(
  language: FormattableLanguage,
  text: string,
  imports: FormatterImports = IMPORTS
): Promise<FormatResult> {
  if (text.trim() === "") return { ok: true, text };
  if (text.length > FORMAT_MAX_CHARS) {
    return {
      ok: false,
      reason: `Too large to format (over ${FORMAT_MAX_CHARS.toLocaleString("en-US")} characters).`,
    };
  }
  if (language === "graphql") return formatGraphql(text, imports);
  if (language === "sql") return formatSql(text, imports);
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
