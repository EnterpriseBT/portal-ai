import dayjs, { type Dayjs } from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat.js";
import timezone from "dayjs/plugin/timezone.js";
import utc from "dayjs/plugin/utc.js";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";

/**
 * Registers the Day.js plugins zoned dates need, on first use rather than
 * at load: core's modules run nothing at load (its `sideEffects`
 * declaration lets the web build drop such a call). Registering again is a
 * no-op.
 */
const withZonePlugins = (): typeof dayjs => {
  dayjs.extend(utc);
  dayjs.extend(timezone);
  dayjs.extend(customParseFormat);
  return dayjs;
};

const WALL = "YYYY-MM-DDTHH:mm:ss";

/**
 * The picker edits a zone's wall time held as a UTC Day.js date (#1398,
 * #1407): UTC setters never meet a daylight-saving gap, in the browser's
 * clock or the zone's, so each section edits as itself. The zone is
 * applied only at the edges, by `wallTimeIn` and `instantFromWallTime`.
 */

/** An instant's wall time in `timeZone`, as a UTC date; invalid for NaN. */
export const wallTimeIn = (ms: number, timeZone: string): Dayjs => {
  const d = withZonePlugins();
  if (timeZone === "UTC" || Number.isNaN(ms)) return d.utc(ms);
  return d.utc(d(ms).tz(timeZone).format(WALL));
};

const ISO_OFFSET = "YYYY-MM-DDTHH:mm:ssZ";
const HOUR_MS = 3_600_000;

/** `timeZone`'s offset from UTC at `ms`, in minutes. */
export const zoneOffsetMinutes = (ms: number, timeZone: string): number =>
  Math.round((wallTimeIn(ms, timeZone).valueOf() - ms) / 60_000);

/**
 * A wall time in `timeZone` as ISO 8601 with that zone's offset
 * ("2026-12-21T14:30:00-05:00"). A time the zone skips moves forward, as
 * its clocks do. A time it repeats (01:30 when clocks go back) is in the
 * occurrence whose offset is `preferOffsetMinutes`, when that's one of them:
 * the field passes the offset of the value it's editing, so a change to
 * another part doesn't move it an hour.
 */
export const instantFromWallTime = (
  wall: Dayjs,
  timeZone: string,
  preferOffsetMinutes?: number
): string => {
  const d = withZonePlugins();
  const text = wall.utc().format(WALL);
  if (timeZone === "UTC") return d.utc(text).format(ISO_OFFSET);
  const chosen = d.tz(text, timeZone);
  if (preferOffsetMinutes === undefined) return chosen.format(ISO_OFFSET);
  // The other occurrence, if any, lies within a few hours either side.
  const wallMs = d.utc(text).valueOf();
  const at = chosen.valueOf();
  const preferred = wallMs - preferOffsetMinutes * 60_000;
  const isOccurrence =
    preferred !== at &&
    Math.abs(preferred - at) <= 3 * HOUR_MS &&
    zoneOffsetMinutes(preferred, timeZone) === preferOffsetMinutes;
  return (isOccurrence ? d(preferred).tz(timeZone) : chosen).format(ISO_OFFSET);
};

/**
 * MUI's Day.js adapter for a picker run with `timezone="UTC"` over wall
 * times (#1398). The stock `parse` reads typed text on the browser's
 * clock, which moves a time that clock skips; this one reads it in UTC.
 */
export class AdapterDayjsWallTime extends AdapterDayjs {
  constructor(...args: ConstructorParameters<typeof AdapterDayjs>) {
    withZonePlugins();
    super(...args);
  }

  override parse = (value: string, format: string): Dayjs | null =>
    value === "" ? null : dayjs.utc(value, format, true);
}
