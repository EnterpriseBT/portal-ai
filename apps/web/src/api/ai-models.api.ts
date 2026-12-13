import type { QueryKey } from "@tanstack/react-query";

import type {
  OrganizationAiModelsGetResponsePayload,
  OrganizationAiModelsPatchRequestBody,
  OrganizationAiModelsPatchResponsePayload,
} from "@portalai/core/contracts";

import { useAuthQuery, useAuthMutation } from "../utils/api.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

const URL = "/api/organization/ai-models";

/**
 * What a save refreshes (#1179): the settings themselves and the provider
 * accounts that list them. A caller passes it
 * as the call's `invalidate` (`mutate(body, { invalidate: aiModelSaveKeys()
 * })`), so the refresh still runs if the user leaves mid-save (#970).
 */
export const aiModelSaveKeys = (): QueryKey[] => [
  queryKeys.aiModels.root,
  // Each provider account lists the features on it (#1181), so moving a
  // feature changes the account list too: Remove reads it.
  queryKeys.aiCredentials.root,
  // A save records `ai_model.update` entries in the activity log.
  queryKeys.auditLog.root,
];

export const aiModels = {
  /** Which model each AI feature runs on, its default and what the plan
   *  offers (#1179). Any member may read it. */
  get: (options?: QueryOptions<OrganizationAiModelsGetResponsePayload>) =>
    useAuthQuery<OrganizationAiModelsGetResponsePayload>(
      queryKeys.aiModels.get(),
      URL,
      undefined,
      options
    ),
  /** Save one or more features' models; `null` returns a feature to its
   *  default. Needs `ai_model.write`. The variables are the request body. A
   *  refusal refetches the settings and the caller's capabilities, so the
   *  affordances re-render from what the server now says. */
  update: () =>
    useAuthMutation<
      OrganizationAiModelsPatchResponsePayload,
      OrganizationAiModelsPatchRequestBody
    >({
      url: URL,
      method: "PATCH",
      onPermissionDenied: {
        invalidate: () => [
          queryKeys.aiModels.root,
          queryKeys.organizations.current(),
        ],
      },
    }),
};
