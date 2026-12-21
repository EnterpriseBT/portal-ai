/**
 * Date format guard (#1407). Every date and time core shows goes through
 * `date-display.util.ts` (`formatInstant`, `formatCalendarDate`,
 * `formatRelative`, `zoneLabel`) or the components built on it, so it reads
 * "21 Dec 2026, 14:30 EST" in every browser and locale and names its zone.
 * A locale formatter, a hand-cut ISO string or a raw clock read renders in
 * the browser's locale or zone, unlabelled.
 *
 * Patterns run over the source with strings and comments blanked, except the
 * date-fns `format` import, which is matched at the start of a line. Each
 * `ALLOWED` file says why it may; an entry that no longer matches fails, so
 * the list only shrinks. Web holds the same guard; keep `DATE_FORMATTING`
 * the same in both.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { blankLiterals, sourceFiles } from "./guard-source.util";

const SRC = path.join(process.cwd(), "src");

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
  "utils/date-display.util.ts": "the formatter everything else uses",
  "utils/time-zone.util.ts":
    "validates zones and labels their offsets for the zone picker",
  "utils/period-set.util.ts":
    "date arithmetic on calendar days held as UTC midnights; never shown",
  "utils/date.factory.ts":
    "zoned date arithmetic and the API's stored-value formats; nothing shows them",
  "ui/DateField.tsx":
    "formats the emitted `yyyy-MM-dd` value, not what the field shows",
};

describe("date format guard (#1407)", () => {
  const files = sourceFiles(SRC);
  const rel = (file: string) =>
    path.relative(SRC, file).split(path.sep).join("/");

  it("formats no date or time outside the display helpers in core source", () => {
    expect(files.length).toBeGreaterThan(100);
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
