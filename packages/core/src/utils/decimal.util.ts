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
/** How far past the point the first significant digit of a value written
 *  with an exponent ("1e-150") may sit. An unscaled column keeps values
 *  exactly, so this bounds how long an exponent can make one; smaller is a
 *  record error, like a value too large. */
export const MAX_FRACTION_DIGITS = 100;

/** A private constructor, so the rounding mode never leaks to other `big.js`
 *  users in the process. `2` is `Big.roundHalfEven`. */
const Decimal = Big();
Decimal.RM = 2;

/** A whole numeric literal: optional sign, digits with an optional point, an
 *  optional exponent. Nothing else, so "10 HP" or "1,000" is refused. */
const NUMERIC_LITERAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * The power of ten of a literal's first significant digit (0 for "5", 2 for
 * "500", -1 for "0.5"), read from its text before anything is expanded, so
 * "1e999999999" never becomes a billion-digit string. Null for zero.
 */
function leadingExponent(literal: string): number | null {
  const [mantissa, exponentText = "0"] = literal
    .replace(/^[+-]/, "")
    .toLowerCase()
    .split("e");
  const [integer = "", fraction = ""] = mantissa.split(".");
  const significantInteger = integer.replace(/^0+/, "");
  let lead: number;
  if (significantInteger.length > 0) {
    lead = significantInteger.length - 1;
  } else {
    const zeros = fraction.match(/^0*/)![0].length;
    if (zeros === fraction.length) return null;
    lead = -(zeros + 1);
  }
  // An exponent too long to read is out of range either way.
  const exponent =
    exponentText.replace(/^[+-]?0*/, "").length > 9
      ? exponentText.startsWith("-")
        ? -Infinity
        : Infinity
      : Number(exponentText);
  return lead + exponent;
}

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
  const lead = leadingExponent(text);
  if (lead !== null) {
    if (lead >= MAX_INTEGER_DIGITS) return null;
    // Only an exponent can make a literal longer than itself.
    if (lead < -MAX_FRACTION_DIGITS && /e/i.test(text)) return null;
  }
  // Every digit of the mantissa is written out too: a long fraction shifted
  // left is still bounded by the input's own length.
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

/** The exact sum of decimal strings. */
export function sumDecimals(values: readonly string[]): string {
  return plain(
    values.reduce<Big>((total, value) => total.plus(value), new Decimal(0))
  );
}
