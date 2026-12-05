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

describe("isFormattable", () => {
  it("is true for JSON and templates, false for the rest", () => {
    expect(isFormattable("json")).toBe(true);
    expect(isFormattable("json-template")).toBe(true);
    expect(isFormattable("graphql")).toBe(false);
  });
});
