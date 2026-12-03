/**
 * #1163: the form-time half of the port rule. An org-supplied URL the user
 * submits must use port 80 or 443, the only ports the API's security group
 * allows out; anything else is a 400 naming the rule, before any request or
 * write. Stored URLs are refused at request time by `guardedFetch`, with the
 * same carve-outs (`disallowedPort`). An unparseable URL is left to the
 * caller's own validation.
 */
import type { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "../services/http.service.js";
import { ALLOWED_PORTS, disallowedPort } from "./guarded-fetch.util.js";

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
    `Only ports 80 and 443 are allowed; ${raw} uses port ${port}.`,
    { url: raw, port, allowedPorts: [...ALLOWED_PORTS] }
  );
}
