import { describe, it, expect } from "@jest/globals";

import {
  insertJsonPlaceholder,
  placeholderToken,
} from "../utils/template-insert.util";

describe("insertJsonPlaceholder (#1164)", () => {
  it("inserts a quoted placeholder at the caret, with the caret after it", () => {
    const text = '{ "after":  }';
    expect(insertJsonPlaceholder(text, 11, 11, "cursor")).toEqual({
      text: '{ "after": "{{cursor}}" }',
      caret: 23,
    });
  });

  it("inserts the bare token when the caret is already between quotes", () => {
    expect(
      insertJsonPlaceholder('{ "page": "" }', 11, 11, "pageNumber")
    ).toEqual({ text: '{ "page": "{{pageNumber}}" }', caret: 25 });
  });

  it("replaces a selection", () => {
    const text = '{ "after": null }';
    expect(insertJsonPlaceholder(text, 11, 15, "cursor").text).toBe(
      '{ "after": "{{cursor}}" }'
    );
  });

  it("clamps a caret outside the text to its end", () => {
    expect(insertJsonPlaceholder("", 5, 9, "cursor")).toEqual({
      text: '"{{cursor}}"',
      caret: 12,
    });
  });

  it("spells the tokens the API reads", () => {
    expect(placeholderToken("cursor")).toBe("{{cursor}}");
    expect(placeholderToken("pageNumber")).toBe("{{pageNumber}}");
  });
});
