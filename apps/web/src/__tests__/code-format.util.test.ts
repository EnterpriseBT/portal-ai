/**
 * #1220: Format on the code fields refuses rather than mangles.
 */
import {
  FORMAT_MAX_CHARS,
  formatCode,
  isFormattable,
} from "../utils/code-format.util";

describe("formatCode", () => {
  it("formats JSON two spaces a level, keeping a quoted placeholder", async () => {
    await expect(
      formatCode("json", '{"first":50,"after":"{{cursor}}"}')
    ).resolves.toEqual({
      ok: true,
      text: '{\n  "first": 50,\n  "after": "{{cursor}}"\n}',
    });
  });

  it("formats a template with an unquoted placeholder, keeping it unquoted", async () => {
    await expect(
      formatCode("json-template", '{"page":{{pageNumber}},"size":50}')
    ).resolves.toEqual({
      ok: true,
      text: '{\n  "page": {{pageNumber}},\n  "size": 50\n}',
    });
  });

  it("says where invalid JSON fails, and changes nothing", async () => {
    await expect(
      formatCode("json", '{\n  "a": 1\n  "b": 2\n}')
    ).resolves.toEqual({
      ok: false,
      reason: "Can't format: the JSON isn't valid at line 3, column 3.",
    });
  });

  it("says why a template with a bad placeholder can't format", async () => {
    const result = await formatCode(
      "json-template",
      '{"page":{{page number}}}'
    );
    expect(result.ok).toBe(false);
  });

  it("leaves an empty or blank field as it is", async () => {
    await expect(formatCode("json", "")).resolves.toEqual({
      ok: true,
      text: "",
    });
    await expect(formatCode("json", "  \n")).resolves.toEqual({
      ok: true,
      text: "  \n",
    });
  });

  it("refuses JSON nested past the depth limit", async () => {
    const deep = "[".repeat(65) + "]".repeat(65);
    await expect(formatCode("json", deep)).resolves.toEqual({
      ok: false,
      reason: "Can't format: the JSON nests more than 64 levels deep.",
    });
  });

  it("refuses text over the size limit", async () => {
    const big = `[${"1,".repeat(FORMAT_MAX_CHARS / 2)}1]`;
    await expect(formatCode("json", big)).resolves.toEqual({
      ok: false,
      reason: "Too large to format (over 200,000 characters).",
    });
  });
});

describe("formatCode — GraphQL", () => {
  it("lays a one-line query out over lines, indented", async () => {
    const result = await formatCode(
      "graphql",
      'query($after: String) { repository(owner: "o", name: "r") { issues(first: 50, after: $after) { nodes { id title } pageInfo { hasNextPage endCursor } } } }'
    );
    expect(result).toEqual({
      ok: true,
      text: [
        "query ($after: String) {",
        '  repository(owner: "o", name: "r") {',
        "    issues(first: 50, after: $after) {",
        "      nodes {",
        "        id",
        "        title",
        "      }",
        "      pageInfo {",
        "        hasNextPage",
        "        endCursor",
        "      }",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    });
  });

  it("keeps # comments", async () => {
    const result = await formatCode(
      "graphql",
      "query { # the viewer\n viewer { login } }"
    );
    expect(result.ok && result.text).toContain("# the viewer");
  });

  it("sends the same request: only whitespace (and the query's spacing) changes", async () => {
    const text = 'query($n:Int){search(first:$n,query:"a  b"){nodes{id}}}';
    const result = await formatCode("graphql", text);
    if (!result.ok) throw new Error(result.reason);
    expect(result.text).toContain('"a  b"'); // string arguments untouched
    expect(result.text.replace(/[\s,]+/g, "")).toBe(
      text.replace(/[\s,]+/g, "")
    );
  });

  it("refuses a layout that would change a block string's value (adversarial walk)", async () => {
    const text = 'query { a(s: """ \n   keep   this \n """) { b } }';
    await expect(formatCode("graphql", text)).resolves.toEqual({
      ok: false,
      reason: "Can't format this query without changing it.",
    });
  });

  it("formats a block string whose value survives the layout", async () => {
    const result = await formatCode(
      "graphql",
      'query { a(s: """\n  x\n""") { b } }'
    );
    expect(result.ok).toBe(true);
  });

  it("says where an invalid query fails", async () => {
    await expect(
      formatCode("graphql", "query {\n  viewer {\n}")
    ).resolves.toEqual({
      ok: false,
      reason: expect.stringMatching(
        /^Can't format: the query isn't valid at line 3, column \d+\.$/
      ),
    });
  });
});

describe("formatCode — SQL", () => {
  it("lays out a filter, changing only whitespace", async () => {
    const text =
      "(region = 'west' or region = 'east') and name ilike '%acme  inc%'";
    await expect(formatCode("sql", text)).resolves.toEqual({
      ok: true,
      text: "(\n  region = 'west'\n  or region = 'east'\n)\nand name ilike '%acme  inc%'",
    });
  });

  it("refuses a layout that would change the filter", async () => {
    const result = await formatCode("sql", "a = 1 and b = 2", {
      prettier: () => Promise.reject(new Error("unused")),
      sqlFormatter: async () => ({
        formatPostgres: () => "a = 1\nAND b = 2",
      }),
    });
    expect(result).toEqual({
      ok: false,
      reason: "Can't format this filter without changing it.",
    });
  });

  it("says where invalid SQL fails", async () => {
    await expect(formatCode("sql", "amount > and (")).resolves.toEqual({
      ok: false,
      reason: "Can't format: the SQL isn't valid at line 1, column 15.",
    });
  });
});

describe("formatCode — a formatter that won't load", () => {
  it("says so and changes nothing", async () => {
    const failing = {
      prettier: () => Promise.reject(new Error("chunk failed to load")),
      sqlFormatter: () => Promise.reject(new Error("chunk failed to load")),
    };
    const reason = "Couldn't load the formatter. Try again.";
    await expect(formatCode("graphql", "{ a }", failing)).resolves.toEqual({
      ok: false,
      reason,
    });
    await expect(formatCode("sql", "a = 1", failing)).resolves.toEqual({
      ok: false,
      reason,
    });
  });
});

describe("isFormattable", () => {
  it("is true for JSON, templates, GraphQL and SQL", () => {
    for (const language of [
      "json",
      "json-template",
      "graphql",
      "sql",
    ] as const) {
      expect(isFormattable(language)).toBe(true);
    }
  });
});
