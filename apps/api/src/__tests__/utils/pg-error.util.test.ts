import { describe, it, expect } from "@jest/globals";

import {
  isPgUniqueViolation,
  unwrapPgError,
} from "../../utils/pg-error.util.js";

describe("unwrapPgError (#449)", () => {
  it("reads code + message from a Drizzle-wrapped error (.cause)", () => {
    // DrizzleQueryError: own message is the formatted query, real pg error on cause.
    const wrapped = {
      message: "Failed query: SELECT ...",
      cause: {
        code: "57014",
        message: "canceling statement due to statement timeout",
      },
    };
    expect(unwrapPgError(wrapped)).toEqual({
      code: "57014",
      message: "canceling statement due to statement timeout",
    });
  });

  it("reads code from a raw (unwrapped) pg error", () => {
    expect(
      unwrapPgError({ code: "42P01", message: 'relation "x" missing' })
    ).toEqual({ code: "42P01", message: 'relation "x" missing' });
  });

  it("returns undefined code when there is none", () => {
    expect(unwrapPgError(new Error("boom")).code).toBeUndefined();
    expect(unwrapPgError(undefined).code).toBeUndefined();
    expect(unwrapPgError(null).code).toBeUndefined();
  });
});

describe("isPgUniqueViolation (#1484)", () => {
  const INDEX = "column_definitions_org_key_unique";
  const message = `duplicate key value violates unique constraint "${INDEX}"`;

  it("matches a raw 23505 on the named constraint", () => {
    expect(
      isPgUniqueViolation(
        { code: "23505", constraint_name: INDEX, message },
        INDEX
      )
    ).toBe(true);
  });

  it("matches a Drizzle-wrapped 23505, by constraint_name or by message", () => {
    const wrap = (cause: object) => ({ message: "Failed query: …", cause });
    expect(
      isPgUniqueViolation(
        wrap({ code: "23505", constraint_name: INDEX }),
        INDEX
      )
    ).toBe(true);
    expect(isPgUniqueViolation(wrap({ code: "23505", message }), INDEX)).toBe(
      true
    );
  });

  it("does not match another constraint", () => {
    expect(
      isPgUniqueViolation(
        { code: "23505", constraint_name: "other_unique", message: "other" },
        INDEX
      )
    ).toBe(false);
  });

  it("does not match another code, or a non-pg error", () => {
    expect(
      isPgUniqueViolation(
        { code: "23503", constraint_name: INDEX, message },
        INDEX
      )
    ).toBe(false);
    expect(isPgUniqueViolation(new Error(message), INDEX)).toBe(false);
    expect(isPgUniqueViolation(undefined, INDEX)).toBe(false);
  });
});
