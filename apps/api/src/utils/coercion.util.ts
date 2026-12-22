import { isValid, parse } from "date-fns";

import {
  DateFactory,
  MAX_FRACTION_DIGITS,
  MAX_INTEGER_DIGITS,
  parseDecimal,
  roundHalfEven,
} from "@portalai/core/utils";
import type { ColumnDataType } from "@portalai/core/models";

const utcDateFactory = new DateFactory("UTC");

export interface CoercionResult {
  value: unknown;
  error?: string;
}

function isNullish(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

export function coerceString(value: unknown): CoercionResult {
  if (isNullish(value)) return { value: null };
  return { value: String(value) };
}

/**
 * Whether a mapping's number format means a comma decimal separator: `eu`, a
 * bare `,`, or a pattern whose decimal separator is the comma (`#.##0,00`,
 * `0,00`). A display pattern like `#,##0.00` or `$#,##0` uses the comma for
 * grouping, and the catalog's Decimal and Integer columns carry one by
 * default: treating any comma as European read "12.5" as 125 (#968).
 */
function isEuropeanNumberFormat(format?: string | null): boolean {
  if (!format) return false;
  if (format === "eu" || format === ",") return true;
  const pattern = format.replace(/[^#0.,]/g, "");
  const lastComma = pattern.lastIndexOf(",");
  if (lastComma < 0) return false;
  const lastDot = pattern.lastIndexOf(".");
  if (lastDot >= 0) return lastComma > lastDot;
  // Only commas: a grouping comma is followed by exactly three digits
  // (`#,##0`); anything else after the last comma is decimals (`0,00`).
  return pattern.length - lastComma - 1 !== 3;
}

/** A number whose commas group thousands: `1,234` or `-1,234,567.89`. */
const US_GROUPED = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/;
/** A number whose dots group thousands: `1.234` or `1.234.567,89`. */
const EU_GROUPED = /^[+-]?\d{1,3}(\.\d{3})+(,\d*)?$/;

/** A whole numeric literal, once currency and grouping are stripped. */
const NUMERIC_LITERAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** #1349: how a number column stores what it's given. */
export interface CoerceOptions {
  /** Decimal places to round to, half-even; null keeps the value exactly. */
  scale?: number | null;
}

export const NUMBER_TOO_LARGE_MESSAGE = `Number has more than ${MAX_INTEGER_DIGITS} digits before the decimal point`;
export const NUMBER_TOO_SMALL_MESSAGE = `Number has more than ${MAX_FRACTION_DIGITS} digits after the decimal point`;

/**
 * A number column's value as an exact decimal string (#1349), rounded
 * half-even to the column's scale when it has one. A JS number is read by
 * its shortest round-trip decimal, so `0.1` stores as `"0.1"`.
 */
export function coerceNumber(
  value: unknown,
  format?: string | null,
  options: CoerceOptions = {}
): CoercionResult {
  if (isNullish(value)) return { value: null };

  let literal: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { value: null, error: "Expected a number" };
    }
    literal = String(value);
  } else {
    let str = String(value).trim();
    if (str === "") return { value: null };

    // Strip currency symbols and whitespace, then the grouping separator.
    str = str.replace(/[$€£¥\s]/g, "");
    // #1349: a grouping separator must group thousands, or the value is
    // misread: "1.234,5" under the US rule would store as 1.2345.
    if (isEuropeanNumberFormat(format)) {
      // European format: 1.234,56 → 1234.56
      if (str.includes(".") && !EU_GROUPED.test(str)) {
        return { value: null, error: "Expected a number" };
      }
      str = str.replace(/\./g, "").replace(",", ".");
    } else {
      if (str.includes(",") && !US_GROUPED.test(str)) {
        return { value: null, error: "Expected a number" };
      }
      str = str.replace(/,/g, "");
    }
    // #968: what's left must be wholly a number ("10 HP" is an error, not 10).
    if (!NUMERIC_LITERAL.test(str)) {
      return { value: null, error: "Expected a number" };
    }
    literal = str;
  }

  const decimal = parseDecimal(literal);
  if (decimal === null) {
    return {
      value: null,
      error: /e-\d/i.test(literal)
        ? NUMBER_TOO_SMALL_MESSAGE
        : NUMBER_TOO_LARGE_MESSAGE,
    };
  }
  const scale = options.scale;
  return {
    value:
      scale === null || scale === undefined
        ? decimal
        : roundHalfEven(decimal, scale),
  };
}

export function coerceBoolean(
  value: unknown,
  format?: string | null
): CoercionResult {
  if (isNullish(value)) return { value: null };
  if (typeof value === "boolean") return { value };

  const str = String(value).trim().toLowerCase();
  if (str === "") return { value: null };

  // Custom label pair: "active/inactive"
  if (format && format.includes("/")) {
    const [trueLabel, falseLabel] = format.split("/");
    if (str === trueLabel.trim().toLowerCase()) return { value: true };
    if (str === falseLabel.trim().toLowerCase()) return { value: false };
    return {
      value: null,
      error: `Expected "${trueLabel.trim()}" or "${falseLabel.trim()}"`,
    };
  }

  const TRUTHY = new Set(["true", "yes", "1", "on"]);
  const FALSY = new Set(["false", "no", "0", "off"]);

  if (TRUTHY.has(str)) return { value: true };
  if (FALSY.has(str)) return { value: false };
  return { value: null, error: "Expected a boolean" };
}

/**
 * Normalize a user/AI-supplied date format string to date-fns tokens.
 * AI tools often emit moment.js conventions (YYYY, DD) which differ from
 * date-fns unicode tokens (yyyy, dd).  Replacing them prevents date-fns
 * from throwing RangeError on mixed week-year / calendar-date tokens.
 */
function normalizeDateFormat(fmt: string): string {
  return fmt.replace(/YYYY/g, "yyyy").replace(/YY/g, "yy").replace(/DD/g, "dd");
}

/**
 * Whether an ISO 8601 value names a real calendar date and time. Native
 * parsing rolls an impossible one over ("2026-02-30" → 2026-03-02) and
 * reports it valid (#968).
 */
function isRealIsoDate(str: string): boolean {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(str);
  if (!m) return true; // not ISO: nothing to check here
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return false;
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59)) {
    return false;
  }
  return m[6] === undefined || Number(m[6]) <= 59;
}

/** An ISO 8601 date, optionally with a time and offset. */
const ISO_8601 =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function parseDate(value: unknown, format?: string | null): Date | null {
  // A typed spreadsheet date (#968): already a date, whatever the format.
  if (value instanceof Date) {
    return isValid(value) ? value : null;
  }
  const str = String(value).trim();
  if (str === "") return null;
  if (!isRealIsoDate(str)) return null;

  try {
    if (format) {
      const normalizedFormat = normalizeDateFormat(format);
      // In UTC, like the rest of this file: without `in`, date-fns builds
      // the date in the server's local zone, and on a server ahead of UTC a
      // date-only value landed a day early (#1217 code review).
      const parsed = parse(str, normalizedFormat, new Date(0), {
        in: utcDateFactory.tzContext,
      });
      if (isValid(parsed)) return parsed;
      // A format describes how a text date is written. A typed spreadsheet
      // date reaches us as ISO 8601, which is unambiguous, so it still
      // parses when it doesn't match the binding's format (#968).
      if (!ISO_8601.test(str)) return null;
    }

    // No format: try native parsing via DateFactory
    const tzDate = utcDateFactory.toTZDate(str);
    return isValid(tzDate) ? tzDate : null;
  } catch {
    return null;
  }
}

export function coerceDate(
  value: unknown,
  format?: string | null
): CoercionResult {
  if (isNullish(value)) return { value: null };

  const parsed = parseDate(value, format);
  if (!parsed) {
    return { value: null, error: "Expected a valid date" };
  }
  return { value: utcDateFactory.format(parsed, "yyyy-MM-dd") };
}

export function coerceDatetime(
  value: unknown,
  format?: string | null
): CoercionResult {
  if (isNullish(value)) return { value: null };

  const parsed = parseDate(value, format);
  if (!parsed) {
    return { value: null, error: "Expected a valid datetime" };
  }
  return {
    value: utcDateFactory.format(parsed, "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"),
  };
}

export function coerceEnum(value: unknown): CoercionResult {
  if (isNullish(value)) return { value: null };
  return { value: String(value) };
}

export function coerceJson(value: unknown): CoercionResult {
  if (isNullish(value)) return { value: null };
  if (typeof value === "object") return { value };
  if (typeof value === "string") {
    try {
      return { value: JSON.parse(value) };
    } catch {
      return { value: null, error: "Invalid JSON" };
    }
  }
  return { value: null, error: "Invalid JSON" };
}

export function coerceArray(
  value: unknown,
  format?: string | null
): CoercionResult {
  if (isNullish(value)) return { value: null };
  if (Array.isArray(value)) return { value };
  if (typeof value === "string") {
    const delimiter = format || ",";
    return { value: value.split(delimiter).map((s) => s.trim()) };
  }
  return { value: [value] };
}

export function coerceReference(value: unknown): CoercionResult {
  if (isNullish(value)) return { value: null };
  return { value: String(value) };
}

export function coerceReferenceArray(
  value: unknown,
  format?: string | null
): CoercionResult {
  if (isNullish(value)) return { value: null };
  if (Array.isArray(value)) return { value };
  if (typeof value === "string") {
    const delimiter = format || ",";
    return { value: value.split(delimiter).map((s) => s.trim()) };
  }
  return { value: [value] };
}

export function coerce(
  type: ColumnDataType,
  value: unknown,
  format?: string | null,
  options: CoerceOptions = {}
): CoercionResult {
  switch (type) {
    case "string":
      return coerceString(value);
    case "number":
      return coerceNumber(value, format, options);
    case "boolean":
      return coerceBoolean(value, format);
    case "date":
      return coerceDate(value, format);
    case "datetime":
      return coerceDatetime(value, format);
    case "enum":
      return coerceEnum(value);
    case "json":
      return coerceJson(value);
    case "geometry":
      // #316: geometry values are JSON objects (GeoJSON or Esri JSON) — pass
      // the object through intact (or parse a JSON string). Without this arm
      // the `default` below would `String()` the object to "[object Object]",
      // which the downstream geometry audit then rejects as unparseable.
      return coerceJson(value);
    case "array":
      return coerceArray(value, format);
    case "reference":
      return coerceReference(value);
    case "reference-array":
      return coerceReferenceArray(value, format);
    default: {
      // Exhaustiveness guard (#316): every `ColumnDataType` must have an
      // explicit arm above, so `type` narrows to `never` here. Adding a new
      // column type without a coercion is then a compile error — this is what
      // would have caught the `geometry` gap that silently `String()`-ified
      // geometry objects. The `coerceString` fallback stays as a runtime
      // backstop for an out-of-contract value.
      const _exhaustive: never = type;
      void _exhaustive;
      return coerceString(value);
    }
  }
}
