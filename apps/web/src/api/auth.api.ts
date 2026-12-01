import type {
  AcknowledgeReleaseNotesBody,
  AcknowledgeReleaseNotesResponse,
  Auth0UserProfileGetResponse,
  ReleaseNotesStateResponse,
  SsoDiscoveryRequestBody,
  SsoDiscoveryResponse,
} from "@portalai/core/contracts";
import {
  useAuthMutation,
  useAuthQuery,
  usePublicMutation,
} from "../utils/api.util";
import { useAuth } from "../providers/Auth.provider";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

// The `sdk.auth` facade is provider-agnostic: it delegates to the `useAuth()`
// seam (#607), which normalizes Auth0 (SaaS) or a generic OIDC client
// (residency). Consumers of `sdk.auth.*` are unchanged by the provider swap.
export const auth = {
  session: () => useAuth().session,

  login: () => useAuth().login,

  logout: () => ({ logout: useAuth().logout }),

  profile: (options?: QueryOptions<Auth0UserProfileGetResponse>) =>
    useAuthQuery<Auth0UserProfileGetResponse>(
      queryKeys.auth.profile(),
      "/api/profile",
      undefined,
      options
    ),

  /** #1128: what the release notice compares against. Read from the
   *  caller's user row only, so mounting it on every page costs no Auth0
   *  `/userinfo` call (the profile above makes one per request). */
  releaseNotes: (options?: QueryOptions<ReleaseNotesStateResponse>) =>
    useAuthQuery<ReleaseNotesStateResponse>(
      queryKeys.auth.releaseNotes(),
      "/api/profile/release-notes",
      undefined,
      options
    ),

  /** #1128: the caller has seen the release notes up to `version`. The mark
   *  only rises; the response carries the stored one. */
  acknowledgeReleaseNotes: () =>
    useAuthMutation<
      AcknowledgeReleaseNotesResponse,
      AcknowledgeReleaseNotesBody
    >({
      url: "/api/profile/release-notes-seen",
      method: "PUT",
    }),

  /** #916: which enterprise connection a work email signs in through, for
   *  "Sign in with SSO". Anonymous: the caller is signed out. */
  ssoDiscovery: () =>
    usePublicMutation<SsoDiscoveryResponse, SsoDiscoveryRequestBody>({
      url: "/api/public/sso-discovery",
    }),
};
