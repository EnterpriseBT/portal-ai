/**
 * The only module that imports highlight.js (#1220). It's loaded through
 * `loadHighlighter()` (`code-highlight.util.ts`), so the highlighter and its
 * grammars arrive in their own chunk with the first code that needs them,
 * never in the first load. `code-lazy-imports.guard.test.ts` holds that.
 */

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import csharp from "highlight.js/lib/languages/csharp";
import graphql from "highlight.js/lib/languages/graphql";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import yaml from "highlight.js/lib/languages/yaml";

import { jsonata } from "./jsonata-grammar.util";

const GRAMMARS = {
  bash,
  csharp,
  graphql,
  javascript,
  json,
  jsonata,
  python,
  sql,
  typescript,
  yaml,
};

for (const [name, grammar] of Object.entries(GRAMMARS)) {
  if (!hljs.getLanguage(name)) hljs.registerLanguage(name, grammar);
}

export interface Highlighter {
  /**
   * `code` as highlighted HTML (highlight.js escapes the source, so it's
   * safe to render), or null for a language it doesn't know or a throw.
   */
  highlight(code: string, language: string): string | null;
}

export const highlighter: Highlighter = {
  highlight(code, language) {
    if (!hljs.getLanguage(language)) return null;
    try {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  },
};
