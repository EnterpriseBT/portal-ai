import { ZodError } from "zod";

import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "tool-error" });

/** What a tool returns for an error it caught, so the agent can relay it. */
export interface ToolFailure {
  error: string;
  code: string;
}

/**
 * #1161: the one way a tool turns an error it caught into a tool result.
 *
 * - **A 4xx `ApiError`** is a refusal written for the caller (a job lock, a
 *   not-found, a duplicate): its message and code pass through, so the agent
 *   can explain it.
 * - **A `ZodError`** relays its first issue as `TOOL_INPUT_INVALID`.
 * - **Anything else** (a 5xx, a database error, a non-`Error` value) is the
 *   server's failure. It is logged here and answered with `opts.fallback` and
 *   `TOOL_EXECUTION_FAILED`, the code `handleToolError` stores for a thrown
 *   tool error. Its text never reaches the model or the stored conversation:
 *   it can be a raw SQL statement (#687's rule for clients).
 *
 * A 403 meant for the permission gate is re-thrown by the caller before it
 * gets here. `tool-error-text.guard.test.ts` fails a tool that reads a caught
 * error's `.message` instead of calling this.
 */
export function toolFailure(
  err: unknown,
  opts: { tool: string; fallback: string }
): ToolFailure {
  if (err instanceof ApiError && err.status !== undefined && err.status < 500) {
    return { error: err.message, code: err.code };
  }
  if (err instanceof ZodError) {
    return {
      error: err.issues[0]?.message ?? "Invalid input",
      code: ApiCode.TOOL_INPUT_INVALID,
    };
  }
  logger.error({ err, tool: opts.tool }, "tool failed");
  return { error: opts.fallback, code: ApiCode.TOOL_EXECUTION_FAILED };
}

/** The code both bulk tools answer a non-4xx pre-flight failure with. */
export const BULK_PREFLIGHT_FAILED = "BULK_JOB_PREFLIGHT_FAILED";

/**
 * #1161: the envelope a bulk tool (`transform_entity_records`,
 * `bulk_geocode_records`) returns when its pre-flight fails. A 4xx refusal
 * keeps its whole envelope: message, code, recommendation and details (the
 * transform's `details.pgError` on the agent's own SQL expression rides
 * here). Anything else goes through `toolFailure`, so its text is logged,
 * not returned, and both tools answer it with one code.
 */
export function bulkPreflightEnvelope(
  err: unknown,
  opts: { tool: string; fallback: string }
): Record<string, unknown> {
  if (err instanceof ApiError && err.status !== undefined && err.status < 500) {
    return {
      success: false,
      message: err.message,
      code: err.code,
      ...(err.recommendation ? { recommendation: err.recommendation } : {}),
      ...(err.details ? { details: err.details } : {}),
    };
  }
  const failure = toolFailure(err, opts);
  return {
    success: false,
    message: failure.error,
    code:
      failure.code === ApiCode.TOOL_INPUT_INVALID
        ? failure.code
        : BULK_PREFLIGHT_FAILED,
  };
}
