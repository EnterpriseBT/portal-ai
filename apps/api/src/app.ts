import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import { UnauthorizedError } from "express-oauth2-jwt-bearer";
import { ApiCode } from "./constants/api-codes.constants.js";
import { healthRouter } from "./routes/health.router.js";
import { googleSheetsConnectorPublicRouter } from "./routes/google-sheets-connector.router.js";
import { microsoftExcelConnectorPublicRouter } from "./routes/microsoft-excel-connector.router.js";
import { protectedRouter } from "./routes/protected.router.js";
import { sseRouter } from "./routes/sse.router.js";
import { webhookRouter } from "./routes/webhook.router.js";
import { webhookHandleRouter } from "./routes/webhook-handle.router.js";
import { publicSiteRouter } from "./routes/public-site.router.js";
import { publicSsoRouter } from "./routes/public-sso.router.js";
import { publicCspReportRouter } from "./routes/public-csp-report.router.js";
import { swaggerRouter } from "./routes/swagger.router.js";
import { environment } from "./environment.js";
import { jsonBodyOnly } from "./middleware/json-body-only.middleware.js";
import { rejectNul } from "./middleware/reject-nul.middleware.js";
import { emptyBodyAsObject } from "./middleware/empty-body.middleware.js";
import { httpLogger } from "./middleware/logger.middleware.js";
import { requestContextMiddleware } from "./middleware/request-context.middleware.js";
import {
  ApiError,
  HttpService,
  INTERNAL_ERROR_MESSAGE,
} from "./services/http.service.js";
import { toDbCancellationApiError } from "./db/request-cancellation.util.js";
import { isExpectedBackpressure } from "./utils/log-level.util.js";
import { createLogger } from "./utils/logger.util.js";
import { redactUrl } from "./utils/redact-url.util.js";

import { registerAdapters } from "./adapters/register.js";

const logger = createLogger({ module: "app" });

export const app = express();

// #575: trust the deployment's proxy chain so `req.ip` is the real client IP
// (recorded as the audit log's `sourceIp`), not the ALB/CloudFront hop. Set to
// the exact number of trusted hops via TRUST_PROXY_HOPS — never `true`, which
// would let a client spoof its own X-Forwarded-For. 0 (local/dev) leaves the
// default (req.ip = socket peer).
if (environment.TRUST_PROXY_HOPS > 0) {
  app.set("trust proxy", environment.TRUST_PROXY_HOPS);
}

// #897: Express 5's default `simple` query parser (Node's querystring), not
// `extended` (qs). Keys stay flat (`?a[b]=c` arrives as `"a[b]"`) and a
// repeated key yields an array; no route reads a nested query, and qs stays
// out of every request's path. `redactQuery` handles the flat bracket form.

// Register all connector adapters
registerAdapters();

// HTTP request/response logging - logs all incoming requests
app.use(httpLogger);

// Propagate req.log into AsyncLocalStorage so service-layer loggers
// inherit reqId/userId without needing to pass req through every call.
app.use(requestContextMiddleware);

// Security response headers (HSTS, nosniff, frame-deny, referrer policy, a
// strict default CSP, X-Powered-By removed). CORP is set to cross-origin
// because the SPA and MapLibre tiles consume this API from a different origin
// in every deployed env — the CORS allowlist below is the access boundary,
// not CORP (helmet's same-origin default would break those cross-origin
// fetches). The strict global CSP is inert for the API's JSON responses
// (CSP only constrains HTML rendering). Two HTML routes override it: the
// Swagger UI relaxes it to render its inline bundle (swagger.router.ts), and
// the OAuth connector callbacks send their own CSP (their one script, by
// hash) and COOP unsafe-none, so the popup can message the web app that
// opened it (oauth-callback-html.util.ts, #922).
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

// Webhook routes must be mounted before express.json() so the webhook's
// custom JSON parser can capture the raw body for HMAC signature verification.
app.use("/api/webhooks", webhookRouter);

// Content-Security-Policy reports (#1285): anonymous, and sent as
// application/csp-report or application/reports+json, so the route parses its
// own capped body ahead of express.json() and the JSON-only guard below.
app.use("/api/public", publicCspReportRouter);

app.use(express.json({ limit: environment.REQUEST_JSON_LIMIT_BYTES }));
app.use(
  cors({
    origin: environment.CORS_ORIGIN,
    // The web app is cross-origin from the API in every deployed env, so tile
    // degradation notices are unreadable unless explicitly exposed — without
    // this, `readTileStatus` sees null for all three and a degraded/aggregated
    // tile explains nothing outside the local same-origin proxy (#449, #314).
    // ETag is exposed so the client can honour tile caching cross-origin too.
    exposedHeaders: [
      "X-Portal-Tile-Simplified",
      "X-Portal-Tile-Truncated",
      "X-Portal-Tile-Aggregated",
      "ETag",
      // #698: the tile busy 503's backoff window. Not a CORS-safelisted
      // response header, so cross-origin `fetch` can't read it unless exposed.
      "Retry-After",
    ],
  })
);
// #775: a body express.json() skipped would reach routes as `{}`; refuse
// it. After cors() so a cross-origin caller can read the 415.
app.use(jsonBodyOnly);
// #805: Postgres can't store U+0000, so a NUL in a body, param or query
// failed at the database as a route's 500. Refuse it here with one typed 400.
app.use(rejectNul);
// #897: Express 5 leaves a bodiless write's `req.body` undefined; keep the
// `{}` routes have always validated.
app.use(emptyBodyAsObject);

app.use("/api/docs", swaggerRouter);
app.use("/api/health", healthRouter);
// OAuth callbacks come from a third-party redirect (no Bearer token);
// mount before protectedRouter so jwtCheck doesn't reject them. The
// signed `state` query param is the security boundary instead.
app.use("/api/connectors/google-sheets", googleSheetsConnectorPublicRouter);
app.use("/api/connectors/microsoft-excel", microsoftExcelConnectorPublicRouter);
// SSE routes use query-param auth (sseAuth) — mount before protectedRouter
// so the router-level jwtCheck does not reject the headerless EventSource request.
app.use("/api/sse", sseRouter);
// Third-party webhook handle access (#124): token-authed (scoped, expiring),
// NOT user-JWT — mount before protectedRouter so jwtCheck doesn't reject the
// webhook server's callback.
app.use("/api/webhook", webhookHandleRouter);
// Public marketing-site config (#311): anonymous BY DESIGN — the static site
// fetches it at build time with no credential to present. Mounted before
// protectedRouter so jwtCheck never sees it; rate-limited per IP instead, and
// serving only public tier rows + operator contact routes (no tenant data).
app.use("/api/public", publicSiteRouter);
// "Sign in with SSO" discovery (#916): anonymous BY DESIGN (the caller is
// signing in). Answers only a connection name for an email domain, never
// tenant data; rate-limited per IP in its own window.
app.use("/api/public", publicSsoRouter);
app.use("/api", protectedRouter);

// Catch-all error handler — all ApiErrors passed to next() are handled here
/**
 * The API's error handler, exported so a test can mount it on a bare app
 * (#897). Mounted last, below.
 */
export const apiErrorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) => {
  const log = req.log ?? logger;

  // #698: a query the request instrumentation cancelled surfaces as a raw
  // `57014`; map it to its typed error first. An abandoned request (the client
  // already disconnected) is expected, not an error — log it quietly and skip
  // the write when the socket is gone.
  const cancellation =
    err instanceof ApiError ? undefined : toDbCancellationApiError(err);
  if (cancellation) err = cancellation;
  if (err instanceof ApiError && err.code === ApiCode.REQUEST_ABANDONED) {
    log.info(
      { code: err.code, route: redactUrl(req.originalUrl) },
      "Request abandoned by client; pending DB work cancelled"
    );
    if (res.destroyed || res.headersSent) return;
    return HttpService.error(res, err);
  }

  // #897: an error after headers were sent (an SSE route failing mid-stream;
  // Express 5 forwards async rejections here) can't get a JSON body: writing
  // one throws ERR_HTTP_HEADERS_SENT inside this handler. Close the
  // connection here rather than via `next(err)`, whose default handler would
  // also print the raw stack to stderr, past pino's sanitizing.
  // `destroySoon` flushes what was already written, then closes without the
  // chunked terminator, so the client gets the partial response and still
  // sees it as cut off, never as complete.
  if (res.headersSent) {
    log.warn(
      { err, route: redactUrl(req.originalUrl) },
      "Error after response headers were sent"
    );
    if (res.socket) res.socket.destroySoon();
    else res.destroy();
    return;
  }

  // #698/#705: expected load-shedding (503 MAP_TILE_BUSY, 429
  // MAP_TILE_RATE_LIMITED) is a gate or limiter doing its job — warn, and flag the
  // response so pino-http's own line is warn too.
  if (isExpectedBackpressure(err)) {
    log.warn(
      { code: err.code, status: err.status, route: redactUrl(req.originalUrl) },
      "Request shed by backpressure"
    );
    res.locals.logAsWarn = true;
    return HttpService.error(res, err);
  }

  if (err instanceof ApiError) {
    log.error(
      { code: err.code, status: err.status, message: err.message },
      "ApiError caught by error handler"
    );
    return HttpService.error(res, err);
  }

  // The JWT middleware (`express-oauth2-jwt-bearer`) rejects anonymous,
  // malformed, or expired-token requests with an UnauthorizedError (or a
  // subclass: InvalidTokenError 401, InsufficientScopeError 403,
  // InvalidRequestError 400) passed to next(). Map it to a typed response
  // preserving the library's own status — otherwise every protected route
  // returns a generic 500 UNKNOWN to unauthenticated callers (#216). The
  // library's WWW-Authenticate header is dropped: the typed JSON body is the
  // contract clients key off, and auth rejection is expected client behavior,
  // so it logs at warn (not error) to keep it out of the 500 alerting stream.
  if (err instanceof UnauthorizedError) {
    const status = err.status ?? 401;
    const code =
      status === 403 ? ApiCode.AUTH_FORBIDDEN : ApiCode.AUTH_UNAUTHORIZED;
    log.warn(
      { status, code, route: redactUrl(req.originalUrl) },
      "JWT auth rejected by middleware"
    );
    return HttpService.error(res, new ApiError(status, code, err.message));
  }

  // #805: Express's router decodes each route param with decodeURIComponent
  // and, on malformed percent-encoding, passes a URIError carrying status 400.
  // It used to fall through to the 500 below. The message names the raw
  // param, so it isn't echoed.
  if (err instanceof URIError && (err as { status?: number }).status === 400) {
    log.warn(
      { route: redactUrl(req.originalUrl) },
      "Malformed percent-encoding in the request URL"
    );
    return HttpService.error(
      res,
      new ApiError(
        400,
        ApiCode.REQUEST_URL_INVALID_ENCODING,
        "The request URL isn't valid percent-encoded UTF-8"
      )
    );
  }

  // Body-parser surfaces structured errors with `type` / `status` set by
  // raw-body. Map them to first-class ApiErrors instead of letting them fall
  // through as a generic 500 — most importantly so an oversized JSON body
  // returns 413 with a code the client can react to.
  const bodyParserErr = err as Error & {
    type?: string;
    status?: number;
  };
  if (bodyParserErr.type === "entity.too.large") {
    log.warn(
      {
        limitBytes: environment.REQUEST_JSON_LIMIT_BYTES,
        route: redactUrl(req.originalUrl),
      },
      "JSON body exceeded size limit"
    );
    return HttpService.error(
      res,
      new ApiError(
        413,
        ApiCode.REQUEST_PAYLOAD_TOO_LARGE,
        `Request body exceeds ${environment.REQUEST_JSON_LIMIT_BYTES} bytes`
      )
    );
  }
  if (
    bodyParserErr.type === "entity.parse.failed" ||
    bodyParserErr.type === "encoding.unsupported" ||
    bodyParserErr.type === "charset.unsupported"
  ) {
    log.warn(
      { route: redactUrl(req.originalUrl), type: bodyParserErr.type },
      "Malformed JSON body"
    );
    return HttpService.error(
      res,
      new ApiError(
        400,
        ApiCode.REQUEST_BODY_INVALID_JSON,
        bodyParserErr.message
      )
    );
  }

  log.error({ err }, "Unhandled error caught by error handler");
  return res.status(500).json({
    success: false,
    message: INTERNAL_ERROR_MESSAGE,
    code: "UNKNOWN",
  });
};

app.use(apiErrorHandler);
