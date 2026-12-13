import { describe, expect, it } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import {
  AI_CALL_ERROR_MESSAGES,
  AiCallError,
} from "../../services/ai.service.js";
import { LlmResponseError } from "../../services/spreadsheet-parsing-llm.service.js";
import { interpretFailure } from "../../utils/interpret-error.util.js";

describe("interpretFailure", () => {
  it("answers a parser input error with 400 and its explanation", () => {
    const err = interpretFailure(new Error('UNKNOWN_SHEET: sheet "Nope"'));
    expect(err.status).toBe(400);
    expect(err.message).toBe('UNKNOWN_SHEET: sheet "Nope"');
  });

  it.each(["auth", "timeout", "unavailable", "provider_error"] as const)(
    "answers a failed model call (%s) with 502 and its fixed copy",
    (kind) => {
      const err = interpretFailure(
        new AiCallError("spreadsheet_interpret", kind, {
          cause: new Error("Incorrect API key provided: sk-SECRET"),
        })
      );
      expect(err.status).toBe(502);
      expect(err.code).toBe(ApiCode.LAYOUT_PLAN_INTERPRET_FAILED);
      expect(err.message).toBe(AI_CALL_ERROR_MESSAGES[kind]);
      expect(err.message).not.toContain("sk-SECRET");
    }
  );

  it("finds the model call under the parser's wrapping (an unusable response)", () => {
    const err = interpretFailure(
      new Error("interpret failed", {
        cause: new LlmResponseError(
          "classify",
          AI_CALL_ERROR_MESSAGES.invalid_output,
          { cause: new AiCallError("spreadsheet_interpret", "invalid_output") }
        ),
      })
    );
    expect(err.status).toBe(502);
    expect(err.message).toBe(AI_CALL_ERROR_MESSAGES.invalid_output);
  });

  it("keeps any other failure a 500", () => {
    expect(interpretFailure(new Error("socket hang up")).status).toBe(500);
  });
});
