/**
 * #1349: a number cell binds as text and casts to numeric on the server, so
 * no digit of a decimal string passes through a JS float.
 */

import { describe, it, expect } from "@jest/globals";

import { PgDialect } from "drizzle-orm/pg-core";

import { wideValueExpr } from "../../../db/repositories/wide-table.repository.js";

const render = (value: unknown) =>
  new PgDialect().sqlToQuery(
    wideValueExpr({ c_amount: value }, "c_amount", "numeric")
  );

describe("wideValueExpr numeric (#1349)", () => {
  it("binds a decimal string as text cast to numeric, every digit kept", () => {
    const q = render("12345678901234567890.123456789012");
    expect(q.sql).toBe("$1::numeric");
    expect(q.params).toEqual(["12345678901234567890.123456789012"]);
  });

  it("reads a JS number from older stored data by its shortest decimal", () => {
    expect(render(0.1).params).toEqual(["0.1"]);
    expect(render(1234).params).toEqual(["1234"]);
  });

  it("writes NULL for a missing or null value", () => {
    expect(render(null).sql).toBe("NULL::numeric");
    expect(render(undefined).sql).toBe("NULL::numeric");
  });
});
