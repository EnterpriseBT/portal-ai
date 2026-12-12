/**
 * Output + exit-code contract (#192) — the agent-facing invariants:
 * the active-env banner goes to STDERR (stdout stays clean for --json /
 * piping), and every CliEnvError code maps to a stable exit code.
 */

import { DrizzleQueryError } from "drizzle-orm";

import { envBanner, type EnvironmentDefinition } from "@portalai/cli-env";

/** The published exit-code contract (see COMMANDS.md). */

export const EXIT_CODES: Record<string, number> = {
  // Usage family (commander's own parse errors exit 2 too): a tier write
  // that would leave a subscribe card with no price (#1251).
  TIER_SUBSCRIBE_NEEDS_PRICE: 2,
  // #1255: --visible-to-org on a public (marketing-site) tier.
  TIER_PUBLIC_NOT_SCOPABLE: 2,
  // #1279: tier update setting a field tier apply converges, on a catalog tier.
  TIER_CATALOG_MANAGED: 2,
  // #1255: a database rule the CLI didn't check first (fromDbError).
  DB_CHECK_VIOLATION: 2,
  DB_FOREIGN_KEY_VIOLATION: 8,
  DB_REFERENCED_ROW: 9,
  DB_UNIQUE_VIOLATION: 9,
  ENV_NOT_CONFIGURED: 3,
  ENV_NOT_AUTHORIZED: 4,
  ENV_CONFIRMATION_REQUIRED: 5,
  ENV_DESTRUCTIVE_BLOCKED: 6,
  ENV_INFRA_ERROR: 7,
  // Not-found family (mirrors admin-cli's 8): a declared tier's Stripe
  // lookup key resolves to no price in the env's account (#254); or a
  // `tier update`/`tier description` targets a slug that doesn't exist (#241).
  TIER_APPLY_MISSING_PRICES: 8,
  TIER_NOT_FOUND: 8,
  // Conflict family (mirrors admin-cli's 9): `tier create` targets a slug
  // that already exists (#241).
  TIER_ALREADY_EXISTS: 9,
  // #1255: a Stripe price another tier already holds.
  TIER_PRICE_IN_USE: 9,
};

export function exitCodeFor(err: unknown): number {
  const code = (err as { code?: string })?.code;
  return (code && EXIT_CODES[code]) || 1;
}

const SQLSTATE_CODES: Record<string, string> = {
  "23505": "DB_UNIQUE_VIOLATION",
  "23503": "DB_FOREIGN_KEY_VIOLATION",
  "23514": "DB_CHECK_VIOLATION",
  "23502": "DB_CHECK_VIOLATION",
};

/** A database error with a typed code and no SQL or parameters (#1255). */
export class DbError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "DbError";
  }
}

/**
 * Turn a drizzle query failure into a {@link DbError} (#1255): drizzle's own
 * message is `Failed query: <sql>\nparams: <values>`, which leaked into the
 * `--json` envelope with an UNKNOWN code and exit 1. The SQLSTATE picks the
 * code (and so the exit); the message keeps the rule's name and Postgres's
 * own text and detail, which describe the operator's input. Anything else
 * passes through unchanged.
 */
export function fromDbError(err: unknown): unknown {
  // Drizzle wraps the driver's error; a path drizzle doesn't wrap (a
  // transaction commit, the raw client) throws postgres.js's own.
  const source: unknown =
    err instanceof DrizzleQueryError
      ? err.cause
      : (err as { name?: unknown })?.name === "PostgresError"
        ? err
        : undefined;
  if (source === undefined && !(err instanceof DrizzleQueryError)) return err;
  const cause = source as
    | {
        code?: unknown;
        constraint_name?: unknown;
        detail?: unknown;
        message?: unknown;
      }
    | undefined;
  const sqlstate = typeof cause?.code === "string" ? cause.code : undefined;
  const detail = typeof cause?.detail === "string" ? cause.detail : "";
  const code =
    sqlstate === "23503" && detail.includes("is still referenced")
      ? "DB_REFERENCED_ROW"
      : (sqlstate && SQLSTATE_CODES[sqlstate]) || "DB_ERROR";
  const message =
    typeof cause?.message === "string" ? cause.message : "database error";
  const rule =
    typeof cause?.constraint_name === "string" ? cause.constraint_name : "";
  const parts = [
    // Postgres's own message usually names the rule already.
    rule && !message.includes(rule) ? `${rule}:` : "",
    message,
    // A key violation's detail names the key; a check or not-null one is
    // "Failing row contains (<every column>)", so it's left out.
    sqlstate === "23505" || sqlstate === "23503" ? `(${detail})` : "",
  ].filter((p) => p && p !== "()");
  return new DbError(code, parts.join(" "));
}

/** Echo the active env on stderr — every command does this first. */
export function printBanner(def: EnvironmentDefinition): void {
  process.stderr.write(`${envBanner(def)}\n`);
}

/** The --json error envelope (stdout). */
export function jsonError(err: unknown): string {
  const e = err as { code?: string; message?: string };
  return JSON.stringify({
    error: { code: e?.code ?? "UNKNOWN", message: e?.message ?? String(err) },
  });
}
