/**
 * A legal page's "Last updated" date (#1407), in the app's one date format
 * ("12 Dec 2026"). A calendar date, so it's never converted or zone-labelled.
 */
import { formatCalendarDate } from "@portalai/core/utils";

export interface LegalDate {
  /** `YYYY-MM-DD`, for `<time datetime>`. */
  iso: string;
  /** What the page shows. */
  label: string;
}

/** Throws on a date that isn't one, so a typo fails the build. */
export function legalDate(iso: string): LegalDate {
  const label = formatCalendarDate(iso);
  if (!label) throw new Error(`Not a calendar date: ${iso}`);
  return { iso, label };
}
