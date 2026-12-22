import { describe, it, expect } from "@jest/globals";

import {
  coerceString,
  coerceNumber,
  coerceBoolean,
  coerceDate,
  coerceDatetime,
  coerceEnum,
  coerceJson,
  coerceArray,
  coerceReference,
  coerceReferenceArray,
  coerce,
  NUMBER_TOO_LARGE_MESSAGE,
  NUMBER_TOO_SMALL_MESSAGE,
} from "../../utils/coercion.util.js";

// ── coerceString ────────────────────────────────────────────────────

describe("coerceString", () => {
  it("returns null for null", () => {
    expect(coerceString(null)).toEqual({ value: null });
  });

  it("returns null for undefined", () => {
    expect(coerceString(undefined)).toEqual({ value: null });
  });

  it("converts a number to string", () => {
    expect(coerceString(42)).toEqual({ value: "42" });
  });

  it("converts an object to string", () => {
    expect(coerceString({ a: 1 })).toEqual({ value: "[object Object]" });
  });

  it("passes through a string", () => {
    expect(coerceString("hello")).toEqual({ value: "hello" });
  });
});

// ── coerceNumber ────────────────────────────────────────────────────

describe("coerceNumber", () => {
  it("returns null for null", () => {
    expect(coerceNumber(null)).toEqual({ value: null });
  });

  it("returns null for undefined", () => {
    expect(coerceNumber(undefined)).toEqual({ value: null });
  });

  it("returns null for empty string", () => {
    expect(coerceNumber("")).toEqual({ value: null });
  });

  it("passes through a valid number", () => {
    expect(coerceNumber(42)).toEqual({ value: "42" });
  });

  it("returns error for NaN number", () => {
    expect(coerceNumber(NaN)).toEqual({
      value: null,
      error: "Expected a number",
    });
  });

  it("parses a simple numeric string", () => {
    expect(coerceNumber("123.45")).toEqual({ value: "123.45" });
  });

  it("strips commas from formatted numbers", () => {
    expect(coerceNumber("1,234.56")).toEqual({ value: "1234.56" });
  });

  it("strips dollar sign", () => {
    expect(coerceNumber("$99")).toEqual({ value: "99" });
  });

  it("strips euro sign", () => {
    expect(coerceNumber("€50")).toEqual({ value: "50" });
  });

  it("handles European format with eu hint", () => {
    expect(coerceNumber("1.234,56", "eu")).toEqual({ value: "1234.56" });
  });

  it("handles European format with comma hint", () => {
    expect(coerceNumber("1.234,56", ",")).toEqual({ value: "1234.56" });
  });

  it("returns error for non-numeric string", () => {
    expect(coerceNumber("abc")).toEqual({
      value: null,
      error: "Expected a number",
    });
  });

  it("handles whitespace-padded numbers", () => {
    expect(coerceNumber("  42  ")).toEqual({ value: "42" });
  });

  // #968: parseFloat kept the leading number and dropped the rest.
  it.each(["10 HP", "25 + 1/s", "10%", "5kg", "1.2.3", "12abc", "-", "."])(
    "rejects %p, which isn't wholly a number",
    (input) => {
      expect(coerceNumber(input)).toEqual({
        value: null,
        error: "Expected a number",
      });
    }
  );

  it.each([
    ["-7", "-7"],
    ["+3.5", "3.5"],
    [".5", "0.5"],
    ["5.", "5"],
    ["1e3", "1000"],
    ["2.5E-2", "0.025"],
    ["$ 1 234", "1234"],
  ])("accepts %p as %p", (input, expected) => {
    expect(coerceNumber(input)).toEqual({ value: expected });
  });

  // #1349: an exact decimal can't overflow, but no column stores more than
  // MAX_INTEGER_DIGITS digits before the point.
  it.each(["1e400", "-1e400", "1" + "0".repeat(28)])(
    "rejects %p, which is too large to store",
    (input) => {
      expect(coerceNumber(input)).toEqual({
        value: null,
        error: NUMBER_TOO_LARGE_MESSAGE,
      });
    }
  );

  it.each(["1e999999999", "1e" + "9".repeat(40)])(
    "rejects %p without expanding it",
    (input) => {
      expect(coerceNumber(input)).toEqual({
        value: null,
        error: NUMBER_TOO_LARGE_MESSAGE,
      });
    }
  );

  it("rejects a value too small to keep exactly, saying so", () => {
    expect(coerceNumber("1e-999999999")).toEqual({
      value: null,
      error: NUMBER_TOO_SMALL_MESSAGE,
    });
  });

  it("keeps 28 digits before the point", () => {
    expect(coerceNumber("9".repeat(28))).toEqual({ value: "9".repeat(28) });
  });

  it("rejects a non-finite number value", () => {
    expect(coerceNumber(Infinity)).toEqual({
      value: null,
      error: "Expected a number",
    });
  });

  // #968 adversarial walk: the catalog's Decimal and Integer columns carry
  // display patterns with a grouping comma. Any comma used to switch to the
  // European rule, so "12.5" was stored as 125 and ".5" as 5.
  it.each([
    ["12.5", "#,##0.00", "12.5"],
    [".5", "#,##0.00", "0.5"],
    ["$1,234.56", "#,##0.00", "1234.56"],
    ["1,234.56", "$#,##0.00", "1234.56"],
    ["1,234.567", "#,##0.000", "1234.567"],
    ["1,234", "#,##0", "1234"],
    ["¥1,234", "¥#,##0", "1234"],
  ])(
    "reads %p under the US display pattern %p as %p",
    (input, format, expected) => {
      expect(coerceNumber(input, format)).toEqual({ value: expected });
    }
  );

  it.each([
    ["1.234,56", "eu", "1234.56"],
    ["1.234,56", ",", "1234.56"],
    ["1.234,56", "#.##0,00", "1234.56"],
    ["12,5", "0,00", "12.5"],
  ])(
    "reads %p under the European format %p as %p",
    (input, format, expected) => {
      expect(coerceNumber(input, format)).toEqual({ value: expected });
    }
  );

  // #1349 adversarial walk: a separator that doesn't group thousands was
  // stripped anyway, so "1.234,5" stored as 1.23 (read as 1.2345).
  it.each([
    ["1.234,5", null],
    ["12,5", null],
    ["1,23,456", null],
    ["1,2345.6", null],
    [",5", null],
    ["12.5", "eu"],
    ["1.23,4", "eu"],
    ["1.2345,6", ","],
  ])(
    "refuses %p, whose separators don't group thousands (format %p)",
    (input, format) => {
      expect(coerceNumber(input, format)).toEqual({
        value: null,
        error: "Expected a number",
      });
    }
  );

  it.each([
    ["-1,234,567.89", null, "-1234567.89"],
    ["1,234.", null, "1234"],
    ["1.234.567,89", "eu", "1234567.89"],
    ["-1.234", "eu", "-1234"],
  ])("still reads grouped %p (format %p) as %p", (input, format, expected) => {
    expect(coerceNumber(input, format)).toEqual({ value: expected });
  });

  it("rejects trailing text in EU format too", () => {
    expect(coerceNumber("1.234,56 EUR", "eu")).toEqual({
      value: null,
      error: "Expected a number",
    });
  });

  // #1349: the column's scale rounds, half-even; the mapping format doesn't.
  it.each([
    ["12.345", 2, "12.34"],
    ["12.355", 2, "12.36"],
    ["2.5", 0, "2"],
    ["3.5", 0, "4"],
    ["-2.5", 0, "-2"],
    ["1", 2, "1.00"],
    ["$1,234.567", 2, "1234.57"],
  ])("rounds %p to scale %p as %p", (input, scale, expected) => {
    expect(coerceNumber(input, null, { scale })).toEqual({ value: expected });
  });

  it("rounds a JS number by its shortest decimal, not its binary value", () => {
    // 1.005 is 1.00499999999999989... in binary; toFixed(2) gives "1.00".
    expect(coerceNumber(1.005, null, { scale: 2 })).toEqual({ value: "1.00" });
    expect(coerceNumber(0.1 + 0.2)).toEqual({ value: "0.30000000000000004" });
    expect(coerceNumber(0.1)).toEqual({ value: "0.1" });
  });

  it("keeps every digit when the column has no scale", () => {
    expect(coerceNumber("0.123456789012345678901")).toEqual({
      value: "0.123456789012345678901",
    });
    expect(coerceNumber("12.345", null, { scale: null })).toEqual({
      value: "12.345",
    });
  });

  it("gives the retired currency and precision formats no meaning", () => {
    expect(coerceNumber("$19.999", "currency")).toEqual({ value: "19.999" });
    expect(coerceNumber("3.14159", "precision:2")).toEqual({
      value: "3.14159",
    });
  });
});

// ── coerceBoolean ───────────────────────────────────────────────────

describe("coerceBoolean", () => {
  it("returns null for null", () => {
    expect(coerceBoolean(null)).toEqual({ value: null });
  });

  it("returns null for undefined", () => {
    expect(coerceBoolean(undefined)).toEqual({ value: null });
  });

  it("returns null for empty string", () => {
    expect(coerceBoolean("")).toEqual({ value: null });
  });

  it("passes through true", () => {
    expect(coerceBoolean(true)).toEqual({ value: true });
  });

  it("passes through false", () => {
    expect(coerceBoolean(false)).toEqual({ value: false });
  });

  it.each(["true", "yes", "1", "on", "TRUE", "Yes"])(
    'maps "%s" to true',
    (v) => {
      expect(coerceBoolean(v)).toEqual({ value: true });
    }
  );

  it.each(["false", "no", "0", "off", "FALSE", "No"])(
    'maps "%s" to false',
    (v) => {
      expect(coerceBoolean(v)).toEqual({ value: false });
    }
  );

  it("returns error for unrecognized string", () => {
    expect(coerceBoolean("maybe")).toEqual({
      value: null,
      error: "Expected a boolean",
    });
  });

  it("uses custom format labels — true label", () => {
    expect(coerceBoolean("active", "active/inactive")).toEqual({ value: true });
  });

  it("uses custom format labels — false label", () => {
    expect(coerceBoolean("inactive", "active/inactive")).toEqual({
      value: false,
    });
  });

  it("uses custom format labels — case insensitive", () => {
    expect(coerceBoolean("ACTIVE", "active/inactive")).toEqual({ value: true });
  });

  it("returns error for unrecognized custom label", () => {
    const result = coerceBoolean("unknown", "active/inactive");
    expect(result.value).toBeNull();
    expect(result.error).toContain("active");
    expect(result.error).toContain("inactive");
  });
});

// ── coerceDate ──────────────────────────────────────────────────────

describe("coerceDate", () => {
  it("returns null for null", () => {
    expect(coerceDate(null)).toEqual({ value: null });
  });

  it("returns null for undefined", () => {
    expect(coerceDate(undefined)).toEqual({ value: null });
  });

  it("parses an ISO date string", () => {
    expect(coerceDate("2024-01-15")).toEqual({ value: "2024-01-15" });
  });

  it("parses an ISO datetime and extracts date", () => {
    expect(coerceDate("2024-01-15T10:30:00.000Z")).toEqual({
      value: "2024-01-15",
    });
  });

  it("parses with a format hint", () => {
    expect(coerceDate("01/15/2024", "MM/dd/yyyy")).toEqual({
      value: "2024-01-15",
    });
  });

  it("parses DD-MM-YYYY format", () => {
    expect(coerceDate("15-01-2024", "dd-MM-yyyy")).toEqual({
      value: "2024-01-15",
    });
  });

  it("returns error for invalid date", () => {
    expect(coerceDate("not-a-date")).toEqual({
      value: null,
      error: "Expected a valid date",
    });
  });

  it("returns error for empty string", () => {
    expect(coerceDate("")).toEqual({
      value: null,
      error: "Expected a valid date",
    });
  });

  it("parses YYYY-MM-DD format (moment.js convention) without throwing", () => {
    // AI tools emit moment.js tokens; YYYY must be normalised to yyyy before date-fns sees it
    expect(coerceDate("2021-09-05", "YYYY-MM-DD")).toEqual({
      value: "2021-09-05",
    });
  });

  it("parses DD/MM/YYYY format (moment.js convention) without throwing", () => {
    expect(coerceDate("05/09/2021", "DD/MM/YYYY")).toEqual({
      value: "2021-09-05",
    });
  });

  it("parses mixed-case format MM/DD/YYYY without throwing", () => {
    expect(coerceDate("09/05/2021", "MM/DD/YYYY")).toEqual({
      value: "2021-09-05",
    });
  });

  it("returns date error gracefully for a completely malformed format string", () => {
    // Should not throw even if date-fns cannot interpret the format at all
    expect(() => coerceDate("2021-09-05", "!!!invalid!!!")).not.toThrow();
    const result = coerceDate("05/09/2021", "!!!invalid!!!");
    expect(result.value).toBeNull();
    expect(result.error).toBe("Expected a valid date");
    // An ISO value is unambiguous, so it parses whatever the format (#968).
    expect(coerceDate("2021-09-05", "!!!invalid!!!").error).toBeUndefined();
  });
});

// ── coerceDatetime ──────────────────────────────────────────────────

// #968 adversarial walk: native parsing rolled an impossible day over
// ("2026-02-30" → 2026-03-02) and stored it as valid.
describe("impossible ISO dates (#968)", () => {
  it.each([
    "2026-02-30",
    "2026-02-29",
    "2026-04-31",
    "2026-00-10",
    "2026-01-32",
  ])("rejects %p rather than rolling it over", (input) => {
    expect(coerceDate(input).error).toBe("Expected a valid date");
    expect(coerceDatetime(input).error).toBe("Expected a valid datetime");
    expect(coerceDate(input, "MM/dd/yyyy").error).toBe("Expected a valid date");
  });

  it.each([
    "2026-01-02T24:00:00Z",
    "2026-01-02T12:60:00Z",
    "2026-01-02T12:00:61Z",
  ])("rejects the impossible time %p", (input) => {
    expect(coerceDatetime(input).error).toBe("Expected a valid datetime");
  });

  it("still accepts a leap day and the last day of a month", () => {
    expect(coerceDate("2024-02-29")).toEqual({ value: "2024-02-29" });
    expect(coerceDate("2026-04-30")).toEqual({ value: "2026-04-30" });
    expect(coerceDatetime("2026-12-31T23:59:59Z")).toEqual({
      value: "2026-12-31T23:59:59.000Z",
    });
  });
});

// #1407: the date-time field and the agent send an instant with the offset
// of the zone it was entered in; the stored value is that instant, in UTC.
describe("datetime with a zone offset (#1407)", () => {
  it.each([
    ["2026-12-21T14:30:00-05:00", "2026-12-21T19:30:00.000Z"],
    ["2026-06-01T09:00:00+09:00", "2026-06-01T00:00:00.000Z"],
    ["2026-03-08T03:30:00-04:00", "2026-03-08T07:30:00.000Z"],
  ])("stores %p as the instant %p", (input, stored) => {
    expect(coerceDatetime(input)).toEqual({ value: stored });
  });

  it("keeps the instant across an offset that crosses midnight", () => {
    expect(coerceDatetime("2026-12-31T23:30:00-08:00")).toEqual({
      value: "2027-01-01T07:30:00.000Z",
    });
  });
});

// #968: a format describes how a text date is written. A typed spreadsheet
// date arrives as ISO 8601 (or a Date), which is unambiguous, so it parses
// even when it doesn't match the binding's format.
describe("date coercion with a format, given ISO input (#968)", () => {
  it("parses an ISO date the format doesn't match", () => {
    expect(coerceDate("2026-01-02", "MM/dd/yyyy")).toEqual({
      value: "2026-01-02",
    });
    expect(coerceDate("2026-01-02T00:00:00.000Z", "MM/dd/yyyy")).toEqual({
      value: "2026-01-02",
    });
  });

  it("parses an ISO datetime the format doesn't match, keeping milliseconds", () => {
    expect(
      coerceDatetime("2026-01-02T03:04:05.678Z", "MM/dd/yyyy HH:mm")
    ).toEqual({ value: "2026-01-02T03:04:05.678Z" });
  });

  it("parses a Date object whatever the format", () => {
    expect(
      coerceDatetime(new Date("2026-01-02T03:04:05.678Z"), "MM/dd/yyyy")
    ).toEqual({ value: "2026-01-02T03:04:05.678Z" });
  });

  it("still applies the format to text it matches", () => {
    expect(coerceDate("01/02/2026", "MM/dd/yyyy")).toEqual({
      value: "2026-01-02",
    });
  });

  it("still rejects text that is neither the format nor ISO", () => {
    expect(coerceDate("Academy", "MM/dd/yyyy").error).toBeDefined();
    expect(coerceDate("02/01/2026x", "MM/dd/yyyy").error).toBeDefined();
  });
});

// #1217 code review: a formatted date was parsed in the server's local time
// zone (date-fns parse with no `in`), while everything else here is UTC. On a
// server ahead of UTC, local midnight is the previous day in UTC, so a
// date-only value landed a day early. These only bite when the process runs
// outside UTC (jest's sandboxed process.env can't switch the zone mid-run):
// `TZ=Pacific/Auckland npm run test:unit -- --testPathPattern=coercion`
// failed 8 cases before the fix.
describe("formatted dates parse in UTC whatever the server's time zone", () => {
  it("keeps the day of a formatted date", () => {
    expect(coerceDate("01/15/2024", "MM/dd/yyyy")).toEqual({
      value: "2024-01-15",
    });
  });

  it("keeps the wall-clock time of a formatted datetime, as UTC", () => {
    expect(coerceDatetime("01/15/2024 14:30", "MM/dd/yyyy HH:mm")).toEqual({
      value: "2024-01-15T14:30:00.000Z",
    });
  });
});

describe("coerceDatetime", () => {
  it("returns null for null", () => {
    expect(coerceDatetime(null)).toEqual({ value: null });
  });

  it("parses an ISO datetime string", () => {
    const result = coerceDatetime("2024-01-15T10:30:00.000Z");
    expect(result.error).toBeUndefined();
    // DateFactory.format with XXX may output Z or +00:00 for UTC
    expect(result.value).toMatch(/^2024-01-15T10:30:00\.000(Z|\+00:00)$/);
  });

  it("parses a date-only string and adds time component", () => {
    const result = coerceDatetime("2024-01-15");
    expect(result.error).toBeUndefined();
    expect((result.value as string).startsWith("2024-01-15T")).toBe(true);
  });

  it("parses with a format hint", () => {
    const result = coerceDatetime("01/15/2024 14:30", "MM/dd/yyyy HH:mm");
    expect(result.error).toBeUndefined();
    expect((result.value as string).startsWith("2024-01-15T")).toBe(true);
  });

  it("returns error for invalid datetime", () => {
    expect(coerceDatetime("not-a-date")).toEqual({
      value: null,
      error: "Expected a valid datetime",
    });
  });

  it("parses YYYY-MM-DD HH:mm:ss format (moment.js convention) without throwing", () => {
    const result = coerceDatetime("2021-09-05 14:30:00", "YYYY-MM-DD HH:mm:ss");
    expect(result.error).toBeUndefined();
    expect((result.value as string).startsWith("2021-09-05T")).toBe(true);
  });

  it("returns datetime error gracefully for a completely malformed format string", () => {
    expect(() => coerceDatetime("2021-09-05", "!!!invalid!!!")).not.toThrow();
    const result = coerceDatetime("05/09/2021", "!!!invalid!!!");
    expect(result.value).toBeNull();
    expect(result.error).toBe("Expected a valid datetime");
    // An ISO value is unambiguous, so it parses whatever the format (#968).
    expect(coerceDatetime("2021-09-05", "!!!invalid!!!").error).toBeUndefined();
  });
});

// ── coerceEnum ──────────────────────────────────────────────────────

describe("coerceEnum", () => {
  it("returns null for null", () => {
    expect(coerceEnum(null)).toEqual({ value: null });
  });

  it("passes through as string", () => {
    expect(coerceEnum("active")).toEqual({ value: "active" });
  });

  it("converts number to string", () => {
    expect(coerceEnum(1)).toEqual({ value: "1" });
  });
});

// ── coerceJson ──────────────────────────────────────────────────────

describe("coerceJson", () => {
  it("returns null for null", () => {
    expect(coerceJson(null)).toEqual({ value: null });
  });

  it("passes through an object", () => {
    const obj = { a: 1, b: "two" };
    expect(coerceJson(obj)).toEqual({ value: obj });
  });

  it("passes through an array", () => {
    const arr = [1, 2, 3];
    expect(coerceJson(arr)).toEqual({ value: arr });
  });

  it("parses a valid JSON string", () => {
    expect(coerceJson('{"key":"value"}')).toEqual({
      value: { key: "value" },
    });
  });

  it("returns error for invalid JSON string", () => {
    expect(coerceJson("{bad json}")).toEqual({
      value: null,
      error: "Invalid JSON",
    });
  });

  it("returns error for non-object, non-string types", () => {
    expect(coerceJson(42)).toEqual({ value: null, error: "Invalid JSON" });
  });
});

// ── coerceArray ─────────────────────────────────────────────────────

describe("coerceArray", () => {
  it("returns null for null", () => {
    expect(coerceArray(null)).toEqual({ value: null });
  });

  it("passes through an array", () => {
    expect(coerceArray([1, 2])).toEqual({ value: [1, 2] });
  });

  it("splits a comma-separated string", () => {
    expect(coerceArray("a,b,c")).toEqual({ value: ["a", "b", "c"] });
  });

  it("trims whitespace when splitting", () => {
    expect(coerceArray("a , b , c")).toEqual({ value: ["a", "b", "c"] });
  });

  it("uses custom delimiter from format", () => {
    expect(coerceArray("a|b|c", "|")).toEqual({ value: ["a", "b", "c"] });
  });

  it("wraps non-string, non-array values", () => {
    expect(coerceArray(42)).toEqual({ value: [42] });
  });
});

// ── coerceReference ─────────────────────────────────────────────────

describe("coerceReference", () => {
  it("returns null for null", () => {
    expect(coerceReference(null)).toEqual({ value: null });
  });

  it("converts to string", () => {
    expect(coerceReference("ref-123")).toEqual({ value: "ref-123" });
  });

  it("converts number to string", () => {
    expect(coerceReference(123)).toEqual({ value: "123" });
  });
});

// ── coerceReferenceArray ────────────────────────────────────────────

describe("coerceReferenceArray", () => {
  it("returns null for null", () => {
    expect(coerceReferenceArray(null)).toEqual({ value: null });
  });

  it("passes through an array", () => {
    expect(coerceReferenceArray(["a", "b"])).toEqual({ value: ["a", "b"] });
  });

  it("splits a comma-separated string", () => {
    expect(coerceReferenceArray("a,b,c")).toEqual({
      value: ["a", "b", "c"],
    });
  });

  it("uses custom delimiter from format", () => {
    expect(coerceReferenceArray("a|b|c", "|")).toEqual({
      value: ["a", "b", "c"],
    });
  });

  it("wraps non-string, non-array values", () => {
    expect(coerceReferenceArray(42)).toEqual({ value: [42] });
  });
});

// ── coerce (dispatcher) ────────────────────────────────────────────

describe("coerce", () => {
  it("routes string type to coerceString", () => {
    expect(coerce("string", 42)).toEqual({ value: "42" });
  });

  it("routes number type to coerceNumber", () => {
    expect(coerce("number", "$99")).toEqual({ value: "99" });
  });

  it("routes boolean type to coerceBoolean", () => {
    expect(coerce("boolean", "yes")).toEqual({ value: true });
  });

  it("routes date type to coerceDate", () => {
    expect(coerce("date", "2024-01-15")).toEqual({ value: "2024-01-15" });
  });

  it("routes datetime type to coerceDatetime", () => {
    const result = coerce("datetime", "2024-01-15T10:30:00.000Z");
    expect(result.error).toBeUndefined();
    expect((result.value as string).startsWith("2024-01-15T")).toBe(true);
  });

  it("routes enum type to coerceEnum", () => {
    expect(coerce("enum", "active")).toEqual({ value: "active" });
  });

  it("routes json type to coerceJson", () => {
    expect(coerce("json", '{"a":1}')).toEqual({ value: { a: 1 } });
  });

  it("routes array type to coerceArray", () => {
    expect(coerce("array", "a,b")).toEqual({ value: ["a", "b"] });
  });

  it("routes reference type to coerceReference", () => {
    expect(coerce("reference", "id-1")).toEqual({ value: "id-1" });
  });

  it("routes reference-array type to coerceReferenceArray", () => {
    expect(coerce("reference-array", "a,b")).toEqual({
      value: ["a", "b"],
    });
  });

  it("passes a geometry object through intact — not String()-ified (#316)", () => {
    const geom = {
      rings: [
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [0, 0],
        ],
      ],
    };
    // Must return the object, NOT "[object Object]" (which the audit rejects).
    expect(coerce("geometry", geom)).toEqual({ value: geom });
    // A JSON string is parsed like json.
    expect(coerce("geometry", '{"type":"Point","coordinates":[1,2]}')).toEqual({
      value: { type: "Point", coordinates: [1, 2] },
    });
  });

  it("passes format through to the coercion function", () => {
    expect(coerce("number", "1.234,56", "eu")).toEqual({ value: "1234.56" });
  });

  it("passes the column's scale to number coercion (#1349)", () => {
    expect(coerce("number", "2.345", null, { scale: 2 })).toEqual({
      value: "2.34",
    });
  });

  it("returns null for null across all types", () => {
    const types: Array<import("@portalai/core/models").ColumnDataType> = [
      "string",
      "number",
      "boolean",
      "date",
      "datetime",
      "enum",
      "json",
      "geometry",
      "array",
      "reference",
      "reference-array",
    ];
    for (const t of types) {
      expect(coerce(t, null)).toEqual({ value: null });
    }
  });
});
