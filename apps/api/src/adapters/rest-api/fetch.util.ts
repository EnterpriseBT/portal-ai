/**
 * Thin wrapper around `fetch` for the REST API connector — the buffered
 * fetch path used by JSONata transform, Preview, and probe.
 *
 * Two responsibilities:
 *   1. Convert non-2xx / network / parse failures into typed `ApiError`s
 *      so callers don't have to inspect response shape themselves.
 *   2. Cap response bodies at MAX_RESPONSE_BYTES (default 500 MB) so a
 *      misconfigured unpaginated endpoint can't OOM the worker on the
 *      buffered path.
 *
 * The streaming-eligible records hot path (recordsPath + pagination:
 * "none") lives in `stream.util.ts` and parses incrementally without
 * hitting the cap.
 */

import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError } from "../../services/http.service.js";
import {
  findOutboundBlock,
  guardedFetch,
} from "../../utils/guarded-fetch.util.js";
import { networkFailure } from "./cause.util.js";
import { extractUserMessage, readErrorBody } from "./error-body.util.js";
import { ALLOWLIST_HINT } from "../../utils/allowed-port.util.js";

export const MAX_RESPONSE_BYTES = 500 * 1024 * 1024;

/** Redirects a REST request may follow (#931). */
export const MAX_REST_REDIRECTS = 5;

/**
 * The REST connector's fetch (#931): every request goes through
 * `guardedFetch`, so a connection to a non-public address is refused at
 * connect time, and redirects are followed through at most
 * `MAX_REST_REDIRECTS` checked hops, dropping auth headers on a change of
 * origin. The default `fetchImpl` of `fetchJson` and `streamFetchRecords`.
 */
export const restFetch: typeof globalThis.fetch = (input, init) => {
  // A Request carries its own method, headers and body, which `init` alone
  // can't forward; every caller passes a URL string.
  if (input instanceof Request) {
    return Promise.reject(
      new TypeError("restFetch takes a URL, not a Request")
    );
  }
  return guardedFetch(String(input), init ?? {}, {
    redirects: { max: MAX_REST_REDIRECTS },
  });
};

const BLOCKED_MESSAGES: Record<string, string> = {
  "private-address": `This connection's URL resolves to an address that isn't public. ${ALLOWLIST_HINT}`,
  "too-many-redirects": `The endpoint redirected more than ${MAX_REST_REDIRECTS} times.`,
  "unsupported-scheme":
    "The endpoint redirected to a URL that isn't http or https.",
  "unreplayable-body":
    "The endpoint redirected a request whose body can't be resent.",
  unresolvable: "This connection's host could not be resolved.",
  "disallowed-port": `This connection's URL uses a port that isn't allowed. ${ALLOWLIST_HINT}`,
};

/**
 * #931: a request `restFetch` refused, as `REST_API_URL_BLOCKED` — a code
 * `withRetry` never replays — or `null` when `err` isn't a refusal.
 */
export function blockedRestRequest(url: string, err: unknown): ApiError | null {
  const block = findOutboundBlock(err);
  if (!block) return null;
  return new ApiError(
    502,
    ApiCode.REST_API_URL_BLOCKED,
    BLOCKED_MESSAGES[block.reason] ?? "The request was refused.",
    {
      url,
      reason: block.reason,
      ...(block.status !== undefined ? { status: block.status } : {}),
    }
  );
}

/**
 * Send the request and return its 2xx response, body unread. Throws a typed
 * `ApiError` for a refused request, a network failure, or any other status
 * (with the endpoint's own message when its error body has one, #78).
 */
export async function openResponse(
  url: string,
  init: RequestInit,
  fetchImpl: typeof globalThis.fetch
): Promise<{
  response: Response;
  status: number;
  headers: Record<string, string>;
}> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (err) {
    throw (
      blockedRestRequest(url, err) ??
      networkFailure(url, err, { phase: "connect" })
    );
  }

  const headers = collectHeaders(response.headers);
  const status = response.status;

  if (!response.ok) {
    const responseBody = await readErrorBody(response);
    const friendlyMessage = extractUserMessage(responseBody);
    const message =
      friendlyMessage !== null
        ? `Endpoint returned HTTP ${status}: ${friendlyMessage}`
        : `Endpoint returned HTTP ${status}`;
    throw new ApiError(502, ApiCode.REST_API_FETCH_FAILED, message, {
      url,
      status,
      headers,
      ...(responseBody !== null ? { responseBody } : {}),
    });
  }

  return { response, status, headers };
}

export interface FetchJsonResult {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

/**
 * GET / POST the given URL and parse the body as JSON.
 *
 * Throws — never returns — on:
 *   - 4xx / 5xx response → REST_API_FETCH_FAILED with `details.status`.
 *   - Body exceeds MAX_RESPONSE_BYTES → REST_API_RESPONSE_TOO_LARGE.
 *     Fast path: rejects when `Content-Length` header exceeds the cap
 *     before reading any bytes. Slow path: streams the body and aborts
 *     once the running counter trips the cap (for chunked responses
 *     without `Content-Length`).
 *   - Body isn't valid JSON → REST_API_INVALID_JSON.
 *   - Network error / DNS / timeout → REST_API_FETCH_FAILED with the real
 *     reason in `details.cause` + the walked chain in `details.causeChain`
 *     (#435). Applies to a body dropped mid-read, not just a refused
 *     connect; `details.phase` says which.
 *
 *   - Refused by the outbound guard (a non-public address, too many
 *     redirects) → REST_API_URL_BLOCKED (#931), never retried.
 *
 * `fetchImpl` is injectable for tests; defaults to `restFetch`.
 */
export async function fetchJson(
  url: string,
  init: RequestInit = {},
  fetchImpl: typeof globalThis.fetch = restFetch
): Promise<FetchJsonResult> {
  const { response, status, headers } = await openResponse(
    url,
    init,
    fetchImpl
  );

  // Fast path: trust Content-Length when set.
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const cl = Number(contentLengthHeader);
    if (Number.isFinite(cl) && cl > MAX_RESPONSE_BYTES) {
      throw new ApiError(
        502,
        ApiCode.REST_API_RESPONSE_TOO_LARGE,
        `Response exceeded ${MAX_RESPONSE_BYTES} bytes (Content-Length: ${cl})`,
        { url, bytesObserved: cl, limit: MAX_RESPONSE_BYTES }
      );
    }
  }

  // Slow path: stream the body, abort if the running total trips the cap.
  //
  // #435: the read is wrapped because the headers arriving does not mean
  // the body will. A socket dropped mid-body rejects here with a bare
  // `TypeError: terminated`, and an untyped throw bypasses `withRetry`
  // entirely — it discards non-`ApiError`s before it ever reaches the
  // status gate. `readBodyWithCap`'s own `REST_API_RESPONSE_TOO_LARGE`
  // is already typed and passes through untouched.
  let text: string;
  try {
    text = await readBodyWithCap(response, url);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // Deliberately no `status`, even though we have one: `withRetry`
    // keys "network failure, safe to replay" off its absence, and a 200
    // here would route this to the non-retryable branch. The HTTP status
    // is not the interesting part of a dropped body anyway.
    throw networkFailure(url, err, { phase: "body" });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (err) {
    throw new ApiError(
      502,
      ApiCode.REST_API_INVALID_JSON,
      `Response body isn't valid JSON: ${(err as Error).message}`,
      { url, status, headers }
    );
  }

  // Defensive unwrap for double-encoded JSON. Some upstreams — most
  // commonly misconfigured ArcGIS REST FeatureServer endpoints and a
  // handful of legacy JSONP-shimmed gateways — serve a body whose
  // top-level JSON value is itself a string containing JSON. Our
  // single JSON.parse above leaves us with a JS string, which is
  // useless to downstream inference / transform / preview. If the
  // parsed body is a string AND that string itself parses as a JSON
  // object or array, unwrap once. Only one level: triple-encoding is
  // pathological and we don't chase it.
  if (typeof body === "string") {
    try {
      const inner = JSON.parse(body);
      if (
        inner !== null &&
        typeof inner === "object" // arrays + plain objects
      ) {
        body = inner;
      }
    } catch {
      // Inner parse failed — the string body is a legitimate string
      // payload, not nested JSON. Keep as-is.
    }
  }

  return { status, body, headers };
}

async function readBodyWithCap(
  response: Response,
  url: string
): Promise<string> {
  // If the runtime exposes a streaming reader, use it so we can abort
  // mid-stream. Falls back to `response.text()` only when the reader
  // isn't available (test fakes that don't expose .body, etc.).
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new ApiError(
        502,
        ApiCode.REST_API_RESPONSE_TOO_LARGE,
        `Response exceeded ${MAX_RESPONSE_BYTES} bytes after buffering`,
        { url, bytesObserved: text.length, limit: MAX_RESPONSE_BYTES }
      );
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        try {
          await reader.cancel();
        } catch {
          /* best-effort */
        }
        throw new ApiError(
          502,
          ApiCode.REST_API_RESPONSE_TOO_LARGE,
          `Response exceeded ${MAX_RESPONSE_BYTES} bytes mid-stream`,
          { url, bytesObserved: bytes, limit: MAX_RESPONSE_BYTES }
        );
      }
      text += decoder.decode(value, { stream: true });
    }
  }
  text += decoder.decode();
  return text;
}

function collectHeaders(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}
