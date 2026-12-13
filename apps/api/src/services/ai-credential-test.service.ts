/**
 * The save-time checks on an org's provider credential (#1181).
 *
 * - `testKey`: one tiny call on the provider's first catalog model, before
 *   a credential is saved or replaced. A key that can't make it is never
 *   stored.
 * - `testRole`: before a role moves onto a credential, the role's capability
 *   floor (#1176) and one tiny call on that role's model, since an account
 *   can hold a key yet lack access to one model.
 *
 * Neither is billed (`ai.usage`); both log `event: "ai.credential_test"`.
 * A failure throws `AiCredentialTestError` with a fixed cause, the provider's
 * error kept as its `cause` with every secret scrubbed.
 */
import { generateText, type LanguageModel } from "ai";

import type { AiCredentialRejection } from "@portalai/core/contracts";
import type { AiConnectionType, AiModelRole } from "@portalai/core/registries";

import {
  checkCapabilityFloor,
  getAiConfig,
  orgEntriesForProvider,
  type AiCatalogEntry,
} from "../config/ai-catalog.config.js";
import type {
  AiCredentialSecrets,
  AiCredentialSettings,
} from "../utils/ai-credential-fields.util.js";
import { credentialCause } from "../utils/ai-credential-cause.util.js";
import { createLogger } from "../utils/logger.util.js";
import { redactSecrets, secretValues } from "../utils/secret-redaction.util.js";
import {
  OrgClientCache,
  type LoadedCredential,
} from "./ai-providers/org-client-cache.js";

const logger = createLogger({ module: "ai-credential-test" });

/** OpenAI's Responses API refuses an output cap below 16 tokens. */
export const CREDENTIAL_TEST_MAX_OUTPUT_TOKENS = 16;
export const CREDENTIAL_TEST_TIMEOUT_MS = 15_000;

/** A credential test that failed, with its fixed cause. The message is
 *  fixed; `cause` is the scrubbed provider error, for logs. */
export class AiCredentialTestError extends Error {
  override readonly name = "AiCredentialTestError" as const;
  constructor(
    readonly rejection: AiCredentialRejection,
    options?: ErrorOptions
  ) {
    super(`The credential test failed (${rejection}).`, options);
  }
}

interface TestOptions {
  /** Tests: a shorter timeout. */
  timeoutMs?: number;
}

async function tinyCall(
  model: LanguageModel,
  secrets: AiCredentialSecrets,
  context: Record<string, unknown>,
  { timeoutMs = CREDENTIAL_TEST_TIMEOUT_MS }: TestOptions
): Promise<void> {
  const started = Date.now();
  try {
    await generateText({
      model,
      prompt: "ok",
      maxOutputTokens: CREDENTIAL_TEST_MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    logger.info(
      {
        event: "ai.credential_test",
        ...context,
        outcome: "ok",
        ms: Date.now() - started,
      },
      "Credential test passed"
    );
  } catch (err) {
    const scrubbed = redactSecrets(err, secretValues(secrets));
    const rejection = credentialCause(scrubbed) ?? "unreachable";
    logger.info(
      {
        event: "ai.credential_test",
        ...context,
        outcome: "failed",
        rejection,
        status: (scrubbed as { statusCode?: unknown })?.statusCode,
        ms: Date.now() - started,
      },
      "Credential test failed"
    );
    throw new AiCredentialTestError(rejection, { cause: scrubbed });
  }
}

/** The most models one key test tries, so a save stays bounded on a large
 *  catalog. */
const MAX_KEY_TEST_MODELS = 5;

export class AiCredentialTestService {
  /** Whether `secrets` can call the provider at all. */
  static async testKey(
    organizationId: string,
    provider: AiConnectionType,
    settings: AiCredentialSettings,
    secrets: AiCredentialSecrets,
    options: TestOptions = {}
  ): Promise<void> {
    const config = getAiConfig();
    // Catalog order (an install lists cheaper models first), current models
    // before deprecated ones. Bedrock and Azure grant access per model, so a
    // key refused by one model is tried on the next; a key-level failure
    // (a bad key, no credit, unreachable) ends the test at once.
    const entries = orgEntriesForProvider(provider, Date.now(), config)
      .map((entry, i) => ({ entry, i }))
      .sort(
        (a, b) =>
          Number(!!a.entry.deprecated) - Number(!!b.entry.deprecated) ||
          a.i - b.i
      )
      .slice(0, MAX_KEY_TEST_MODELS)
      .map(({ entry }) => entry);
    if (entries.length === 0) {
      throw new AiCredentialTestError("no_model_access");
    }
    const credential: LoadedCredential = {
      id: "unsaved",
      version: 0,
      name: "unsaved",
      provider,
      ...settings,
      secrets,
    };
    let refused: AiCredentialTestError | undefined;
    for (const entry of entries) {
      try {
        await tinyCall(
          OrgClientCache.uncachedLanguageModel(entry, credential, config),
          secrets,
          { organizationId, provider, modelId: entry.id, check: "key" },
          options
        );
        return;
      } catch (err) {
        if (
          err instanceof AiCredentialTestError &&
          err.rejection === "no_model_access"
        ) {
          refused = err;
          continue;
        }
        throw err;
      }
    }
    throw refused!;
  }

  /** Whether `role` can run `entry` on the credential. */
  static async testRole(
    organizationId: string,
    role: AiModelRole,
    entry: AiCatalogEntry,
    credential: LoadedCredential,
    options: TestOptions = {}
  ): Promise<void> {
    if (
      !entry.roles.includes(role) ||
      checkCapabilityFloor(entry, role).length > 0
    ) {
      throw new AiCredentialTestError("below_capability_floor");
    }
    await tinyCall(
      OrgClientCache.uncachedLanguageModel(entry, credential),
      credential.secrets,
      {
        organizationId,
        credentialId: credential.id,
        provider: credential.provider,
        role,
        modelId: entry.id,
        check: "role",
      },
      options
    );
  }
}
