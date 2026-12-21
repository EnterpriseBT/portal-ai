import type { ColumnDataType } from "@portalai/core/models";
import {
  datetimeFieldInstant,
  formatCalendarDate,
  formatInstantWithZone,
  formatNumber,
  resolveDisplayZone,
  type DisplayZone,
  type NumberDisplay,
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
  /** A `number` column's decimal places and unit (#1349); without it the
   *  value shows as stored, with the viewer's separators. */
  display?: NumberDisplay;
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
   * A number shows by the app's one rule (#1349, `formatNumber`), with its
   * column's `display`. A `canonicalFormat` never changes how a value shows:
   * on a date or datetime it governs parsing (#1407).
   */
  static format(
    value: unknown,
    type: ColumnDataType,
    options?: FormatOptions & { canonicalFormat?: string | null }
  ): string {
    if (value == null) return "—";
    switch (type) {
      case "date":
        return Formatter.date(value);
      case "datetime":
        return Formatter.datetime(value, options?.zone ?? UTC_ZONE);
      case "boolean":
        return Formatter.boolean(value, options?.boolean);
      case "number":
        return Formatter.number(value, options?.display);
      default:
        return this.formatters[type](value);
    }
  }

  static string(value: unknown): string {
    return String(value);
  }

  /** A stored number by the display rule; anything else as it came. */
  static number(
    value: unknown,
    display: NumberDisplay = { scale: null, unit: null }
  ): string {
    return typeof value === "string" || typeof value === "number"
      ? formatNumber(value, display)
      : String(value);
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
    number: (value) => Formatter.number(value),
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
