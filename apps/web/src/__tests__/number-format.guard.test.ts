/**
 * Number format guard (#1349). Every stored number the web app shows goes
 * through core's `formatNumber` (via `Formatter.number`) or `NumberText`, so
 * it keeps its exact digits, the column's scale and unit, and the viewer's
 * separators. A locale formatter or `toFixed` elsewhere rounds through a
 * float and drops the unit.
 *
 * Counts (rows, records, members, features) and sizes aren't stored values and
 * may be formatted where they're shown; each such file is in `ALLOWED` with
 * its reason. An entry that no longer matches fails, so the list only
 * shrinks. Core holds the same guard; keep `NUMBER_FORMATTING` the same in
 * both.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { blankLiterals, sourceFiles } from "./guard-source.util";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Over the blanked source. */
const NUMBER_FORMATTING = [
  /\.toLocaleString\s*\(/,
  /\bIntl\s*\.\s*NumberFormat\b/,
  /\.toFixed\s*\(/,
];

const formatsNumbers = (source: string) =>
  NUMBER_FORMATTING.some((pattern) => pattern.test(blankLiterals(source)));

const COUNTS = "counts of records or rows in a job's progress or result";

const ALLOWED: Record<string, string> = {
  "utils/tier-format.util.ts": "plan prices and allowances, not stored values",
  "components/BulkJobProgressBlock.component.tsx": COUNTS,
  "components/BulkActionSummary.component.tsx": COUNTS,
  "components/BulkEditRecordsDialog.component.tsx": COUNTS,
  "components/ClearEntityRecordsDialog.component.tsx": COUNTS,
  "components/EntityDetailHeader.component.tsx": "the entity's record count",
  "components/SyncTruncationNote.component.tsx": COUNTS,
  "components/SyncRepeatedIdsNote.component.tsx": COUNTS,
  "views/EntityDetail.view.tsx": COUNTS,
  "modules/D3Widget/D3Widget.component.tsx": "row counts",
  "modules/MapWidget/MapFeatureList.component.tsx": "the count of features",
};

describe("number format guard (#1349)", () => {
  const files = sourceFiles(SRC);
  const rel = (file: string) =>
    path.relative(SRC, file).split(path.sep).join("/");

  it("formats no number outside the display helpers in shipped web source", () => {
    expect(files.length).toBeGreaterThan(200);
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
  ])("catches %s", (sample) => {
    expect(formatsNumbers(sample)).toBe(true);
  });

  it.each([
    `// value.toLocaleString()`,
    `const hint = "never call toFixed(2)";`,
    `Formatter.number(value, display)`,
  ])("ignores %s", (sample) => {
    expect(formatsNumbers(sample)).toBe(false);
  });
});
