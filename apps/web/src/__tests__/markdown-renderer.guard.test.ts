/**
 * Markdown renders only through core's themed `Markdown` (#1138).
 *
 * A bare `react-markdown` gets browser-default headings (a second `h1` under
 * the page's, #797), unthemed links, tables and code, images that load, and
 * footnote ids that collide between answers. `Markdown` fixes all of that in
 * one place, so shipped web source never imports `react-markdown` itself.
 * Tests mock the package by name and aren't scanned.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { sourceFiles } from "./guard-source.util";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const IMPORTS_REACT_MARKDOWN =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']react-markdown["']/;

describe("markdown renderer guard (#1138)", () => {
  it("imports react-markdown nowhere in shipped web source", () => {
    const offenders = sourceFiles(srcDir)
      .filter((file) => IMPORTS_REACT_MARKDOWN.test(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file));
    expect(offenders).toEqual([]);
  });
});
