/**
 * Sync URL validation for custom-toolpack endpoint URLs — phase 6.
 *
 * Mirror of `apps/api/src/utils/url-safety.util.ts`'s
 * `validateToolpackUrl` half. Lives in `packages/core` so the Zod
 * refinement on `ToolpackEndpointsSchema` can call it from the
 * contract layer (which mustn't depend on `apps/api`). The
 * authoritative DNS-rebinding-resistant guard is the call-time
 * validator in `apps/api/src/utils/url-safety.util.ts` — this
 * function only catches obvious mistakes at registration time so
 * the UI can give immediate feedback.
 *
 * `process.env.NODE_ENV` is read at call time. Defaults to
 * `"development"` when unset to match the convention in
 * `apps/api/src/environment.ts` — production deployments
 * explicitly set `NODE_ENV=production` via their deploy config
 * (Docker, k8s), so an unset value is always a dev signal. If
 * this ever runs in a browser bundle, Vite inlines NODE_ENV via
 * `define` so the guard still resolves correctly.
 */

import ipaddr from "ipaddr.js";

const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * #1275: IP-literal ranges no toolpack URL may name on any install. Private,
 * CGNAT and ULA literals pass here: the operator's private-host allow-list
 * decides them, at the API's guarded registration fetch, which answers
 * TOOLPACK_URL_PRIVATE_HOST for one it doesn't list.
 */
const NEVER_REACHABLE_RANGES = new Set([
  "loopback",
  "linkLocal",
  "unspecified",
  "multicast",
  "broadcast",
  "reserved",
]);
const METADATA_ADDRESSES = ["100.100.100.200", "fd00:ec2::254"];

export type UrlSafetyErrorCode =
  | "TOOLPACK_URL_INVALID"
  | "TOOLPACK_URL_NOT_HTTPS"
  | "TOOLPACK_URL_PRIVATE_HOST";

export interface UrlValidationError {
  code: UrlSafetyErrorCode;
  message: string;
}

export function validateToolpackUrl(raw: string): UrlValidationError | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { code: "TOOLPACK_URL_INVALID", message: "URL is not parseable" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      code: "TOOLPACK_URL_INVALID",
      message: "URL must use http or https",
    };
  }
  const isProd = (process.env.NODE_ENV ?? "development") === "production";
  if (isProd && parsed.protocol !== "https:") {
    return {
      code: "TOOLPACK_URL_NOT_HTTPS",
      message: "Toolpack URLs must use https in production",
    };
  }
  const hostname = stripIPv6Brackets(parsed.hostname);
  if (!isProd && parsed.protocol === "http:" && !DEV_HTTP_HOSTS.has(hostname)) {
    return {
      code: "TOOLPACK_URL_NOT_HTTPS",
      message: "http URLs are only allowed for localhost in non-production",
    };
  }
  if (isProd && hostname === "localhost") {
    return {
      code: "TOOLPACK_URL_PRIVATE_HOST",
      message: "Toolpack URLs cannot target localhost in production",
    };
  }
  if (ipaddr.isValid(hostname)) {
    try {
      const addr = ipaddr.process(hostname);
      if (
        NEVER_REACHABLE_RANGES.has(addr.range()) ||
        METADATA_ADDRESSES.some(
          (m) =>
            addr.toNormalizedString() === ipaddr.parse(m).toNormalizedString()
        )
      ) {
        return {
          code: "TOOLPACK_URL_PRIVATE_HOST",
          message: `IP ${hostname} can't be reached`,
        };
      }
    } catch {
      return {
        code: "TOOLPACK_URL_INVALID",
        message: `IP literal ${hostname} could not be parsed`,
      };
    }
  }
  return null;
}

function stripIPv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}
