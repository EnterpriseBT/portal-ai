/**
 * Outbound fetches to org-supplied URLs (#931).
 *
 * Every request to a URL an organization chose (a custom toolpack's
 * endpoints, a REST connection's API) goes through `guardedFetch`. It
 * keeps those requests on the public internet in two ways:
 *
 *   1. A connect-time address check. The global fetch is given a
 *      dispatcher whose DNS lookup resolves the host, refuses the
 *      connection if any address isn't public unicast, and hands the
 *      socket the address it checked. Every TCP connection the request
 *      makes is checked, and the address checked is the address
 *      connected to, so DNS rebinding has no window. An IP-literal host
 *      never reaches a lookup (`net.connect` skips it), so each hop's
 *      literal is checked statically first.
 *   2. A redirect policy per caller. Redirects are handled here, never by
 *      fetch: `"refuse"` fails on any 3xx (toolpacks, whose URLs are
 *      registered exactly), and `{ max }` follows up to `max` hops, each
 *      hop re-checked, keeping only harmless headers when the origin
 *      changes (the REST connector).
 *
 * Loopback is allowed outside production, so local mock servers work.
 * `DISABLE_OUTBOUND_URL_GUARD=true` turns off the address check (dev and
 * emergency rollback); the redirect policy still applies.
 *
 * #1163: every hop must also use port 80 or 443, the only ports the API's
 * security group allows out, so a refused port fails with its own reason
 * rather than a timeout. Loopback hosts are left to the address check (it
 * allows them outside production and refuses them in production), and the
 * guard flag turns the port rule off with the address check.
 */

import dns from "dns/promises";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

import { environment } from "../environment.js";

export type RedirectPolicy = "refuse" | { max: number };

export interface GuardedFetchOptions {
  redirects: RedirectPolicy;
}

export type OutboundBlockReason =
  | "unsupported-scheme"
  | "private-address"
  | "unresolvable"
  | "redirect-refused"
  | "too-many-redirects"
  | "unreplayable-body"
  | "disallowed-port";

/** Why an outbound request was refused, and at which hop. */
export class OutboundFetchBlockedError extends Error {
  readonly name = "OutboundFetchBlockedError";

  constructor(
    readonly reason: OutboundBlockReason,
    readonly url: string,
    readonly status?: number
  ) {
    // The trailing reason tag lets `findOutboundBlock` recognise this error
    // after it crosses a realm boundary, where it arrives rebuilt as a plain
    // Error carrying only `String(err)` (seen under Jest's VM modules).
    super(`${describe(reason, url, status)} [${reason}]`);
  }
}

export const OUTBOUND_BLOCK_REASONS: ReadonlySet<string> =
  new Set<OutboundBlockReason>([
    "unsupported-scheme",
    "private-address",
    "unresolvable",
    "redirect-refused",
    "too-many-redirects",
    "unreplayable-body",
    "disallowed-port",
  ]);

/** The only ports an org-supplied URL may use (#1163). */
export const ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443]);

/**
 * The port `url` uses when it isn't 80 or 443, else `null`. The effective
 * port is the scheme's default when none is written. Loopback hosts and a
 * disabled guard are exempt, as for the address check.
 */
export function disallowedPort(url: URL): number | null {
  if (environment.DISABLE_OUTBOUND_URL_GUARD) return null;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host === "localhost" || (ipaddr.isValid(host) && isLoopbackIp(host))) {
    return null;
  }
  const port =
    url.port !== "" ? Number(url.port) : url.protocol === "http:" ? 80 : 443;
  return ALLOWED_PORTS.has(port) ? null : port;
}

function isLoopbackIp(ip: string): boolean {
  const addr = ipaddr.process(ip);
  return addr.range() === "loopback";
}

const REBUILT = /^OutboundFetchBlockedError: .* \[([a-z-]+)\]$/s;

function describe(
  reason: OutboundBlockReason,
  url: string,
  status?: number
): string {
  switch (reason) {
    case "unsupported-scheme":
      return `${url} isn't an http or https URL`;
    case "private-address":
      return `${url} resolves to an address that isn't public`;
    case "unresolvable":
      return `The host of ${url} could not be resolved`;
    case "redirect-refused":
      return `${url} answered with a redirect (${status})`;
    case "too-many-redirects":
      return `${url} redirected too many times`;
    case "unreplayable-body":
      return `${url} redirected a request whose body can't be resent`;
    case "disallowed-port":
      return `${url} uses port ${portOf(url)}; only ports 80 and 443 are allowed`;
  }
}

function portOf(url: string): string {
  try {
    return new URL(url).port || "?";
  } catch {
    return "?";
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Headers that may follow a request to a different origin. */
const CROSS_ORIGIN_HEADERS = new Set([
  "accept",
  "accept-language",
  "user-agent",
]);

/**
 * Fetch `url` with the connect-time address check and the given redirect
 * policy. Throws `OutboundFetchBlockedError` when a hop is refused; any
 * other failure propagates as the global fetch raised it.
 */
export async function guardedFetch(
  url: string,
  init: RequestInit,
  opts: GuardedFetchOptions
): Promise<Response> {
  const max = opts.redirects === "refuse" ? 0 : opts.redirects.max;
  const originalOrigin = safeOrigin(url);
  let current = url;
  let hopInit: RequestInit = init;

  for (let hop = 0; ; hop++) {
    assertHopAllowed(current);

    let response: Response;
    try {
      response = await fetch(current, {
        ...hopInit,
        redirect: "manual",
        dispatcher: environment.DISABLE_OUTBOUND_URL_GUARD
          ? undefined
          : guardedAgent(),
      } as RequestInit);
    } catch (err) {
      const block = findOutboundBlock(err);
      if (block) throw new OutboundFetchBlockedError(block.reason, current);
      throw err;
    }

    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return response;
    }

    await response.body?.cancel().catch(() => undefined);
    if (opts.redirects === "refuse") {
      throw new OutboundFetchBlockedError(
        "redirect-refused",
        current,
        response.status
      );
    }
    if (hop + 1 > max) {
      throw new OutboundFetchBlockedError(
        "too-many-redirects",
        current,
        response.status
      );
    }

    const next = new URL(location, current).toString();
    hopInit = redirectInit(hopInit, response.status, current);
    if (safeOrigin(next) !== originalOrigin) {
      hopInit = { ...hopInit, headers: crossOriginHeaders(hopInit) };
    }
    current = next;
  }
}

/**
 * The first `OutboundFetchBlockedError` in `err`'s cause chain, if any,
 * including one rebuilt as a plain Error by a realm crossing (its `url` is
 * then empty; `guardedFetch` fills in the hop).
 */
export function findOutboundBlock(
  err: unknown
): OutboundFetchBlockedError | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 10 && cur; depth++) {
    if (cur instanceof OutboundFetchBlockedError) return cur;
    // Duck-typed: a rebuilt error is from another realm, so it isn't an
    // instance of this realm's Error either.
    const message =
      typeof cur === "object" && cur !== null
        ? (cur as { message?: unknown }).message
        : undefined;
    const tag =
      typeof message === "string" ? REBUILT.exec(message)?.[1] : undefined;
    if (tag && OUTBOUND_BLOCK_REASONS.has(tag)) {
      return new OutboundFetchBlockedError(tag as OutboundBlockReason, "");
    }
    cur =
      typeof cur === "object" && cur !== null
        ? (cur as { cause?: unknown }).cause
        : undefined;
  }
  return null;
}

/**
 * The connect-time lookup: resolve every address, refuse if any isn't
 * allowed, otherwise answer with the checked address(es) of the requested
 * family. A resolver error (NXDOMAIN, a timeout) passes through unchanged,
 * so callers keep treating it as the network failure it is (and retrying a
 * transient one); only an empty answer is refused as `unresolvable`. The
 * resolver is injectable for tests.
 */
export function createGuardedLookup(
  resolve: (
    host: string
  ) => Promise<Array<{ address: string; family: number }>>,
  allowLoopback: () => boolean
): LookupFunction {
  return (hostname, options, callback) => {
    const opts = typeof options === "object" && options !== null ? options : {};
    const all = opts.all === true;
    const family =
      typeof options === "number"
        ? options
        : opts.family === "IPv4"
          ? 4
          : opts.family === "IPv6"
            ? 6
            : Number(opts.family ?? 0);
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          return callback(
            new OutboundFetchBlockedError("unresolvable", hostname) as never,
            "",
            0
          );
        }
        const loopback = allowLoopback();
        if (addresses.some((a) => !isAllowedIp(a.address, loopback))) {
          return callback(
            new OutboundFetchBlockedError("private-address", hostname) as never,
            "",
            0
          );
        }
        // Every address was checked above; answer with the family asked for.
        const usable =
          family === 4 || family === 6
            ? addresses.filter((a) => a.family === family)
            : addresses;
        if (usable.length === 0) {
          return callback(
            new OutboundFetchBlockedError("unresolvable", hostname) as never,
            "",
            0
          );
        }
        if (all) {
          (callback as unknown as (e: null, a: typeof usable) => void)(
            null,
            usable
          );
        } else {
          callback(null, usable[0].address, usable[0].family);
        }
      },
      (err: NodeJS.ErrnoException) => callback(err, "", 0)
    );
  };
}

/**
 * Whether `ip` may be connected to: ipaddr.js `unicast` only, plus
 * loopback when allowed. Private (RFC1918), link-local (cloud metadata),
 * ULA, IPv4-mapped, multicast and reserved ranges all fall outside it.
 */
export function isAllowedIp(ip: string, allowLoopback: boolean): boolean {
  if (!ipaddr.isValid(ip)) return false;
  try {
    const range = ipaddr.parse(ip).range();
    if (range === "unicast") return true;
    return allowLoopback && range === "loopback";
  } catch {
    return false;
  }
}

// ── Internals ──────────────────────────────────────────────────────

let agent: Agent | null = null;

function guardedAgent(): Agent {
  agent ??= new Agent({
    connect: {
      lookup: createGuardedLookup(
        (host) => dns.lookup(host, { all: true, verbatim: true }),
        () => environment.NODE_ENV !== "production"
      ),
    },
  });
  return agent;
}

/** The static half of the per-hop check: scheme, and an IP-literal host. */
function assertHopAllowed(raw: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new OutboundFetchBlockedError("unsupported-scheme", raw);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OutboundFetchBlockedError("unsupported-scheme", raw);
  }
  if (disallowedPort(parsed) !== null) {
    throw new OutboundFetchBlockedError("disallowed-port", raw);
  }
  if (environment.DISABLE_OUTBOUND_URL_GUARD) return;
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (
    ipaddr.isValid(host) &&
    !isAllowedIp(host, environment.NODE_ENV !== "production")
  ) {
    throw new OutboundFetchBlockedError("private-address", raw);
  }
}

/** Fetch's method rules for a followed redirect. */
function redirectInit(
  init: RequestInit,
  status: number,
  url: string
): RequestInit {
  const method = (init.method ?? "GET").toUpperCase();
  const toGet =
    (status === 303 && method !== "HEAD") ||
    ((status === 301 || status === 302) && method === "POST");
  if (toGet) {
    const headers = new Headers(init.headers);
    headers.delete("content-type");
    headers.delete("content-length");
    const { body: _body, ...rest } = init;
    return { ...rest, method: "GET", headers };
  }
  const body = init.body;
  if (
    body !== undefined &&
    body !== null &&
    typeof body !== "string" &&
    !(body instanceof Uint8Array)
  ) {
    throw new OutboundFetchBlockedError("unreplayable-body", url, status);
  }
  return init;
}

function crossOriginHeaders(init: RequestInit): Headers {
  const kept = new Headers();
  const keepContentType = init.body !== undefined && init.body !== null;
  new Headers(init.headers).forEach((value, key) => {
    if (
      CROSS_ORIGIN_HEADERS.has(key) ||
      (keepContentType && key === "content-type")
    ) {
      kept.set(key, value);
    }
  });
  return kept;
}

function safeOrigin(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return raw;
  }
}
