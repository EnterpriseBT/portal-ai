/**
 * #1163: the form-time half of the port rule. An org-supplied URL the user
 * submits must use port 80 or 443, or a port an allow-list entry names for
 * its host (#1275); anything else is a 400 naming the port, before any
 * request or write. Stored URLs are refused at request time by `guardedFetch`, with the
 * same carve-outs (`disallowedPort`). An unparseable URL is left to the
 * caller's own validation.
 */
import type { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "../services/http.service.js";
import { disallowedPort, unreachableLiteral } from "./guarded-fetch.util.js";

/** #1275: where a refused host or port can be opened, on every install. */
export const ALLOWLIST_HINT = "Whoever runs this install can allow this host.";
const HINT = ` ${ALLOWLIST_HINT}`;

export function assertAllowedPort(raw: string, code: ApiCode): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  const port = disallowedPort(url);
  if (port === null) return;
  throw new ApiError(
    400,
    code,
    `Port ${port} isn't allowed for ${raw}.${HINT}`,
    { url: raw, port }
  );
}

/**
 * #1275 review: the form-time half of the address check for an IP literal.
 * A submitted URL naming a private or always-refused address the install's
 * allow-list doesn't cover is a 400, before any request or write; a
 * hostname is left to the connect-time check.
 */
export function assertReachableLiteral(raw: string, code: ApiCode): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (!unreachableLiteral(url)) return;
  throw new ApiError(
    400,
    code,
    `${raw} names an address that isn't public.${HINT}`,
    { url: raw }
  );
}
