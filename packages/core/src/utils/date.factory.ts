import {
  add,
  differenceInCalendarDays,
  endOfDay,
  format,
  isSameDay,
  startOfDay,
  sub,
} from "date-fns";
import type { Duration } from "date-fns";
import { TZDate, tz } from "@date-fns/tz";

/**
 * Factory that wraps date-fns with a fixed IANA time zone.
 *
 * Its helper methods always return `TZDate` instances bound to the zone.
 * For any other date-fns function, import it from `date-fns` and pass the
 * factory's `tzContext` as its `in` option. The factory deliberately doesn't
 * re-export the date-fns namespace (#1217): a namespace held in a property
 * can't be tree-shaken, so it kept all of date-fns in the web app's bundle.
 *
 * @example
 * ```ts
 * const dates = new DateFactory("America/New_York");
 *
 * // current moment in New York
 * const now = dates.now();
 *
 * // the factory's wrappers apply the zone
 * const formatted = dates.format(now, "yyyy-MM-dd HH:mm:ssXXX");
 *
 * // any other date-fns function: import it and pass the zone
 * import { addDays } from "date-fns";
 * const tomorrow = addDays(now, 1, { in: dates.tzContext });
 * ```
 */
export class DateFactory {
  /** IANA time zone identifier (e.g. `"America/New_York"`). */
  readonly timeZone: string;

  /**
   * A context function (`in`) that date-fns uses to construct dates
   * in the configured time zone.
   *
   * Pass it directly to any date-fns option bag:
   * ```ts
   * startOfDay(date, { in: factory.tzContext }); // from "date-fns"
   * ```
   */
  readonly tzContext: ReturnType<typeof tz>;

  /**
   * Creates a new `DateFactory` bound to the given IANA time zone.
   *
   * @param timeZone - IANA time zone name (e.g. `"Europe/London"`)
   *                   or UTC offset (e.g. `"+05:30"`).
   * @throws {Error} If `timeZone` is empty.
   */
  constructor(timeZone: string) {
    if (!timeZone) {
      throw new Error("A valid IANA time zone identifier is required.");
    }
    this.timeZone = timeZone;
    this.tzContext = tz(timeZone);
  }

  // ---------------------------------------------------------------------------
  // Convenience helpers
  // ---------------------------------------------------------------------------

  /**
   * Returns the current instant as a `TZDate` in the configured time zone.
   */
  now(): TZDate {
    return TZDate.tz(this.timeZone);
  }

  /**
   * Converts an arbitrary `Date`, timestamp, or ISO string into a
   * `TZDate` in the configured time zone.
   *
   * @param value - A `Date` object, Unix-ms timestamp, or date-time string.
   */
  toTZDate(value: Date | number | string): TZDate {
    return new TZDate(value as Date, this.timeZone);
  }

  // ---------------------------------------------------------------------------
  // Commonly used date-fns wrappers (timezone pre-applied)
  // ---------------------------------------------------------------------------

  /**
   * Formats a date in the configured time zone.
   *
   * @see {@link dateFns.format}
   */
  format(date: Date | number | string, formatStr: string): string {
    return format(this.toTZDate(date), formatStr);
  }

  /**
   * Adds a Duration to a date, returning a `TZDate` in the configured
   * time zone.
   *
   * @see {@link dateFns.add}
   */
  add(date: Date | number | string, duration: Duration): TZDate {
    return add(this.toTZDate(date), duration, {
      in: this.tzContext,
    }) as TZDate;
  }

  /**
   * Subtracts a Duration from a date, returning a `TZDate` in the configured
   * time zone.
   *
   * @see {@link dateFns.sub}
   */
  sub(date: Date | number | string, duration: Duration): TZDate {
    return sub(this.toTZDate(date), duration, {
      in: this.tzContext,
    }) as TZDate;
  }

  /**
   * Returns the start of day in the configured time zone.
   *
   * @see {@link dateFns.startOfDay}
   */
  startOfDay(date: Date | number | string): TZDate {
    return startOfDay(this.toTZDate(date), {
      in: this.tzContext,
    }) as TZDate;
  }

  /**
   * Returns the end of day in the configured time zone.
   *
   * @see {@link dateFns.endOfDay}
   */
  endOfDay(date: Date | number | string): TZDate {
    return endOfDay(this.toTZDate(date), {
      in: this.tzContext,
    }) as TZDate;
  }

  /** Returns the current Unix-ms timestamp. */
  static now(): number {
    return Date.now();
  }

  /**
   * Returns a human-readable relative time string for a Unix-ms timestamp
   * compared to now (e.g. "just now", "5m ago", "3h ago", "2d ago").
   *
   * This is a timezone-independent convenience — it only compares elapsed
   * milliseconds, so it lives on the factory for colocation with other
   * date helpers.
   */
  static relativeTime(timestamp: number): string {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  /**
   * Checks whether two dates fall on the same day in the configured time zone.
   *
   * @see {@link dateFns.isSameDay}
   */
  isSameDay(
    dateLeft: Date | number | string,
    dateRight: Date | number | string
  ): boolean {
    return isSameDay(this.toTZDate(dateLeft), this.toTZDate(dateRight));
  }

  /**
   * Returns the signed difference in calendar days between two dates
   * in the configured time zone.
   *
   * @see {@link dateFns.differenceInCalendarDays}
   */
  differenceInCalendarDays(
    dateLeft: Date | number | string,
    dateRight: Date | number | string
  ): number {
    return differenceInCalendarDays(
      this.toTZDate(dateLeft),
      this.toTZDate(dateRight)
    );
  }
}
