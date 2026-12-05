/**
 * #1220: the transform field highlights JSONata.
 */
import hljs from "highlight.js/lib/core";

import { jsonata } from "../utils/jsonata-grammar.util";

hljs.registerLanguage("jsonata", jsonata);

const html = (code: string) =>
  hljs.highlight(code, { language: "jsonata", ignoreIllegals: true }).value;
const tokens = (code: string, scope: string) =>
  [
    ...html(code).matchAll(
      new RegExp(`<span class="hljs-${scope}">([^<]*)</span>`, "g")
    ),
  ].map((m) => m[1]);

describe("the JSONata grammar", () => {
  it("marks strings, numbers and comments", () => {
    const code =
      '/* names */ data.items[price > 9.5].{ "name": name, \'kind\': "x" }';
    expect(tokens(code, "comment")).toEqual(["/* names */"]);
    expect(tokens(code, "number")).toEqual(["9.5"]);
    expect(tokens(code, "string")).toEqual([
      "&quot;name&quot;",
      "&#x27;kind&#x27;",
      "&quot;x&quot;",
    ]);
  });

  it("marks function calls as built-ins", () => {
    expect(tokens("$sum(items.price) + $count ( items )", "built_in")).toEqual([
      "$sum",
      "$count",
    ]);
  });

  it("marks variables, the context and the root", () => {
    expect(tokens("$x := 1; $.a; $$.b", "variable")).toEqual(["$x", "$", "$$"]);
  });

  it("marks and, or and in as keywords, and literals", () => {
    const code = "a and b or c in [1] and d = true or e = null";
    expect(tokens(code, "keyword")).toEqual(["and", "or", "in", "and", "or"]);
    expect(tokens(code, "literal")).toEqual(["true", "null"]);
  });

  it("escapes typed markup", () => {
    expect(html('"<img src=x>"')).not.toContain("<img");
  });

  it("emits only token classes the theme colours", () => {
    const themed = new Set([
      "comment",
      "string",
      "attr",
      "number",
      "built_in",
      "variable",
      "keyword",
      "literal",
    ]);
    const code =
      '/* c */ $sum(data.`Order Total`[x > 1 and y in ["a"]]) & $v & $$ & true';
    const used = [...html(code).matchAll(/hljs-([\w]+)/g)].map((m) => m[1]);
    expect(used.filter((c) => !themed.has(c))).toEqual([]);
  });
});
