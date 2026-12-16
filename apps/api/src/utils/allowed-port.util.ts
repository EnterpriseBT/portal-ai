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
import { disallowedPort } from "./guarded-fetch.util.js";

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
