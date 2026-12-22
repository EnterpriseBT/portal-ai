/**
 * Number format guard (#1349). Every stored number core shows goes through
 * `number-display.util.ts` (`formatNumber`) or `NumberText`, so it keeps its
 * exact digits, the column's scale and unit, and the viewer's separators. A
 * locale formatter or `toFixed` elsewhere rounds through a float and drops the
 * unit.
 *
 * Counts (rows, members, pages) aren't stored values and may be formatted
 * where they're shown; each such file is in `ALLOWED` with its reason. An
 * entry that no longer matches fails, so the list only shrinks. Web holds the
 * same guard; keep `NUMBER_FORMATTING` the same in both.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { blankLiterals, sourceFiles } from "./guard-source.util";

const SRC = path.join(process.cwd(), "src");

/** Over the blanked source. */
const NUMBER_FORMATTING = [
  /\.toLocaleString\s*\(/,
  /\bIntl\s*\.\s*NumberFormat\b/,
  /\.toFixed\s*\(/,
];

const formatsNumbers = (source: string) =>
  NUMBER_FORMATTING.some((pattern) => pattern.test(blankLiterals(source)));

const ALLOWED: Record<string, string> = {
  "utils/number-display.util.ts": "the formatter everything else uses",
  "utils/decimal.util.ts":
    "big.js `toFixed` writes exact plain notation; nothing is shown from it",
  "utils/tier-display.util.ts": "plan prices and allowances, not stored values",
  "utils/visual-summary.util.ts": "row and feature counts in a figure summary",
  "utils/partial-data-note.util.ts": "row counts in a partial-data note",
  "ui/DataTableBlock.tsx": "row counts and the paging range",
  "ui/SelectAllMatchingBanner.tsx": "the count of matching rows",
  "ui/BulkActionBar.tsx": "the count of selected rows",
};

describe("number format guard (#1349)", () => {
  const files = sourceFiles(SRC);
  const rel = (file: string) =>
    path.relative(SRC, file).split(path.sep).join("/");

  it("formats no number outside the display helpers in core source", () => {
    expect(files.length).toBeGreaterThan(100);
    const offenders = files
      .filter((file) => formatsNumbers(readFileSync(file, "utf8")))
      .map(rel)
      .filter((file) => !(file in ALLOWED));
    expect(offenders).toEqual([]);
  });

  it("allows only files that still need it", () => {
    const stale = Object.keys(ALLOWED).filter(
      (file) => !formatsNumbers(readFileSync(path.join(SRC, file), "utf8"))
    );
    expect(stale).toEqual([]);
  });

  it.each([
    `value.toLocaleString()`,
    `Number(row[col]).toLocaleString("en-US")`,
    `new Intl.NumberFormat("en-US", { style: "currency" })`,
    `amount.toFixed(2)`,
    `parseFloat(num.toFixed(2))`,
  ])("catches %s", (sample) => {
    expect(formatsNumbers(sample)).toBe(true);
  });

  it.each([
    `// value.toLocaleString()`,
    `const hint = "never call toFixed(2)";`,
    `formatNumber(value, display)`,
  ])("ignores %s", (sample) => {
    expect(formatsNumbers(sample)).toBe(false);
  });
});
