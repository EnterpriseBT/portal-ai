/**
 * #1370: the SQL allowlist is derived from core's FUNCTION_LIBRARY. These
 * pin the derivation to the names allowed before it, and keep every name in
 * the library callable past the gate's regex deny-lists.
 */
import { describe, it, expect } from "@jest/globals";

import { FUNCTION_LIBRARY, isLibraryFunction } from "@portalai/core/registries";

import {
  POSTGIS_ALLOWED_FUNCTIONS,
  PORTAL_SQL_ALLOWED_FUNCTIONS,
} from "../../services/portal-sql-parse.util.js";
import {
  reservedVerbIn,
  SIDE_EFFECT_FUNCTIONS,
} from "../../services/portal-sql-validation.util.js";
import {
  ALLOWED_FUNCTIONS_PRE_1370,
  POSTGIS_FUNCTIONS_PRE_1370,
} from "./fixtures/allowed-functions-pre-1370.js";

const sorted = (s: Iterable<string>) => [...s].sort();

/** Names the regex deny-lists block today; slice 6 of #1370 lets a call
 *  through when the word is followed by "(". */
describe("SQL allowlist derived from FUNCTION_LIBRARY (#1370)", () => {
  it("allows the functions allowed before, plus exactly what the platform installs", () => {
    const installed = FUNCTION_LIBRARY.filter(
      (f) =>
        f.implementation === "platform" &&
        !ALLOWED_FUNCTIONS_PRE_1370.includes(f.sqlName)
    ).map((f) => f.sqlName);
    expect(sorted(PORTAL_SQL_ALLOWED_FUNCTIONS)).toEqual(
      sorted([...ALLOWED_FUNCTIONS_PRE_1370, ...installed])
    );
    expect(sorted(POSTGIS_ALLOWED_FUNCTIONS)).toEqual(
      sorted(POSTGIS_FUNCTIONS_PRE_1370)
    );
  });

  it("allows every library function by the name its call parses as", () => {
    for (const f of FUNCTION_LIBRARY.filter(isLibraryFunction)) {
      if (f.construct) continue;
      const parsed = f.parsedAs ?? f.sqlName;
      expect(PORTAL_SQL_ALLOWED_FUNCTIONS.has(parsed)).toBe(true);
    }
  });

  it("keeps constructs off the allowlist: the parser never reports them", () => {
    expect(PORTAL_SQL_ALLOWED_FUNCTIONS.has("coalesce")).toBe(false);
  });

  // #1370: a verb that is a function's name (REPLACE) passes when called.
  it("names no function the regex deny-lists would block as a call", () => {
    const blocked = FUNCTION_LIBRARY.map((f) => f.sqlName).filter(
      (n) =>
        reservedVerbIn(`SELECT ${n}(x)`) !== null ||
        SIDE_EFFECT_FUNCTIONS.test(n)
    );
    expect(blocked).toEqual([]);
  });
});
