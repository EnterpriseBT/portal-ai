import { AiCallError } from "../services/ai.service.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";

/**
 * The parser's input errors: `interpret()` throws these, prefixed with their
 * code, when the request can't be interpreted (`detect-regions.ts`). They
 * explain what to change, so they are the caller's to read.
 */
const INPUT_ERROR = /^(UNSUPPORTED_LAYOUT_SHAPE|UNKNOWN_SHEET): /;

/** The model call's failure behind `err`, however deep its cause chain. */
function aiCallErrorIn(err: unknown): AiCallError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current instanceof AiCallError) return current;
    current = current.cause;
  }
  return undefined;
}

/**
 * #687: an interpret failure as an `ApiError`. A parser input error answers
 * 400 with its explanation. A failed model call answers 502 with its fixed
 * copy (#1176, adversarial F2), as the transform suggester does: the user
 * learns whether to retry or to contact an administrator, and no provider
 * text is in it. Anything else (a bug) is a 500, whose message the response
 * scrubs and the log keeps.
 */
export function interpretFailure(err: unknown): ApiError {
  const aiError = aiCallErrorIn(err);
  if (aiError) {
    return new ApiError(
      502,
      ApiCode.LAYOUT_PLAN_INTERPRET_FAILED,
      aiError.message
    );
  }
  const message = err instanceof Error ? err.message : "Interpret failed";
  return new ApiError(
    INPUT_ERROR.test(message) ? 400 : 500,
    ApiCode.LAYOUT_PLAN_INTERPRET_FAILED,
    message
  );
}
