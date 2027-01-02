/**
 * #719: the text a failed job records in `jobs.error` (and a connector
 * instance in `last_error_message`).
 *
 * Every org member may read every job (#692), and that string is copied on:
 * SSE events, `JobDetail`, the portal message a failed bulk transform posts,
 * the `sql_query` tool's error. So a database failure never records the
 * database's own text: Drizzle's wrapper message is the SQL statement and its
 * bound params, and the Postgres error's message and `detail` can quote row
 * values ("Key (source_id)=(…) already exists."). It records a fixed sentence
 * naming the SQLSTATE instead; the caller logs the full error.
 *
 * Every other failure keeps the root-cause text it always had: an upstream's
 * refusal ("other side closed | code: UND_ERR_SOCKET"), an auth or parse
 * error, the stall reason (#468).
 */

import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "../services/http.service.js";

/** SQLSTATE → a category a reader can act on. Anything else is generic. */
const SQLSTATE_CATEGORIES: Record<string, string> = {
  "23505": "unique violation",
  "23503": "foreign key violation",
  "23502": "not-null violation",
  "23514": "check violation",
  "22P02": "invalid input",
  "22001": "value too long",
  "22021": "invalid input",
  "42P01": "missing table",
  "42703": "missing column",
  "57014": "query cancelled",
  "40001": "serialization failure",
  "40P01": "deadlock",
  "53300": "too many connections",
};

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** #1489: a SQLSTATE in words, with none of the database's own text. */
export function sqlStateText(code: string): string {
  const category = SQLSTATE_CATEGORIES[code];
  return category
    ? `Database error (${category}, SQLSTATE ${code})`
    : `Database error (SQLSTATE ${code})`;
}

/** A postgres.js error: wire fields (`severity`, `code`) on the instance. */
function pgErrorCode(err: Error): string | null {
  const e = err as Error & { severity?: unknown; code?: unknown };
  const isPg = err.name === "PostgresError" || e.severity != null;
  return isPg && typeof e.code === "string" && SQLSTATE.test(e.code)
    ? e.code
    : null;
}

/** The cause chain, outermost first (bounded, as the old formatter was). */
function causeChain(err: Error): Error[] {
  const chain: Error[] = [err];
  let cursor: Error = err;
  while (chain.length < 6) {
    const next = (cursor as { cause?: unknown }).cause;
    if (!(next instanceof Error)) break;
    chain.push(next);
    cursor = next;
  }
  return chain;
}

/**
 * postgres.js connection failures: not a SQLSTATE, and the message names the
 * database host and port ("write CONNECT_TIMEOUT db.internal:5432").
 */
const PG_CONNECTION_CODES = new Set([
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
]);

/**
 * The fixed sentence for a database failure anywhere in `err`'s cause chain,
 * or null when it isn't one. Exported for writers that keep their own text
 * for every other failure (bulk_geocode's per-record reason).
 */
export function databaseErrorText(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const chain = causeChain(err);
  for (const e of chain) {
    const code = pgErrorCode(e);
    if (code) {
      return `${sqlStateText(code)}. See the server log.`;
    }
  }
  if (
    chain.some((e) =>
      PG_CONNECTION_CODES.has(String((e as { code?: unknown }).code))
    )
  ) {
    return "Database connection error. See the server log.";
  }
  // Drizzle's wrapper ("Failed query: <sql>\nparams: …"), wherever a re-wrap
  // put it in a message; the 0119 migration matches it the same way.
  if (chain.some((e) => e.message.includes("Failed query:"))) {
    return "Database error. See the server log.";
  }
  return null;
}

export function jobErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const dbText = databaseErrorText(err);
  if (dbText) return dbText;

  // Anything else: the root cause's own text, exactly as before #719.
  const chain = causeChain(err);
  const root = chain[chain.length - 1] as Error & {
    code?: unknown;
    detail?: unknown;
  };
  const parts: string[] = [];
  if (root.message) parts.push(root.message);
  if (typeof root.detail === "string" && root.detail)
    parts.push(`detail: ${root.detail}`);
  if (
    (typeof root.code === "string" && root.code) ||
    typeof root.code === "number"
  )
    parts.push(`code: ${root.code}`);
  return parts.join(" | ");
}

/**
 * #1458: the structured details of the error that failed a job, served to
 * every job viewer as `jobs.error_details`. Only an allowlisted refusal's
 * known fields pass: an empty-file refusal's `fileNames` (an array of
 * strings). Any other error, a 500 included, stores none, since an error's
 * details can hold a request's URL, headers or credentials.
 */
export function jobErrorDetails(err: unknown): Record<string, unknown> | null {
  if (!(err instanceof Error)) return null;
  for (const e of causeChain(err)) {
    if (!(e instanceof ApiError)) continue;
    if (
      e.code !== ApiCode.FILE_UPLOAD_PARSE_EMPTY ||
      (e.status ?? 500) >= 500
    ) {
      return null;
    }
    const fileNames = e.details?.fileNames;
    return Array.isArray(fileNames) &&
      fileNames.every((name) => typeof name === "string")
      ? { fileNames }
      : null;
  }
  return null;
}
