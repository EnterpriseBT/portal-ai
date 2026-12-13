import pino from "pino";
import { environment } from "../environment.js";
import { requestContext } from "./request-context.util.js";
import { redactQuery, redactUrl } from "./redact-url.util.js";

/**
 * PII-safe error serializer (#540).
 *
 * Raw DB errors carry customer row values, and pino's default `err` serializer
 * copies every enumerable own property of the error to the log sink:
 * - `PostgresError` — postgres.js does `Object.assign(this, wireFields)`, so
 *   `detail` ("Key (email)=(alice@corp.com) already exists"), `where`, `table`,
 *   `column`, `constraint` (+ their snake_case wire forms) are all enumerable,
 *   and the default serializer also attaches `.raw = err`.
 * - `DrizzleQueryError` — its `.message` is `Failed query: <SQL>\nparams: <bound
 *   customer values>`.
 *
 * This serializer is an ALLOWLIST rather than a blocklist: it emits only a fixed
 * set of non-sensitive fields and reduces DB-error messages to their error
 * class, so a customer value can never *structurally* reach a log line — even
 * for an error field this code has never seen. It preserves what ops actually
 * need: the error type, a sanitized message, the stack, and safe scalar codes
 * (e.g. the PG SQLSTATE, which names the failure class without the value).
 */
const SAFE_SCALAR_ERR_KEYS = [
  "code",
  "status",
  "statusCode",
  "errno",
  "syscall",
  "signal",
] as const;

const MAX_CAUSE_DEPTH = 5;

/**
 * #1243: in a request, pino-http wraps the `err` serializer, so this one
 * receives pino's standard-serialized copy, a plain object holding every
 * enumerable field of the error. The copy keeps the original on `raw`, a
 * getter on its prototype, and that original is what gets sanitized. An own
 * `raw` field means a thrown plain object, which stays opaque.
 */
function unwrapPinoSerializedError(err: unknown): unknown {
  if (err instanceof Error || err === null || typeof err !== "object") {
    return err;
  }
  if (Object.prototype.hasOwnProperty.call(err, "raw")) return err;
  const raw = (err as { raw?: unknown }).raw;
  return raw instanceof Error ? raw : err;
}

export function sanitizeError(input: unknown, depth = 0): unknown {
  const err = depth === 0 ? unwrapPinoSerializedError(input) : input;
  if (!(err instanceof Error)) {
    // A thrown non-Error may be a raw row object or a string carrying customer
    // data — emit only its JS type, never its content.
    return { type: err === null ? "null" : typeof err };
  }

  const e = err as Error & Record<string, unknown>;
  const type = e.name || e.constructor?.name || "Error";
  const rawMessage = typeof e.message === "string" ? e.message : "";
  const code = e.code;

  let message = rawMessage;
  let messageSanitized = false;
  if (type === "DrizzleQueryError" || rawMessage.startsWith("Failed query:")) {
    // The wrapper message is the full SQL text plus bound customer params.
    message = "Database query failed";
    messageSanitized = true;
  } else if (type === "PostgresError" || e.severity != null) {
    // PG messages can embed the offending value (e.g. `invalid input syntax
    // for type numeric: "…"`); reduce to the SQLSTATE-named error class.
    message =
      typeof code === "string" ? `Database error (${code})` : "Database error";
    messageSanitized = true;
  }

  const out: Record<string, unknown> = { type, message };
  if (typeof e.stack === "string") {
    // A stack's header line is `<name>: <message>` — and the DB-error messages
    // just sanitized are (multi-line) SQL + params. Keeping the raw stack would
    // re-leak them, so when the message was sanitized, rebuild the stack from
    // only its call frames under a sanitized header.
    out.stack = messageSanitized
      ? [
          `${type}: ${message}`,
          ...e.stack.split("\n").filter((line) => /^\s*at\s/.test(line)),
        ].join("\n")
      : e.stack;
  }
  for (const key of SAFE_SCALAR_ERR_KEYS) {
    const value = e[key];
    if (typeof value === "string" || typeof value === "number") {
      out[key] = value;
    }
  }
  if (e.cause != null && depth < MAX_CAUSE_DEPTH) {
    out.cause = sanitizeError(e.cause, depth + 1);
  }
  return out;
}

/**
 * #728: the base logger's credential + #540 DB-error redaction paths. Exported
 * so the request logger (`createHttpLogger`), whose pino-http child replaces a
 * parent's `redact`, applies them to every request-scoped log too.
 */
/**
 * #948: an error's one-line description for a log message's text, through the
 * same rules as `sanitizeError`: a DB error reads as its class and SQLSTATE,
 * never its SQL or bound values. Message text isn't serialized, so a raw
 * `${error.message}` there skips the sanitizer that the `err` field gets.
 */
export function errorSummary(err: unknown): string {
  const s = sanitizeError(err) as { type: string; message?: string };
  if (s.message === undefined) return `non-Error thrown (${s.type})`;
  return s.message ? `${s.type}: ${s.message}` : s.type;
}

export const BASE_REDACT_PATHS: string[] = [
  "*.password",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.idToken",
  "*.id_token",
  "*.apiKey",
  "*.api_key",
  "*.clientSecret",
  "*.client_secret",
  "*.secret",
  // #911: a toolpack registration body carries the builder's signing secret.
  "*.signingSecret",
  "*.authorization",
  // #1184: an invitation link carries its bearer token; the org-ready
  // email's sign-in link is redacted alongside it.
  "inviteUrl",
  "*.inviteUrl",
  "*.signInUrl",
  // #540: DB-error value fields — defense-in-depth behind the `err`/`error`
  // serializer above (which already allowlists these away). Scoped to the
  // `err`/`error` paths and their `cause`, not `*.`, so unrelated fields that
  // legitimately carry a `detail`/`query` key are never censored. Both keys
  // are mirrored (#948): most logger calls use `error`.
  "err.detail",
  "err.where",
  "err.table",
  "err.column",
  "err.constraint",
  "err.internalQuery",
  "err.query",
  "err.parameters",
  "err.raw",
  "err.cause.detail",
  "err.cause.where",
  "err.cause.table",
  "err.cause.column",
  "err.cause.constraint",
  "error.detail",
  "error.where",
  "error.table",
  "error.column",
  "error.constraint",
  "error.internalQuery",
  "error.query",
  "error.parameters",
  "error.raw",
  "error.cause.detail",
  "error.cause.where",
  "error.cause.table",
  "error.cause.column",
  "error.cause.constraint",
];

/**
 * #728: the base error serializers (#540's PII-safe `sanitizeError`), shared
 * with the request logger for the same reason: a pino-http child replaces the
 * parent's `serializers`, so without this a request-scoped `log.error({ err })`
 * skipped the sanitizer.
 */
export const BASE_ERROR_SERIALIZERS = {
  err: sanitizeError,
  error: sanitizeError,
};

/**
 * #728: a serialized request (pino's std shape) with credential query
 * parameters redacted, in its `url` and in Express's parsed `query`. The one
 * redaction both request serializers use.
 */
export function redactSerializedRequest<
  T extends { url?: string; query?: unknown },
>(serialized: T): T {
  return {
    ...serialized,
    url: redactUrl(serialized.url),
    query: redactQuery(serialized.query),
  };
}

/** #728: pino's request serializer, redacted (for a raw `req` logged through
 *  the base logger; request-scoped lines use `createHttpLogger`'s). */
export function serializeRequest(
  req: Parameters<typeof pino.stdSerializers.req>[0]
): ReturnType<typeof pino.stdSerializers.req> {
  return redactSerializedRequest(
    pino.stdSerializers.req(req) as ReturnType<
      typeof pino.stdSerializers.req
    > & { query?: unknown }
  );
}

/**
 * Application logger configuration using Pino.
 *
 * Configuration is controlled via environment variables:
 * - LOG_LEVEL: trace, debug, info, warn, error, fatal (default: info)
 * - LOG_FORMAT: pretty or json (default: pretty)
 *
 * Pretty format: Human-readable, colorized output for development
 * JSON format: Structured logs for production parsing/aggregation
 */
export const logger = pino({
  level: environment.LOG_LEVEL,
  base: {
    service: "portalai-api",
    env: environment.NODE_ENV,
    version: environment.BUILD_SHA,
  },
  transport:
    environment.LOG_FORMAT === "pretty"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss Z",
            ignore: "pid,hostname,service,env,version",
          },
        }
      : undefined,
  formatters: {
    level: (label) => {
      return { level: label };
    },
  },
  serializers: {
    // #540: PII-safe error serializer — never emits DB-error value fields.
    // Registered for both keys errors are logged under across the codebase.
    ...BASE_ERROR_SERIALIZERS,
    // #728: a raw `req` logged through the base logger; request lines and
    // req.log lines use createHttpLogger's serializer (pino-http replaces this).
    req: serializeRequest,
    res: pino.stdSerializers.res,
  },
  redact: {
    paths: [...BASE_REDACT_PATHS],
    censor: "[REDACTED]",
  },
});

/**
 * Create a logger bound to a static context (e.g. `{ module: "auth" }`).
 *
 * The returned logger is lazy: on every property access it resolves the
 * active request logger from AsyncLocalStorage (if any) and builds a child
 * with `context`. When called from a request scope, logs inherit `reqId`
 * and `userId` from `req.log`; when called from a worker, queue, or
 * startup path, they fall back to the root logger.
 *
 * @example
 * const routeLogger = createLogger({ module: 'auth' });
 * routeLogger.info('User logged in');
 */
export const createLogger = (context: Record<string, unknown>): pino.Logger => {
  const resolve = (): pino.Logger => {
    const base = requestContext.getStore()?.log ?? logger;
    return base.child(context);
  };

  return new Proxy({} as pino.Logger, {
    get(_target, prop, receiver) {
      const resolved = resolve() as unknown as Record<PropertyKey, unknown>;
      const value = resolved[prop];
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(resolved)
        : Reflect.get(resolved, prop, receiver);
    },
  });
};
