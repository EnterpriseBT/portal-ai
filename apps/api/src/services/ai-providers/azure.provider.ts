/**
 * The `azure` connection type (#1176): Azure OpenAI, by resource name or
 * base URL. A catalog entry's `model` is the deployment name. Options and
 * caching as OpenAI's.
 */
import { createAzure } from "@ai-sdk/azure";

import type { AiConnection } from "../../config/ai-catalog.config.js";
import { openAiFamilyMapper } from "./openai.provider.js";
import type { ProviderAdapter } from "./types.js";

type AzureConnection = Extract<AiConnection, { type: "azure" }>;

export const azureAdapter: ProviderAdapter<AzureConnection> = {
  build(connection, options) {
    const provider = createAzure({
      apiKey: options.env[connection.apiKeyEnv],
      ...(connection.resourceName
        ? { resourceName: connection.resourceName }
        : {}),
      ...(connection.baseURL ? { baseURL: connection.baseURL } : {}),
      ...(connection.apiVersion ? { apiVersion: connection.apiVersion } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    return (model) => provider(model);
  },
  mapper: openAiFamilyMapper("azure", "azure"),
};
