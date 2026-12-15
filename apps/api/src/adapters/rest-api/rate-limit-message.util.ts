/**
 * #1310: what a user reads when an upstream API rate-limits a sync or an
 * endpoint test. One place, so the toast, the job detail and the endpoint
 * dialog say the same thing. Times are relative: the worker doesn't know the
 * reader's timezone, and "about 20 minutes" survives being read later better
 * than a clock time in the wrong zone.
 */

/** "about a minute" · "about 20 minutes" · "about 3 hours". */
export function formatWait(ms: number): string {
  if (ms < 90_000) return "about a minute";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 120) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  // The upstream's header can be any digits; a 400-digit one is Infinity.
  if (!Number.isFinite(hours) || hours > 48) return "more than a day";
  return `about ${hours} hours`;
}

const LOWER_MAX_PAGES = "set a lower Max pages on the endpoint";

export function rateLimitMessage(o: {
  retryAfterMs?: number;
  retrying?: boolean;
}): string {
  if (o.retryAfterMs !== undefined && o.retrying) {
    return `The API's request limit was reached. It asked to wait ${formatWait(o.retryAfterMs)}, so the sync will retry automatically then.`;
  }
  if (o.retryAfterMs !== undefined) {
    return `The API's request limit was reached. It asked to wait ${formatWait(o.retryAfterMs)} before trying again. If a full sync needs more requests than the API allows in that time, ${LOWER_MAX_PAGES}.`;
  }
  return `The API's request limit was reached, and it didn't say how long to wait. Wait before trying again. If a full sync needs more requests than the API allows, ${LOWER_MAX_PAGES}.`;
}
