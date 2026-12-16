import type {
  ShareGrantRequest,
  ShareGrantResponse,
  GrantListResponse,
  ShareGranteeSearchResponse,
} from "@portalai/core/contracts";
import { useAuthQuery, useAuthMutation } from "../utils/api.util";
import { buildUrl } from "../utils/url.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

/**
 * RBAC object grants / sharing (#621) — the `sdk.grants` domain. `list` reads a
 * station/pin's shares (owner/admin/creator only, server-enforced); `share`
 * and `revoke` are the mutations. Mutations don't self-invalidate — the caller
 * invalidates `queryKeys.grants.list(...)` (and the object's query) on success.
 */
export const grants = {
  list: (
    resourceType: "station" | "pin" | "curated_view",
    resourceId: string,
    options?: QueryOptions<GrantListResponse>
  ) =>
    useAuthQuery<GrantListResponse>(
      queryKeys.grants.list(resourceType, resourceId),
      `/api/grants?resourceType=${resourceType}&resourceId=${encodeURIComponent(resourceId)}`,
      undefined,
      options
    ),

  /**
   * #845: who the caller may share with (the team, members, and the groups
   * and roles they can read), matched by `q`. An imperative read for the
   * Share dialog's async picker: each call fetches, nothing is frontloaded.
   */
  grantees: () =>
    useAuthMutation<ShareGranteeSearchResponse, { q: string }>({
      url: (v) => buildUrl("/api/grants/grantees", v.q ? { q: v.q } : {}),
      method: "GET",
      body: () => undefined,
    }),

  /** Share an object with a member, the team, a group or a role. */
  share: () =>
    useAuthMutation<ShareGrantResponse, ShareGrantRequest>({
      url: "/api/grants",
      method: "POST",
    }),

  /** Revoke a share by a representative grant-row id. A 404 means the share
   *  is already gone (its group or role was deleted, or another tab revoked
   *  it), so every share list refetches and the dead row leaves (#845). */
  revoke: () =>
    useAuthMutation<{ id: string }, { id: string }>({
      url: (v) => `/api/grants/${encodeURIComponent(v.id)}`,
      method: "DELETE",
      body: () => undefined,
      onPermissionDenied: { invalidate: () => [queryKeys.grants.root] },
    }),
};
