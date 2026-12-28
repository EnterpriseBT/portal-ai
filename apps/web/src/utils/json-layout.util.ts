/**
 * Re-indents JSON without re-serialising it (#1220). Only whitespace
 * between tokens changes: every string, number and key stays exactly as
 * written. A `JSON.parse` / `JSON.stringify` round trip would round large
 * integers (12345678901234567890 → 12345678901234567000), rewrite `1.0` as
 * `1` and `"\u00e9"` as `"é"`, and drop duplicate keys, which a Format must
 * never do.
 *
 * It validates as it goes, so an error carries its own line and column in
 * every browser (current V8 no longer reports a position). With
 * `placeholders`, a `{{name}}` in a value position is a value, so a body
 * template with unquoted placeholders lays out too.
 *
 * Iterative, not recursive, so deep nesting can't overflow the stack. Past
 * JSON_LAYOUT_MAX_DEPTH levels it refuses: indentation grows with depth
 * squared, so a 200,000-character run of `[` would lay out to gigabytes.
 */

/** The deepest nesting Format lays out. */
export const JSON_LAYOUT_MAX_DEPTH = 64;

export type JsonLayoutResult =
  | { ok: true; text: string }
  | { ok: false; line: number; column: number }
  | { ok: false; tooDeep: true };

export interface JsonLayoutOptions {
  /** Accept `{{name}}` wherever a value may stand. */
  placeholders?: boolean;
  /** Spaces per level. */
  indent?: number;
}

type Expect =
  | "value"
  | "value-or-close" // just after `[`
  | "key-or-close" // just after `{`
  | "key"
  | "colon"
  | "comma-or-close"
  | "end";

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const PLACEHOLDER = /\{\{\s*[A-Za-z_]\w*\s*\}\}/y;
const LITERAL = /true|false|null/y;

export function layoutJson(
  text: string,
  options: JsonLayoutOptions = {}
): JsonLayoutResult {
  const unit = " ".repeat(options.indent ?? 2);
  const out: string[] = [];
  const stack: ("{" | "[")[] = [];
  let expect: Expect = "value";
  let i = 0;

  const fail = (at: number): JsonLayoutResult => {
    let line = 1;
    let lineStart = 0;
    for (let k = 0; k < at && k < text.length; k += 1) {
      if (text[k] === "\n") {
        line += 1;
        lineStart = k + 1;
      }
    }
    return { ok: false, line, column: at - lineStart + 1 };
  };
  const newline = () => `\n${unit.repeat(stack.length)}`;
  const afterValue = (): Expect => (stack.length ? "comma-or-close" : "end");

  /** The end of a string token starting at `start` (a `"`), or -1. */
  const stringEnd = (start: number): number => {
    let k = start + 1;
    while (k < text.length) {
      const c = text[k];
      if (c === '"') return k + 1;
      if (c === "\\") {
        const e = text[k + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(k + 2, k + 6))) return -1;
          k += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) {
          k += 2;
        } else {
          return -1;
        }
      } else if (c < " ") {
        return -1; // a raw control character, a newline included
      } else {
        k += 1;
      }
    }
    return -1;
  };

  const matchAt = (re: RegExp, at: number): string | null => {
    re.lastIndex = at;
    const m = re.exec(text);
    return m ? m[0] : null;
  };

  while (true) {
    while (i < text.length && " \t\n\r".includes(text[i])) i += 1;
    if (i >= text.length) break;
    const c = text[i];

    if (expect === "end") return fail(i);

    if (expect === "comma-or-close") {
      const open = stack[stack.length - 1];
      if (c === ",") {
        out.push(`,${newline()}`);
        expect = open === "{" ? "key" : "value";
        i += 1;
        continue;
      }
      if (c === (open === "{" ? "}" : "]")) {
        stack.pop();
        out.push(`${newline()}${c}`);
        expect = afterValue();
        i += 1;
        continue;
      }
      return fail(i);
    }

    if (expect === "colon") {
      if (c !== ":") return fail(i);
      out.push(": ");
      expect = "value";
      i += 1;
      continue;
    }

    if (expect === "key" || expect === "key-or-close") {
      if (expect === "key-or-close" && c === "}") {
        stack.pop();
        out.push("{}");
        expect = afterValue();
        i += 1;
        continue;
      }
      if (c !== '"') return fail(i);
      const end = stringEnd(i);
      if (end < 0) return fail(i);
      if (expect === "key-or-close") out.push(`{${newline()}`);
      out.push(text.slice(i, end));
      expect = "colon";
      i = end;
      continue;
    }

    // A value, or (just after `[`) the close of an empty array.
    if (expect === "value-or-close") {
      if (c === "]") {
        stack.pop();
        out.push("[]");
        expect = afterValue();
        i += 1;
        continue;
      }
      out.push(`[${newline()}`);
    }

    if (c === "{" || c === "[") {
      // A placeholder starts with `{` too.
      const ph = options.placeholders ? matchAt(PLACEHOLDER, i) : null;
      if (ph) {
        out.push(ph);
        expect = afterValue();
        i += ph.length;
        continue;
      }
      if (stack.length >= JSON_LAYOUT_MAX_DEPTH)
        return { ok: false, tooDeep: true };
      stack.push(c);
      // The bracket is written with its first child (or as `{}` / `[]`).
      expect = c === "{" ? "key-or-close" : "value-or-close";
      i += 1;
      continue;
    }
    if (c === '"') {
      const end = stringEnd(i);
      if (end < 0) return fail(i);
      out.push(text.slice(i, end));
      expect = afterValue();
      i = end;
      continue;
    }
    const token = matchAt(NUMBER, i) ?? matchAt(LITERAL, i);
    if (!token) return fail(i);
    // `12abc` or `truex`: the token must end at a delimiter.
    const next = text[i + token.length];
    if (next !== undefined && !" \t\n\r,]}".includes(next)) {
      return fail(i + token.length);
    }
    out.push(token);
    expect = afterValue();
    i += token.length;
  }

  if (expect !== "end") return fail(text.length);
  return { ok: true, text: out.join("") };
}
