import { formatNumber } from "@portalai/core/utils";
import type { DisplayZone, NumberDisplay } from "@portalai/core/utils";

import { Formatter } from "../utils/format.util";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };
const USD: NumberDisplay = {
  scale: 2,
  unit: { currency: "USD", named: null, label: "USD" },
};

describe("Formatter", () => {
  // ── format (dispatch) ───────────────────────────────────────────

  describe("format", () => {
    it("returns dash for null", () => {
      expect(Formatter.format(null, "string")).toBe("—");
    });

    it("returns dash for undefined", () => {
      expect(Formatter.format(undefined, "number")).toBe("—");
    });

    it("delegates to the correct type formatter", () => {
      expect(Formatter.format(true, "boolean")).toBe("Yes");
      expect(Formatter.format("hello", "string")).toBe("hello");
    });

    it("passes options through to type-specific formatters", () => {
      expect(
        Formatter.format(true, "boolean", {
          boolean: { trueLabel: "Active" },
        })
      ).toBe("Active");

      expect(
        Formatter.format("2025-06-15T10:30:00Z", "datetime", { zone: NY })
      ).toBe("15 Jun 2025, 06:30 EDT");
    });
  });

  // ── string ──────────────────────────────────────────────────────

  describe("string", () => {
    it("converts value to string", () => {
      expect(Formatter.string("hello")).toBe("hello");
      expect(Formatter.string(42)).toBe("42");
    });
  });

  // ── number ──────────────────────────────────────────────────────

  describe("number", () => {
    it("shows a number by formatNumber, exactly as stored without a display", () => {
      expect(Formatter.number(1000)).toBe(
        formatNumber(1000, { scale: null, unit: null })
      );
      // #1349: the exact digits, never through a float.
      expect(Formatter.number("12345678901234567890.12")).toBe(
        formatNumber("12345678901234567890.12", { scale: null, unit: null })
      );
      expect(Formatter.number("12345678901234567890.12")).toContain(".12");
    });

    it("shows a column's places and unit", () => {
      expect(Formatter.number("1234.5", USD)).toBe(formatNumber("1234.5", USD));
      expect(Formatter.format("1234.5", "number", { display: USD })).toMatch(
        /^\$1.234.50$/
      );
    });

    it("returns string as-is for non-numeric input", () => {
      expect(Formatter.number("abc")).toBe("abc");
    });
  });

  // ── boolean ─────────────────────────────────────────────────────

  describe("boolean", () => {
    it("returns Yes for truthy by default", () => {
      expect(Formatter.boolean(true)).toBe("Yes");
      expect(Formatter.boolean(1)).toBe("Yes");
    });

    it("returns No for falsy by default", () => {
      expect(Formatter.boolean(false)).toBe("No");
      expect(Formatter.boolean(0)).toBe("No");
    });

    it("uses custom trueLabel", () => {
      expect(Formatter.boolean(true, { trueLabel: "Active" })).toBe("Active");
    });

    it("uses custom falseLabel", () => {
      expect(Formatter.boolean(false, { falseLabel: "Inactive" })).toBe(
        "Inactive"
      );
    });

    it("uses both custom labels together", () => {
      const opts = { trueLabel: "On", falseLabel: "Off" };
      expect(Formatter.boolean(true, opts)).toBe("On");
      expect(Formatter.boolean(false, opts)).toBe("Off");
    });
  });

  // ── date (#1407: a calendar date, shown as written) ──────────

  describe("date", () => {
    it("formats a calendar date in the app's format", () => {
      expect(Formatter.date("2025-06-15")).toBe("15 Jun 2025");
    });

    it("never moves the day through a zone", () => {
      expect(Formatter.date("2025-01-01T00:00:00-10:00")).toBe("01 Jan 2025");
    });

    it("returns raw value for invalid date", () => {
      expect(Formatter.date("not-a-date")).toBe("not-a-date");
    });
  });

  // ── datetime (#1407: an instant, in a zone, labelled) ───────────

  describe("datetime", () => {
    it("formats an instant in the given zone, with the zone", () => {
      expect(Formatter.datetime("2025-12-15T19:30:00Z", NY)).toBe(
        "15 Dec 2025, 14:30 EST"
      );
    });

    it("formats epoch milliseconds (a record's created time)", () => {
      expect(Formatter.datetime(Date.parse("2025-12-15T19:30:00Z"), NY)).toBe(
        "15 Dec 2025, 14:30 EST"
      );
    });

    it("labels UTC when no zone is given, never a silent local time", () => {
      expect(Formatter.format("2025-06-15T10:30:00Z", "datetime")).toBe(
        "15 Jun 2025, 10:30 UTC"
      );
    });

    it("reads a zoneless datetime as UTC", () => {
      expect(Formatter.datetime("2025-06-15T10:00", NY)).toBe(
        "15 Jun 2025, 06:00 EDT"
      );
    });

    it("returns raw value for invalid datetime", () => {
      expect(Formatter.datetime("nope", NY)).toBe("nope");
    });
  });

  // ── enum ────────────────────────────────────────────────────────

  describe("enum", () => {
    it("converts to string", () => {
      expect(Formatter.enum("active")).toBe("active");
    });
  });

  // ── json ────────────────────────────────────────────────────────

  describe("json", () => {
    it("returns string values as-is", () => {
      expect(Formatter.json('{"a":1}')).toBe('{"a":1}');
    });

    it("stringifies objects", () => {
      expect(Formatter.json({ a: 1 })).toBe('{"a":1}');
    });

    it("stringifies arrays", () => {
      expect(Formatter.json([1, 2])).toBe("[1,2]");
    });
  });

  // ── array ───────────────────────────────────────────────────────

  describe("array", () => {
    it("joins array elements with comma", () => {
      expect(Formatter.array(["a", "b", "c"])).toBe("a, b, c");
    });

    it("returns string for non-array", () => {
      expect(Formatter.array("not-array")).toBe("not-array");
    });
  });

  // ── reference ───────────────────────────────────────────────────

  describe("reference", () => {
    it("converts to string", () => {
      expect(Formatter.reference("ref-123")).toBe("ref-123");
    });
  });

  // ── canonicalFormat support ────────────────────────────────────

  describe("format with canonicalFormat", () => {
    // #1407: a column's canonicalFormat governs parsing, not display.
    it("ignores canonicalFormat for a date", () => {
      expect(
        Formatter.format("2025-06-15", "date", {
          canonicalFormat: "dd/MM/yyyy",
        })
      ).toBe("15 Jun 2025");
    });

    it("ignores canonicalFormat for a datetime", () => {
      expect(
        Formatter.format("2025-06-15T10:30:00Z", "datetime", {
          canonicalFormat: "HH:mm",
          zone: NY,
        })
      ).toBe("15 Jun 2025, 06:30 EDT");
    });

    it("never formats a number by canonicalFormat (#1349)", () => {
      expect(
        Formatter.format(42, "number", { canonicalFormat: "$#,##0.00" })
      ).toBe(formatNumber(42, { scale: null, unit: null }));
    });

    it("ignores canonicalFormat when null", () => {
      expect(
        Formatter.format("2025-06-15", "date", { canonicalFormat: null })
      ).toBe("15 Jun 2025");
    });

    it("ignores canonicalFormat for string type", () => {
      expect(
        Formatter.format("hello", "string", { canonicalFormat: "UPPER" })
      ).toBe("hello");
    });
  });
});
