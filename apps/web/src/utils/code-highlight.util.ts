/**
 * Syntax highlighting for editable code fields (#1164), on the same
 * highlight.js core `HighlightedCode` uses, so a field's tokens take the
 * theme's `[data-code-block]` colours. highlight.js escapes the source, so
 * its HTML is safe to render.
 */

import hljs from "highlight.js/lib/core";
import graphql from "highlight.js/lib/languages/graphql";
import json from "highlight.js/lib/languages/json";

if (!hljs.getLanguage("json")) hljs.registerLanguage("json", json);
if (!hljs.getLanguage("graphql")) hljs.registerLanguage("graphql", graphql);

export type CodeInputLanguage = "json" | "graphql";

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** `code` as highlighted, escaped HTML. Half-typed code highlights as far as it goes. */
export function highlightToHtml(
  code: string,
  language: CodeInputLanguage
): string {
  try {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}
