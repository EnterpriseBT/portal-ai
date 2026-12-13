import type { QueryKey } from "@tanstack/react-query";

import type {
  AiCredentialCreateBody,
  AiCredentialReplaceBody,
  AiCredentialResponsePayload,
  AiCredentialsListResponsePayload,
} from "@portalai/core/contracts";

import {
  LONG_WRITE_TIMEOUT_MS,
  useAuthMutation,
  useAuthQuery,
} from "../utils/api.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

const URL = "/api/organization/ai-credentials";
const byId = (id: string) => `${URL}/${encodeURIComponent(id)}`;

/**
 * What a credential write refreshes (#1181): the credentials, the AI model
 * settings (a credential's name, status and the roles on it show there, and
 * `orgChoices` follow the saved providers) and the activity log. A caller
 * passes it as the call's `invalidate`, so the refresh still runs if the
 * user leaves mid-save (#970).
 */
export const aiCredentialSaveKeys = (): QueryKey[] => [
  queryKeys.aiCredentials.root,
  queryKeys.aiModels.root,
  queryKeys.auditLog.root,
];

/** A refusal means the caller's access or the credential changed under
 *  them: re-read both, and the caller's capabilities. */
const onPermissionDenied = {
  invalidate: () => [
    queryKeys.aiCredentials.root,
    queryKeys.aiModels.root,
    queryKeys.organizations.current(),
  ],
};

export const aiCredentials = {
  /** The org's saved provider accounts, masked, with the providers it may
   *  add and whether its plan includes them. Needs `ai_credential.manage`. */
  list: (options?: QueryOptions<AiCredentialsListResponsePayload>) =>
    useAuthQuery<AiCredentialsListResponsePayload>(
      queryKeys.aiCredentials.list(),
      URL,
      undefined,
      options
    ),
  /** Save a provider account. The API tests the key with the provider
   *  before keeping it, so this can take a while. */
  create: () =>
    useAuthMutation<AiCredentialResponsePayload, AiCredentialCreateBody>({
      url: URL,
      timeoutMs: LONG_WRITE_TIMEOUT_MS,
    }),
  /** Replace a provider account's key. The new key is tested, and so is
   *  each feature already on the account, before anything is saved. */
  replace: () =>
    useAuthMutation<
      AiCredentialResponsePayload,
      { id: string; body: AiCredentialReplaceBody }
    >({
      method: "PUT",
      url: ({ id }) => byId(id),
      body: ({ body }) => body,
      timeoutMs: LONG_WRITE_TIMEOUT_MS,
      onPermissionDenied,
    }),
  /** Delete a provider account. Refused while a feature runs on it. */
  remove: () =>
    useAuthMutation<void, { id: string }>({
      method: "DELETE",
      url: ({ id }) => byId(id),
      body: () => undefined,
      onPermissionDenied,
    }),
};
