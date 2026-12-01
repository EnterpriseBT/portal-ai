import {
  registerMarkdownCodeRenderer,
  type MarkdownCodeRenderer,
} from "@portalai/core/ui";

import {
  HighlightedCode,
  type HighlightLanguage,
} from "../components/HighlightedCode.component";

/**
 * Markdown fence tags that name a HighlightedCode language another way. A
 * Map, not an object: a fence tagged `constructor` or `__proto__` would
 * find Object's own properties and crash HighlightedCode (code review).
 */
const ALIASES = new Map<string, HighlightLanguage>([
  ["js", "javascript"],
  ["jsx", "javascript"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["py", "python"],
  ["cs", "csharp"],
  ["c#", "csharp"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["zsh", "bash"],
  ["yml", "yaml"],
]);

const KNOWN: ReadonlySet<string> = new Set<HighlightLanguage>([
  "typescript",
  "javascript",
  "python",
  "csharp",
  "json",
  "sql",
  "bash",
  "yaml",
]);

/**
 * #1138: the HighlightedCode language for a markdown fence's tag (already
 * lowercased by core), or undefined for one it doesn't highlight, which
 * renders as plain themed code.
 */
export function toHighlightLanguage(
  language: string | null
): HighlightLanguage | undefined {
  if (!language) return undefined;
  if (KNOWN.has(language)) return language as HighlightLanguage;
  return ALIASES.get(language);
}

/** A markdown code block, as the app's highlighted code (#1138). */
export const renderMarkdownCode: MarkdownCodeRenderer = ({
  code,
  language,
  label,
}) => (
  <HighlightedCode
    code={code}
    label={label}
    language={toHighlightLanguage(language)}
  />
);

/**
 * Hands core's `Markdown` the app's syntax highlighting (#1138): core can't
 * import web, so web registers it at bootstrap beside its block renderers.
 */
export function registerMarkdownCodeHighlighting(): void {
  registerMarkdownCodeRenderer(renderMarkdownCode);
}
