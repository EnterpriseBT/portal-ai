/**
 * Date format guard (#1407). Every date and time the web app shows goes
 * through core's `date-display.util.ts` (`formatInstant`,
 * `formatCalendarDate`, `formatRelative`, `zoneLabel`), `DateTimeText`,
 * `CalendarDateText`, `timeColumn` or `Formatter`, so it reads
 * "21 Dec 2026, 14:30 EST" in every browser and locale and names its zone.
 * A locale formatter, a hand-cut ISO string or a raw clock read renders in
 * the browser's locale or zone, unlabelled.
 *
 * Patterns run over the source with strings and comments blanked, except the
 * date-fns `format` import, which is matched at the start of a line. Each
 * `ALLOWED` file says why it may; an entry that no longer matches fails, so
 * the list only shrinks. Core holds the same guard; keep `DATE_FORMATTING`
 * the same in both.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { blankLiterals, sourceFiles } from "./guard-source.util";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Over the blanked source. */
const DATE_FORMATTING = [
  /\.toLocaleDateString\s*\(/,
  /\.toLocaleTimeString\s*\(/,
  /\bIntl\s*\.\s*DateTimeFormat\b/,
  /\bIntl\s*\.\s*RelativeTimeFormat\b/,
  /\.toISOString\s*\(\s*\)\s*\.\s*(?:slice|substring)\s*\(/,
  /\.get(?:Hours|Minutes)\s*\(\s*\)/,
  /\brelativeTime\s*\(/,
  /\bnew\s+Date\s*\([^()]*\)\s*\.\s*toLocaleString\s*\(/,
  /\b\w*(?:At|Date|Time|Timestamp)\s*\.\s*toLocaleString\s*\(/,
];

/** Over the raw source: an import is a string, which blanking hides. */
const DATE_FNS_FORMAT_IMPORT =
  /^import\s*\{[^}]*\bformat\b[^}]*\}\s*from\s*["'](?:date-fns|@date-fns\/tz)["']/m;

const formatsDates = (source: string) =>
  DATE_FNS_FORMAT_IMPORT.test(source) ||
  DATE_FORMATTING.some((pattern) => pattern.test(blankLiterals(source)));

const ALLOWED: Record<string, string> = {
  "utils/period-set-display.util.ts":
    "today's calendar date in the org's zone, as YYYY-MM-DD for period maths",
  "utils/viewer-time-zone.util.ts":
    "reads the browser's zone name; formats nothing",
  "utils/release-arrival.util.ts":
    "compares the day a user joined with a release date; never shown",
};

describe("date format guard (#1407)", () => {
  const files = sourceFiles(SRC);
  const rel = (file: string) =>
    path.relative(SRC, file).split(path.sep).join("/");

  it("formats no date or time outside the display helpers in shipped web source", () => {
    expect(files.length).toBeGreaterThan(200);
    const offenders = files
      .filter((file) => formatsDates(readFileSync(file, "utf8")))
      .map(rel)
      .filter((file) => !(file in ALLOWED));
    expect(offenders).toEqual([]);
  });

  it("allows only files that still need it", () => {
    const stale = Object.keys(ALLOWED).filter(
      (file) => !formatsDates(readFileSync(path.join(SRC, file), "utf8"))
    );
    expect(stale).toEqual([]);
  });

  it.each([
    `new Date().toLocaleDateString()`,
    `value.toLocaleTimeString("en-US")`,
    `new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" })`,
    `new Intl.RelativeTimeFormat("en")`,
    `date.toISOString().slice(0, 10)`,
    `d.toISOString().substring(0, 16)`,
    `const h = when.getHours();`,
    `when.getMinutes()`,
    `relativeTime(job.created)`,
    `new Date(row.updated).toLocaleString()`,
    `lastSyncedAt.toLocaleString()`,
    `portal.createdTimestamp.toLocaleString("en-US")`,
    `import { format } from "date-fns";`,
    `import { addDays, format } from "date-fns";`,
    `import { format } from "@date-fns/tz";`,
  ])("catches %s", (sample) => {
    expect(formatsDates(sample)).toBe(true);
  });

  it.each([
    `count.toLocaleString()`,
    `seats.toLocaleString("en-US")`,
    `// new Date().toLocaleDateString()`,
    `const hint = "call toLocaleDateString() never";`,
    `import { addDays } from "date-fns";`,
    ` * import { format } from "date-fns";`,
    `formatInstant(value, zone, "minute")`,
    `new Date(value).toISOString()`,
  ])("ignores %s", (sample) => {
    expect(formatsDates(sample)).toBe(false);
  });
});
