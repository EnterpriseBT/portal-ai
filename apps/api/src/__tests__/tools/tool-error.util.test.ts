/**
 * #1161: what a tool returns for an error it caught. A 4xx refusal keeps its
 * message and code, so the agent can relay it; anything else is the server's
 * failure, logged here and answered generically, so its text (a raw SQL
 * statement, in the bug that found this) never reaches the model or the
 * stored conversation (#687's rule for clients).
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { z } from "zod";

import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";

const logError = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    error: logError,
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { toolFailure, bulkPreflightEnvelope, refusalEnvelope } =
  await import("../../tools/tool-error.util.js");

const opts = {
  tool: "entity_record_create",
  fallback: "Failed to create records",
};

describe("toolFailure (#1161)", () => {
  beforeEach(() => {
    logError.mockReset();
  });

  it("passes a 4xx refusal through with its message and code, unlogged", () => {
    const err = new ApiError(404, ApiCode.POLICY_NOT_FOUND, "policy not found");
    expect(toolFailure(err, opts)).toEqual({
      error: "policy not found",
      code: ApiCode.POLICY_NOT_FOUND,
    });
    expect(logError).not.toHaveBeenCalled();
  });

  it("answers a 5xx with the fallback and TOOL_EXECUTION_FAILED, and logs it", () => {
    const err = new ApiError(
      500,
      ApiCode.SEAT_LIMIT_EXCEEDED,
      "Unable to resolve the organization's seat entitlement"
    );
    expect(toolFailure(err, opts)).toEqual({
      error: "Failed to create records",
      code: ApiCode.TOOL_EXECUTION_FAILED,
    });
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ err, tool: "entity_record_create" }),
      expect.any(String)
    );
  });

  it("never returns an unexpected error's text, and logs the original", () => {
    const err = new Error(
      'Failed query: insert into "user_group" ("id", "created") values ($1, $2) returning "id"'
    );
    const result = toolFailure(err, opts);
    expect(result).toEqual({
      error: "Failed to create records",
      code: ApiCode.TOOL_EXECUTION_FAILED,
    });
    expect(JSON.stringify(result)).not.toContain("insert into");
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      expect.any(String)
    );
  });

  it("relays a validation error's first issue as TOOL_INPUT_INVALID", () => {
    const parsed = z.object({ name: z.string() }).safeParse({ name: 1 });
    expect(parsed.success).toBe(false);
    const result = toolFailure(parsed.error, opts);
    expect(result.code).toBe(ApiCode.TOOL_INPUT_INVALID);
    expect(result.error).toBe(parsed.error!.issues[0].message);
    expect(logError).not.toHaveBeenCalled();
  });

  it("answers a thrown non-Error with the fallback", () => {
    expect(toolFailure("boom", opts)).toEqual({
      error: "Failed to create records",
      code: ApiCode.TOOL_EXECUTION_FAILED,
    });
  });
});

describe("bulkPreflightEnvelope (#1161)", () => {
  const bulk = {
    tool: "transform_entity_records",
    fallback: "The bulk transform couldn't start.",
  };
  beforeEach(() => {
    logError.mockReset();
  });

  it("keeps a 4xx refusal's whole envelope, details included", () => {
    const err = new ApiError(
      400,
      ApiCode.BULK_JOB_EXPRESSION_INVALID,
      "The SQL expression failed validation against the source.",
      {
        recommendation: "Fix the expression.",
        details: { pgError: 'column "x" does not exist' },
      }
    );
    expect(bulkPreflightEnvelope(err, bulk)).toEqual({
      success: false,
      message: "The SQL expression failed validation against the source.",
      code: ApiCode.BULK_JOB_EXPRESSION_INVALID,
      recommendation: "Fix the expression.",
      details: { pgError: 'column "x" does not exist' },
    });
  });

  it("answers anything else with the fallback and BULK_JOB_PREFLIGHT_FAILED, never its text", () => {
    for (const err of [
      new Error('Failed query: insert into "jobs" values ($1)'),
      new ApiError(500, ApiCode.TOOL_EXECUTION_FAILED, "pool exhausted"),
    ]) {
      const env = bulkPreflightEnvelope(err, bulk);
      expect(env).toEqual({
        success: false,
        message: "The bulk transform couldn't start.",
        code: "BULK_JOB_PREFLIGHT_FAILED",
      });
    }
    expect(logError).toHaveBeenCalledTimes(2);
  });
});

// #1426: the envelope a tool returns for a refusal it caught, which
// sql_query uses directly and bulkPreflightEnvelope wraps.
describe("refusalEnvelope (#1426)", () => {
  it("keeps a 4xx's message, code, recommendation and details", () => {
    const err = new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "function not allowed: foo",
      {
        recommendation: "Use a listed function.",
        details: { reason: "unknown_function" },
      }
    );
    expect(refusalEnvelope(err)).toEqual({
      success: false,
      message: "function not allowed: foo",
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
      recommendation: "Use a listed function.",
      details: { reason: "unknown_function" },
    });
  });

  it("omits a recommendation and details the error doesn't carry", () => {
    expect(
      refusalEnvelope(new ApiError(409, ApiCode.SQL_QUERY_JOB_CANCELLED, "x"))
    ).toEqual({
      success: false,
      message: "x",
      code: ApiCode.SQL_QUERY_JOB_CANCELLED,
    });
  });

  it.each([
    ["a 5xx", new ApiError(500, ApiCode.TOOL_EXECUTION_FAILED, "SELECT …")],
    ["a plain Error", new Error("boom")],
    ["a ZodError", z.string().safeParse(1).error],
    ["a non-Error value", "boom"],
  ])("returns null for %s", (_label, err) => {
    expect(refusalEnvelope(err)).toBeNull();
  });
});
