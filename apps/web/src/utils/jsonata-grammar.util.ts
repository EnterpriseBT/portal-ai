/**
 * A highlight.js grammar for JSONata (#1220), the API connector's transform
 * language, which highlight.js doesn't ship. It emits only the token classes
 * the theme already colours (`codeBlockRules`, `@portalai/core`), so it
 * needs no new palette entries.
 */

import type { HLJSApi, Language } from "highlight.js";

export function jsonata(hljs: HLJSApi): Language {
  return {
    name: "JSONata",
    keywords: {
      keyword: "and or in",
      literal: "true false null",
    },
    contains: [
      hljs.C_BLOCK_COMMENT_MODE,
      {
        scope: "string",
        begin: '"',
        end: '"',
        contains: [hljs.BACKSLASH_ESCAPE],
      },
      {
        scope: "string",
        begin: "'",
        end: "'",
        contains: [hljs.BACKSLASH_ESCAPE],
      },
      // A backquoted field name: `Order Date`.
      { scope: "attr", begin: "`", end: "`" },
      hljs.C_NUMBER_MODE,
      // A function call: $sum(…), $string(…), or a user's $fn(…).
      { scope: "built_in", match: /\$[A-Za-z_]\w*(?=\s*\()/ },
      // A variable: $x, the context $, or the root $$.
      { scope: "variable", match: /\$\$|\$[A-Za-z_]\w*|\$/ },
    ],
  };
}
