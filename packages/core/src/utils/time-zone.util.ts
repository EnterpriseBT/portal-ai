/**
 * IANA time zone helpers shared by the web, the API and the operator CLI
 * (#1407): one validator, so the org timezone a request, a CLI flag and a
 * display accept are the same set.
 */

/** True when the runtime's `Intl` recognises `tz` as a time zone. */
export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone's canonical name, or null when `tz` isn't one. Intl accepts any
 * case and legacy aliases ("america/new_york", "US/Pacific-New"); Postgres
 * doesn't know every alias, and a stored one would fail `SET LOCAL TIME
 * ZONE` for the org's every SQL session. So a zone is stored, and read, by
 * the name Intl resolves it to, one of the zones it lists.
 */
export function canonicalTimeZone(tz: string): string | null {
  if (!isValidIanaTimeZone(tz)) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions()
    .timeZone;
}

/**
 * The zones a picker offers: `UTC` first (`Intl.supportedValuesOf` leaves
 * it out), then every canonical IANA zone. A runtime that can't list zones
 * offers `UTC` alone; the picker adds the current value itself.
 */
export function timeZoneOptions(): readonly string[] {
  // ES2022 Intl, which core's TypeScript lib predates.
  const { supportedValuesOf } = Intl as {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  const list =
    typeof supportedValuesOf === "function"
      ? supportedValuesOf("timeZone")
      : [];
  return ["UTC", ...list.filter((tz) => tz !== "UTC")];
}

/**
 * The zone's offset at `at` (now by default): "GMT-05:00", "GMT+00:00".
 * Null for a zone the runtime doesn't recognise, such as an org zone saved
 * before validation existed.
 */
export function timeZoneOffsetLabel(
  tz: string,
  at: Date = new Date()
): string | null {
  if (!isValidIanaTimeZone(tz)) return null;
  const part = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    timeZoneName: "longOffset",
  })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  return !part || part === "GMT" ? "GMT+00:00" : part;
}
