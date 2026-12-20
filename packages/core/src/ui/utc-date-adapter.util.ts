import dayjs, { type Dayjs } from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat.js";
import utc from "dayjs/plugin/utc.js";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";

/**
 * Registers the Day.js plugins UTC dates need, on first use rather than at
 * load: core's modules run nothing at load (its `sideEffects` declaration
 * lets the web build drop such a call). Registering again is a no-op.
 */
const withUtcPlugins = (): typeof dayjs => {
  dayjs.extend(utc);
  dayjs.extend(customParseFormat);
  return dayjs;
};

/** A UTC Day.js date (#1398): now, an instant, or an invalid date for NaN. */
export const utcDayjs = (value?: number): Dayjs => withUtcPlugins().utc(value);

/**
 * MUI's Day.js adapter, for a picker run with `timezone="UTC"` (#1398).
 * In UTC mode every date the picker builds or changes is a UTC Day.js
 * date, changed through UTC setters, so a time the browser's own clock
 * skips (02:30 on a spring-forward day) is still itself. The one exception
 * is the stock `parse`, which reads a typed date on the local clock and so
 * moves such a time on an hour: this one reads it in UTC.
 */
export class AdapterDayjsUtc extends AdapterDayjs {
  constructor(...args: ConstructorParameters<typeof AdapterDayjs>) {
    withUtcPlugins();
    super(...args);
  }

  override parse = (value: string, format: string): Dayjs | null =>
    value === "" ? null : dayjs.utc(value, format, true);
}
