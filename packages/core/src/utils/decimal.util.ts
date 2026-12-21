import Big from "big.js";

/**
 * Exact decimals (#1349). A number column's value is a decimal string from
 * coercion to storage, read, sum and display, so it never passes through a
 * binary float on its way. `big.js` does the arithmetic; this module is the
 * only place that knows it.
 */

/** Digits allowed before the decimal point; more is a record error. */
export const MAX_INTEGER_DIGITS = 28;
/** The largest scale (decimal places) a number column may declare. */
export const MAX_SCALE = 12;

/** A private constructor, so the rounding mode never leaks to other `big.js`
 *  users in the process. `2` is `Big.roundHalfEven`. */
const Decimal = Big();
Decimal.RM = 2;

/** A whole numeric literal: optional sign, digits with an optional point, an
 *  optional exponent. Nothing else, so "10 HP" or "1,000" is refused. */
const NUMERIC_LITERAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

function integerDigits(plain: string): number {
  const unsigned = plain.startsWith("-") ? plain.slice(1) : plain;
  const integer = unsigned.split(".")[0].replace(/^0+/, "");
  return integer.length;
}

/** Plain notation (never an exponent), and never "-0". */
function plain(value: Big, scale?: number): string {
  const text = scale === undefined ? value.toFixed() : value.toFixed(scale);
  return /^-0(\.0*)?$/.test(text) ? text.slice(1) : text;
}

/**
 * An exact decimal from a JS number (by its shortest round-trip decimal, as
 * `String(n)` writes it, so `0.1` is `"0.1"`) or from a numeric literal.
 * Null for anything else, a non-finite number, or more than
 * {@link MAX_INTEGER_DIGITS} digits before the point.
 */
export function parseDecimal(input: string | number): string | null {
  if (typeof input === "number" && !Number.isFinite(input)) return null;
  const text = String(input).trim();
  if (!NUMERIC_LITERAL.test(text)) return null;
  const result = plain(new Decimal(text.replace(/^\+/, "")));
  return integerDigits(result) > MAX_INTEGER_DIGITS ? null : result;
}

/** Rounds a decimal string to `scale` places, ties to the even neighbour, and
 *  pads to the scale: `("2.345", 2)` → `"2.34"`, `("1", 2)` → `"1.00"`. */
export function roundHalfEven(decimal: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE) {
    throw new RangeError(`Scale must be a whole number from 0 to ${MAX_SCALE}`);
  }
  return plain(new Decimal(decimal), scale);
}

/** Orders two decimal strings exactly: -1, 0 or 1. */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 {
  return new Decimal(a).cmp(new Decimal(b)) as -1 | 0 | 1;
}

/**
 * Orders two record values where either may be a number column's decimal
 * string (#1349): two numeric values (numbers or decimal strings) by value,
 * anything else as text. Nulls and undefined sort last.
 */
export function compareRecordValues(a: unknown, b: unknown): number {
  const aNil = a === null || a === undefined;
  const bNil = b === null || b === undefined;
  if (aNil || bNil) return aNil === bNil ? 0 : aNil ? 1 : -1;
  const x =
    typeof a === "number" || typeof a === "string" ? parseDecimal(a) : null;
  const y =
    typeof b === "number" || typeof b === "string" ? parseDecimal(b) : null;
  if (x !== null && y !== null) return compareDecimals(x, y);
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** The exact sum of decimal strings. */
export function sumDecimals(values: readonly string[]): string {
  return plain(
    values.reduce<Big>((total, value) => total.plus(value), new Decimal(0))
  );
}
