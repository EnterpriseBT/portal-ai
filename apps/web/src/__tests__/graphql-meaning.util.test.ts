/**
 * #1220 (adversarial walk): GraphQL Format may change only what GraphQL
 * ignores. graphqlMeaning reduces a document to what it means.
 */
import {
  blockStringValue,
  graphqlMeaning,
} from "../utils/graphql-meaning.util";

describe("blockStringValue", () => {
  it("removes the common indent and blank first and last lines", () => {
    expect(blockStringValue("\n    hello\n      world\n  ")).toBe(
      "hello\n  world"
    );
  });

  it("keeps a line's trailing whitespace", () => {
    expect(blockStringValue(" \n   keep   this \n ")).toBe("keep   this ");
  });

  it("unescapes an escaped triple quote", () => {
    expect(blockStringValue('a \\""" b')).toBe('a """ b');
  });
});

describe("graphqlMeaning", () => {
  it("ignores whitespace, commas and comments", () => {
    expect(graphqlMeaning("query { # c\n a(x: 1, y: 2) }")).toBe(
      graphqlMeaning("query {\n  a(x: 1 y: 2)\n}")
    );
  });

  it("keeps a string's spaces", () => {
    expect(graphqlMeaning('{ a(s: "two  spaces") }')).not.toBe(
      graphqlMeaning('{ a(s: "two spaces") }')
    );
  });

  it("treats a re-indented block string as the same, and a changed one as different", () => {
    const original = '{ a(s: """\n  x\n    y\n""") }';
    const reindented = '{\n  a(\n    s: """\n    x\n      y\n    """\n  )\n}';
    expect(graphqlMeaning(reindented)).toBe(graphqlMeaning(original));
    expect(graphqlMeaning('{ a(s: """ \n   keep   this \n """) }')).not.toBe(
      graphqlMeaning('{ a(s: """\n    keep   this\n    """) }')
    );
  });

  it("doesn't read a # inside a string as a comment", () => {
    expect(graphqlMeaning('{ a(s: "#x") }')).not.toBe(
      graphqlMeaning('{ a(s: "") }')
    );
  });
});
