/**
 * Maps a failed call on an org's own provider account to a fixed cause
 * (#1181). Settings shows the cause's copy, never the provider's text, which
 * can echo request details. Shared by the save-time test and live calls.
 */

import { APICallError, RetryError } from "ai";

import type { AiCredentialRejection } from "@portalai/core/contracts";

const BILLING =
  /credit balance|insufficient_quota|billing|payment required|exceeded your current quota|quota exceeded/i;

/** A 403 that refuses one model, not the key: Bedrock's AccessDeniedException
 *  for a model the account hasn't enabled, OpenAI's "not allowed to sample
 *  from this model", Vertex's model not enabled for the project. */
const MODEL_ACCESS =
  /access to (the |this )?model|model access|not allowed to (sample from|use|access|invoke) (the |this )?model|model\b[^.]*\bnot (enabled|allowlisted|available)/i;

function unwrap(err: unknown): unknown {
  return RetryError.isInstance(err) ? err.lastError : err;
}

/** Whether a provider error says the account is out of credit or quota. */
export function isBillingFailure(err: unknown): boolean {
  const inner = unwrap(err);
  if (!APICallError.isInstance(inner)) return false;
  if (inner.statusCode === 402) return true;
  return BILLING.test(inner.responseBody ?? "");
}

/**
 * The cause for a failure, or null when it isn't about the account (a bad
 * output, a cancelled call), which a live call classifies as usual.
 */
export function credentialCause(err: unknown): AiCredentialRejection | null {
  const inner = unwrap(err);
  const name = (inner as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "unreachable";
  // Bedrock's signer had no usable keys.
  if (name === "CredentialsProviderError") return "invalid_key";
  if (APICallError.isInstance(inner)) {
    if (isBillingFailure(inner)) return "out_of_credit";
    const status = inner.statusCode;
    // A 403 about one model leaves the key good for the others; only an
    // auth failure is the key's, which pauses every feature on the account.
    if (
      status === 403 &&
      MODEL_ACCESS.test(`${inner.message} ${inner.responseBody ?? ""}`)
    ) {
      return "no_model_access";
    }
    if (status === 401 || status === 403) return "invalid_key";
    if (status === 404) return "no_model_access";
    if (status === 429) return "rate_limited";
    // Anything else the provider answered: its service, or a request it
    // wouldn't take for a reason we can't name.
    return "unreachable";
  }
  // A fetch that never got an answer: DNS, TLS, a refused connection.
  if (inner instanceof TypeError) return "unreachable";
  return null;
}
