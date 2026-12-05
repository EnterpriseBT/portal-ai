/**
 * #1220: Format re-indents JSON and changes nothing else.
 */
import { JSON_LAYOUT_MAX_DEPTH, layoutJson } from "../utils/json-layout.util";

const ok = (text: string, placeholders = false) => {
  const r = layoutJson(text, { placeholders });
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r.text;
};

describe("layoutJson", () => {
  it("indents minified JSON two spaces a level", () => {
    expect(ok('{"first":50,"after":"{{cursor}}","tags":["a","b"]}')).toBe(
      [
        "{",
        '  "first": 50,',
        '  "after": "{{cursor}}",',
        '  "tags": [',
        '    "a",',
        '    "b"',
        "  ]",
        "}",
      ].join("\n")
    );
  });

  it("re-indents already-spread JSON to the same layout", () => {
    const messy = '{\n\t"a" :1 ,\n      "b":\n[ 1,2 ]}';
    expect(ok(messy)).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  });

  it("keeps empty objects and arrays compact", () => {
    expect(ok('{"a":{},"b":[ ]}')).toBe('{\n  "a": {},\n  "b": []\n}');
    expect(ok("[]")).toBe("[]");
  });

  it("keeps every number, string and key exactly as written", () => {
    const text =
      '{"big":12345678901234567890,"f":1.0,"e":1E3,"neg":-0.5,"s":"\\u00e9\\n\\"","a":1,"a":2}';
    const out = ok(text);
    expect(out).toContain('"big": 12345678901234567890');
    expect(out).toContain('"f": 1.0');
    expect(out).toContain('"e": 1E3');
    expect(out).toContain('"s": "\\u00e9\\n\\""');
    expect(out).toContain('"a": 1,\n  "a": 2'); // duplicate keys kept
    expect(out.replace(/\s+/g, "")).toBe(text.replace(/\s+/g, ""));
  });

  it("keeps whitespace inside strings", () => {
    expect(ok('{"q":"a  b\\t c"}')).toBe('{\n  "q": "a  b\\t c"\n}');
  });

  it("lays out a top-level scalar as itself", () => {
    expect(ok(" 42 ")).toBe("42");
    expect(ok("null")).toBe("null");
  });

  it.each([
    ['{"a":}', 1, 6],
    ['{"a":1,}', 1, 8],
    ['{\n  "a": 1\n  "b": 2\n}', 3, 3],
    ['{"a":01}', 1, 7],
    ["{'a':1}", 1, 2],
    ['{"a":tru}', 1, 6],
    ['{"a":1} x', 1, 9],
    ['{"a":"line\nbreak"}', 1, 6],
    ['{"a":"\\x"}', 1, 6],
    ['{"a":[1,2}', 1, 10],
    ['{"a":1', 1, 7],
  ])("refuses %j at line %i, column %i", (text, line, column) => {
    expect(layoutJson(text)).toEqual({ ok: false, line, column });
  });

  it("takes {{placeholders}} as values only when asked", () => {
    const text = '{"page":{{pageNumber}},"size":50,"c":"{{cursor}}"}';
    expect(ok(text, true)).toBe(
      '{\n  "page": {{pageNumber}},\n  "size": 50,\n  "c": "{{cursor}}"\n}'
    );
    expect(layoutJson(text).ok).toBe(false);
    expect(ok("[{{a}}, {{ b }}]", true)).toBe("[\n  {{a}},\n  {{ b }}\n]");
  });

  it("doesn't take a placeholder as a key", () => {
    expect(layoutJson("{{{a}}:1}", { placeholders: true }).ok).toBe(false);
  });

  it("lays out nesting up to the depth limit, and refuses past it", () => {
    const nest = (d: number) => "[".repeat(d) + "]".repeat(d);
    expect(layoutJson(nest(JSON_LAYOUT_MAX_DEPTH)).ok).toBe(true);
    expect(layoutJson(nest(JSON_LAYOUT_MAX_DEPTH + 1))).toEqual({
      ok: false,
      tooDeep: true,
    });
    // 200,000 characters of nesting: refused at once, no stack overflow.
    expect(layoutJson(nest(100_000))).toEqual({ ok: false, tooDeep: true });
  });
});
