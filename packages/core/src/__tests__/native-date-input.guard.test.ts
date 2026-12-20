/**
 * Native date input guard (#1398). Core's own date and date-time inputs are
 * `DateField` and `DateTimeField`, and nothing else in core renders a native
 * `type="date"`, `type="datetime-local"`, `time`, `month` or `week` input:
 * those look and behave differently by browser and follow its locale. The
 * allowlist is empty and stays so. Web holds the same guard over its source.
 *
 * Bare `type: "date"` isn't matched: in core it's a column's data type.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SRC = path.join(process.cwd(), "src");

/** Every `.ts`/`.tsx` under `dir`, skipping tests and stories. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "__tests__" || name === "stories"
        ? []
        : sourceFiles(full);
    }
    return /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name)
      ? [full]
      : [];
  });

const NATIVE_DATE_INPUT = [
  /\btype\s*=\s*\{?\s*["'](?:date|datetime-local|time|month|week)["']/,
  /\btype\s*:\s*["'](?:datetime-local|time|month|week)["']/,
];

const isNativeDateInput = (source: string) =>
  NATIVE_DATE_INPUT.some((pattern) => pattern.test(source));

const ALLOWED: string[] = [];

describe("native date input guard (#1398)", () => {
  it("renders no native date or time input in core source", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const offenders = files
      .filter((file) => isNativeDateInput(readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file))
      .filter((file) => !ALLOWED.includes(file));
    expect(offenders).toEqual([]);
  });

  it.each([
    `<TextField type="date" />`,
    `<input type={"datetime-local"} />`,
    `{ htmlInput: { type: "time" } }`,
  ])("catches %s", (sample) => {
    expect(isNativeDateInput(sample)).toBe(true);
  });

  it("ignores the column data type", () => {
    expect(isNativeDateInput(`{ type: "date", label: "Due" }`)).toBe(false);
  });
});
