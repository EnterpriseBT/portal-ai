import { describe, it, expect } from "@jest/globals";

import {
  PLACEHOLDER_TOKENS,
  QUERY_VARIABLE_TOKENS,
  insertAtCaret,
  insertJsonPlaceholder,
  placeholderToken,
} from "../utils/template-insert.util";

describe("insertJsonPlaceholder (#1164)", () => {
  it("inserts a quoted placeholder at the caret, with the caret after it", () => {
    const text = '{ "after":  }';
    expect(insertJsonPlaceholder(text, 11, 11, "{{cursor}}")).toEqual({
      text: '{ "after": "{{cursor}}" }',
      caret: 23,
    });
  });

  it("inserts the bare token when the caret is already between quotes", () => {
    expect(
      insertJsonPlaceholder('{ "page": "" }', 11, 11, "{{pageNumber}}")
    ).toEqual({ text: '{ "page": "{{pageNumber}}" }', caret: 25 });
  });

  it("replaces a selection", () => {
    expect(
      insertJsonPlaceholder('{ "after": null }', 11, 15, "{{cursor}}").text
    ).toBe('{ "after": "{{cursor}}" }');
  });

  it("clamps a caret outside the text to its end", () => {
    expect(insertJsonPlaceholder("", 5, 9, "{{cursor}}")).toEqual({
      text: '"{{cursor}}"',
      caret: 12,
    });
  });
});

describe("insertAtCaret (#1164)", () => {
  it("inserts a query variable as written, replacing a selection", () => {
    const text = 'issues(after: "abc")';
    expect(insertAtCaret(text, 14, 19, "$after")).toEqual({
      text: "issues(after: $after)",
      caret: 20,
    });
  });
});

describe("the chip tokens (#1164)", () => {
  it("spell the placeholders the API reads", () => {
    expect(placeholderToken("cursor")).toBe("{{cursor}}");
    expect(PLACEHOLDER_TOKENS.map((t) => t.token)).toEqual([
      "{{cursor}}",
      "{{pageNumber}}",
    ]);
  });

  it("offer the usual pagination variables for the query", () => {
    expect(QUERY_VARIABLE_TOKENS.map((t) => t.token)).toEqual([
      "$first",
      "$after",
      "$page",
      "$limit",
    ]);
  });
});
