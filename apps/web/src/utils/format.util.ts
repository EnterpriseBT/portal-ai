import type { ColumnDataType } from "@portalai/core/models";
import {
  datetimeFieldInstant,
  formatCalendarDate,
  formatInstantWithZone,
  resolveDisplayZone,
  type DisplayZone,
} from "@portalai/core/utils";

/** A datetime formatted with no zone given is labelled UTC, never local. */
const UTC_ZONE: DisplayZone = resolveDisplayZone("UTC");

// ── Options ─────────────────────────────────────────────────────────

export interface BooleanFormatOptions {
  /** Label for truthy values (default: `"Yes"`). */
  trueLabel?: string;
  /** Label for falsy values (default: `"No"`). */
  falseLabel?: string;
}

export interface FormatOptions {
  /** The zone a `datetime` shows in (#1407); labelled UTC when omitted. */
  zone?: DisplayZone;
  boolean?: BooleanFormatOptions;
}

// ── Formatter ───────────────────────────────────────────────────────

/**
 * Provides static formatting methods for each column data type.
 *
 * Dates and times follow the app's one rule (#1407, `date-display.util`
 * in core): a `date` is a calendar day shown as written, a `datetime` an
 * instant shown in the caller's zone, with the zone.
 *
 * Use {@link Formatter.format} for type-dispatched formatting,
 * or call individual methods directly (e.g. {@link Formatter.number}).
 */
export class Formatter {
  /**
   * Null-safe entry point — returns a dash for null/undefined values,
   * otherwise delegates to the type-specific static method.
   *
   * A `canonicalFormat` applies display formatting to numbers. It doesn't
   * change how a date or datetime shows: there it governs parsing (#1407).
   */
  static format(
    value: unknown,
    type: ColumnDataType,
    options?: FormatOptions & { canonicalFormat?: string | null }
  ): string {
    if (value == null) return "—";
    const cf = options?.canonicalFormat;
    switch (type) {
      case "date":
        return Formatter.date(value);
      case "datetime":
        return Formatter.datetime(value, options?.zone ?? UTC_ZONE);
      case "boolean":
        return Formatter.boolean(value, options?.boolean);
      case "number":
        if (cf) return Formatter.numberWithFormat(value, cf);
        return Formatter.number(value);
      default:
        return this.formatters[type](value);
    }
  }

  static string(value: unknown): string {
    return String(value);
  }

  static number(value: unknown): string {
    if (typeof value === "number") return value.toLocaleString();
    const n = Number(value);
    return isNaN(n) ? String(value) : n.toLocaleString();
  }

  /**
   * Format a number using a canonical format pattern.
   * Supports currency-style prefixes (e.g., `"$#,##0.00"`) and
   * fixed-decimal patterns (e.g., `"#,##0.00"`).
   */
  static numberWithFormat(value: unknown, canonicalFormat: string): string {
    const n = typeof value === "number" ? value : Number(value);
    if (isNaN(n)) return String(value);

    // Extract prefix (e.g., "$", "€") and decimal places from pattern
    const prefixMatch = canonicalFormat.match(/^([^#0]*)/);
    const prefix = prefixMatch?.[1] ?? "";
    const decimalMatch = canonicalFormat.match(/\.([0#]+)$/);
    const decimals = decimalMatch ? decimalMatch[1].length : undefined;

    const formatted =
      decimals !== undefined
        ? n.toLocaleString(undefined, {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
          })
        : n.toLocaleString();

    return `${prefix}${formatted}`;
  }

  static boolean(value: unknown, options?: BooleanFormatOptions): string {
    const trueLabel = options?.trueLabel ?? "Yes";
    const falseLabel = options?.falseLabel ?? "No";
    return value ? trueLabel : falseLabel;
  }

  /** A calendar date, "15 Jun 2025", never moved through a zone. */
  static date(value: unknown): string {
    return (
      (typeof value === "string" && formatCalendarDate(value)) || String(value)
    );
  }

  /**
   * A `datetime` field's value in `zone`, with the zone: "15 Jun 2025, 14:30
   * EDT". A zoneless value is read as UTC (`datetimeFieldInstant`).
   */
  static datetime(value: unknown, zone: DisplayZone = UTC_ZONE): string {
    return (
      ((typeof value === "string" || typeof value === "number") &&
        formatInstantWithZone(datetimeFieldInstant(value), zone)) ||
      String(value)
    );
  }

  static enum(value: unknown): string {
    return String(value);
  }

  static json(value: unknown): string {
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  static array(value: unknown): string {
    if (Array.isArray(value)) return value.join(", ");
    return String(value);
  }

  static reference(value: unknown): string {
    return String(value);
  }

  /**
   * #316: geometry reads back as GeoJSON. A data-table cell shows the GeoJSON
   * geometry type ("Polygon", "Point", …) rather than dumping thousands of
   * coordinates — the full shape is for the map (#314), not a text cell.
   */
  static geometry(value: unknown): string {
    if (value && typeof value === "object" && "type" in value) {
      const t = (value as { type?: unknown }).type;
      if (typeof t === "string") return t;
    }
    return Formatter.json(value);
  }

  private static readonly formatters: Record<
    ColumnDataType,
    (value: unknown) => string
  > = {
    string: Formatter.string,
    number: Formatter.number,
    boolean: Formatter.boolean,
    date: Formatter.date,
    datetime: Formatter.datetime,
    enum: Formatter.enum,
    json: Formatter.json,
    array: Formatter.array,
    reference: Formatter.reference,
    "reference-array": Formatter.array,
    geometry: Formatter.geometry,
  };
}
