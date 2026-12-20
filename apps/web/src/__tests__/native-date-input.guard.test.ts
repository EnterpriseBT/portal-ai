/**
 * Native date input guard (#1398). Every date and date-time input is core's
 * `DateField` / `DateTimeField`: they read "01 Feb 2025" (and "14:30 UTC")
 * in every browser and locale, and offer a calendar everywhere. A native
 * `type="date"` or `type="datetime-local"` looks and behaves differently by
 * browser and follows the browser's locale, so shipped web source renders
 * none (nor `time`, `month` or `week`). Its allowlist is empty and stays so.
 *
 * Bare `type: "date"` isn't matched: across web it's a column's data type,
 * not an input's.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { sourceFiles } from "./guard-source.util";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const NATIVE_DATE_INPUT = [
  /\btype\s*=\s*\{?\s*["'](?:date|datetime-local|time|month|week)["']/,
  /\btype\s*:\s*["'](?:datetime-local|time|month|week)["']/,
];

const isNativeDateInput = (source: string) =>
  NATIVE_DATE_INPUT.some((pattern) => pattern.test(source));

const ALLOWED: string[] = [];

describe("native date input guard (#1398)", () => {
  it("renders no native date or time input in shipped web source", () => {
    const files = sourceFiles(srcDir);
    expect(files.length).toBeGreaterThan(200);
    const offenders = files
      .filter((file) => isNativeDateInput(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file))
      .filter((file) => !ALLOWED.includes(file));
    expect(offenders).toEqual([]);
  });

  it.each([
    `<TextField type="date" />`,
    `<TextField type='datetime-local' />`,
    `<input type={"time"} />`,
    `slotProps={{ htmlInput: { type: "datetime-local" } }}`,
    `{ type: "month" }`,
  ])("catches %s", (sample) => {
    expect(isNativeDateInput(sample)).toBe(true);
  });

  it.each([`{ type: "date", label: "Due" }`, `case "datetime":`])(
    "ignores the column data type in %s",
    (sample) => {
      expect(isNativeDateInput(sample)).toBe(false);
    }
  );
});
