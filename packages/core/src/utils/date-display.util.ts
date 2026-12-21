/**
 * The one way the app shows a date or a time (#1407). Every display goes
 * through here, and a guard test fails CI on date formatting anywhere else.
 *
 * There are three kinds of value:
 * - an **instant**, shown in a zone the surface picks (the viewer's own by
 *   default, the organization's where business periods matter) and labelled
 *   with it;
 * - a **calendar date** (`YYYY-MM-DD`), shown as written: it names a day,
 *   not a moment, so converting it through a zone would move it;
 * - **elapsed time** ("5m ago"), which has no zone.
 *
 * The format is fixed, not the viewer's locale: "21 Dec 2026, 14:30".
 */
import { isValidIanaTimeZone } from "./time-zone.util.js";

/** The zone a surface shows instants in. `fallback`: the org zone was unset or unrecognised, so this is UTC. */
export interface DisplayZone {
  timeZone: string;
  fallback: boolean;
}

export type InstantPrecision = "date" | "minute" | "second";

/** A `Date`, epoch milliseconds, or an ISO 8601 string carrying `Z` or an offset. */
export type InstantInput = Date | number | string;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const OFFSET_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T| )/;

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** True when the date part names a real day (no 30 Feb, no month 13). */
const isRealDay = (year: number, month: number, day: number): boolean => {
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
};

/** `+0530` isn't an offset every engine parses, nor a space for `T`: write them out. */
const normaliseInstant = (value: string): string =>
  value.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");

/** True when `value` is an ISO 8601 date-time string carrying `Z` or `±hh:mm`. */
export function isOffsetInstantString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = OFFSET_INSTANT.exec(value);
  if (!m) return false;
  const [year, month, day, hours, minutes] = m.slice(1, 6).map(Number);
  return (
    isRealDay(year, month, day) &&
    hours < 24 &&
    minutes < 60 &&
    !Number.isNaN(Date.parse(normaliseInstant(value)))
  );
}

/** The epoch ms an instant names, or `null`. A string without a zone is refused, never guessed. */
export function instantEpoch(value: InstantInput): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return isOffsetInstantString(value)
    ? Date.parse(normaliseInstant(value))
    : null;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();
const nameFormatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone: a table of a thousand rows builds it once. */
const partsFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
};

const nameFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = nameFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    });
    nameFormatters.set(timeZone, formatter);
  }
  return formatter;
};

/**
 * "21 Dec 2026" / "21 Dec 2026, 14:30" / "21 Dec 2026, 14:30:05": the
 * instant in `zone`, with no zone label (see `formatInstantWithZone`).
 * An unparseable value, or a string without a zone, is `""`.
 */
export function formatInstant(
  value: InstantInput,
  zone: DisplayZone,
  precision: InstantPrecision = "minute"
): string {
  const ms = instantEpoch(value);
  if (ms === null) return "";
  const parts: Record<string, number> = {};
  for (const part of partsFormatter(zone.timeZone).formatToParts(ms)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  const date = `${pad2(parts.day)} ${MONTHS[parts.month - 1]} ${parts.year}`;
  if (precision === "date") return date;
  const time = `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  return precision === "second"
    ? `${date}, ${time}:${pad2(parts.second)}`
    : `${date}, ${time}`;
}

/**
 * The zone's short name at `at` (now by default): "EST", "EDT",
 * "GMT+5:30". UTC, and a fallback zone, read "UTC".
 */
export function zoneLabel(zone: DisplayZone, at?: InstantInput): string {
  if (zone.fallback || zone.timeZone === "UTC" || zone.timeZone === "Etc/UTC")
    return "UTC";
  const ms = at === undefined ? Date.now() : (instantEpoch(at) ?? Date.now());
  return (
    nameFormatter(zone.timeZone)
      .formatToParts(ms)
      .find((p) => p.type === "timeZoneName")?.value ?? "UTC"
  );
}

/** `formatInstant` plus the zone label: "21 Dec 2026, 14:30 EST". */
export function formatInstantWithZone(
  value: InstantInput,
  zone: DisplayZone,
  precision: InstantPrecision = "minute"
): string {
  const text = formatInstant(value, zone, precision);
  return text ? `${text} ${zoneLabel(zone, value)}` : "";
}

/**
 * A calendar date, `YYYY-MM-DD` or the date part of a longer ISO string,
 * as "21 Dec 2026". Never converted: the day written is the day shown.
 */
export function formatCalendarDate(value: string): string {
  const m = CALENDAR_DATE.exec(value);
  if (!m) return "";
  const [year, month, day] = m.slice(1, 4).map(Number);
  if (!isRealDay(year, month, day)) return "";
  return `${pad2(day)} ${MONTHS[month - 1]} ${year}`;
}

/**
 * Elapsed time: "just now", "5m ago", "3h ago", "2d ago". A future
 * instant (clock skew between the API and the browser) is "just now".
 */
export function formatRelative(
  value: InstantInput,
  nowMs: number = Date.now()
): string {
  const ms = instantEpoch(value);
  if (ms === null) return "";
  const seconds = Math.floor(Math.max(0, nowMs - ms) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * A stored zone as a display zone: a recognised zone as itself, anything
 * else (unset, misspelt, unknown to this browser) as a UTC that says so.
 */
export function resolveDisplayZone(
  timeZone: string | null | undefined
): DisplayZone {
  return timeZone && isValidIanaTimeZone(timeZone)
    ? { timeZone, fallback: false }
    : { timeZone: "UTC", fallback: true };
}
