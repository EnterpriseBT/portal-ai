import React from "react";

import { VisuallyHidden } from "./VisuallyHidden.js";
import { findCurrency } from "../registries/units.js";
import {
  formatNumber,
  type NumberDisplay,
} from "../utils/number-display.util.js";

export interface NumberTextProps {
  /** The stored value: a decimal string (or a JS number). */
  value: string | number;
  /** The column's scale and unit. */
  display: NumberDisplay;
  /** For tests and stories; defaults to the viewer's locale. */
  locale?: string;
}

/**
 * One stored number, shown by the app's one rule (#1349): locale separators,
 * the column's scale, its unit, and the exact digits. A currency also names
 * itself to screen readers, since "$" alone is shared by many dollars.
 */
export const NumberText: React.FC<NumberTextProps> = ({
  value,
  display,
  locale,
}) => {
  const text = formatNumber(value, display, locale);
  const code = display.unit?.currency;
  const currencyName = code ? (findCurrency(code)?.name ?? code) : null;
  return (
    <span>
      {text}
      {currencyName && <VisuallyHidden> ({currencyName})</VisuallyHidden>}
    </span>
  );
};

export default NumberText;
