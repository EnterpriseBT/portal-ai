import { parseDecimal } from "./decimal.util.js";
import type { ResolvedUnit } from "../models/unit.model.js";

/**
 * The app's one rule for showing a number (#1349), beside the date rule
 * (#1407). Every stored value shows through {@link formatNumber} or
 * `NumberText`: the viewer's locale separators, the column's scale, its unit,
 * and the exact digits (never a float). `number-format.guard.test.ts` holds
 * the rule in core and web.
 */

export interface NumberDisplay {
  /** Decimal places to show; null shows the places as stored. */
  scale: number | null;
  unit: ResolvedUnit | null;
}

/** `Intl.NumberFormat` v3 options the ES2020 lib doesn't type. */
type NumberFormatOptions = Intl.NumberFormatOptions & {
  roundingMode?: "halfEven";
};

/** `format` takes an exact decimal string in v3 (ES2023 types it). */
type ExactNumberFormat = { format(value: string): string };

const MAX_FRACTION_DIGITS = 100;

function fractionDigits(decimal: string): number {
  const point = decimal.indexOf(".");
  return point < 0 ? 0 : decimal.length - point - 1;
}

/** A suffix sits after a no-break space, so it never wraps away from its
 *  number, as Intl does for "1.234,50 €"; a "%" takes no space: "12.5%". */
const joinSuffix = (number: string, suffix: string) =>
  suffix === "%" ? `${number}%` : `${number}\u00a0${suffix}`;

/**
 * Shows a stored number by the display rule:
 * - a currency → "$1,234.50" (the locale places the symbol: "1.234,50 €");
 * - a named unit → "1,234 sq ft", "12.5%" (never multiplied);
 * - a rate → "$12.50 / sq ft";
 * - no unit → "1,234.5".
 *
 * Rounding to the scale is half-even, on the exact digits. A value that isn't
 * a number shows as it came.
 */
export function formatNumber(
  value: string | number,
  display: NumberDisplay,
  locale?: string
): string {
  const decimal = parseDecimal(value);
  if (decimal === null) return String(value);

  const digits =
    display.scale ?? Math.min(fractionDigits(decimal), MAX_FRACTION_DIGITS);
  const options: NumberFormatOptions = {
    minimumFractionDigits: display.scale ?? 0,
    maximumFractionDigits: digits,
    roundingMode: "halfEven",
  };
  const currency = display.unit?.currency;
  if (currency) {
    options.style = "currency";
    options.currency = currency;
  }
  const formatter = new Intl.NumberFormat(
    locale,
    options
  ) as unknown as ExactNumberFormat;
  const number = formatter.format(decimal);

  const named = display.unit?.named;
  if (!named) return number;
  return currency
    ? `${number} / ${named.suffix}`
    : joinSuffix(number, named.suffix);
}
