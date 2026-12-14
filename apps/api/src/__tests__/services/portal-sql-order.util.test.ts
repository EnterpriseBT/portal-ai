import { describe, it, expect } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import {
  decodeHandleCursor,
  encodeHandleCursor,
  handleOrderFingerprint,
  isScalarKeyType,
  keysetAfterSql,
  orderBySql,
  resolveHandleOrder,
  resolveOrderKeys,
  type HandleOrder,
} from "../../services/portal-sql-order.util.js";

const COLS = ["_record_id", "name", "amount", "created"];

describe("resolveOrderKeys (#1267)", () => {
  it("returns [] when there is no ORDER BY", () => {
    expect(resolveOrderKeys("SELECT name FROM t", COLS)).toEqual([]);
  });

  it("reads an output column by name, ascending, nulls last by default", () => {
    expect(resolveOrderKeys("SELECT name FROM t ORDER BY name", COLS)).toEqual([
      { column: "name", direction: "asc", nulls: "last" },
    ]);
  });

  it("defaults DESC to nulls first", () => {
    expect(
      resolveOrderKeys("SELECT amount FROM t ORDER BY amount DESC", COLS)
    ).toEqual([{ column: "amount", direction: "desc", nulls: "first" }]);
  });

  it("keeps an explicit NULLS FIRST / LAST", () => {
    expect(
      resolveOrderKeys(
        "SELECT * FROM t ORDER BY amount DESC NULLS LAST, name ASC NULLS FIRST",
        COLS
      )
    ).toEqual([
      { column: "amount", direction: "desc", nulls: "last" },
      { column: "name", direction: "asc", nulls: "first" },
    ]);
  });

  it("reads a position as that output column", () => {
    expect(
      resolveOrderKeys("SELECT * FROM t ORDER BY 3 DESC, 2", COLS)
    ).toEqual([
      { column: "amount", direction: "desc", nulls: "first" },
      { column: "name", direction: "asc", nulls: "last" },
    ]);
  });

  it.each([
    ["an expression", "SELECT * FROM t ORDER BY amount * 2"],
    ["a function call", "SELECT * FROM t ORDER BY lower(name)"],
    ["a qualified column", "SELECT * FROM t ORDER BY t.name"],
    ["a column the result doesn't project", "SELECT * FROM t ORDER BY other"],
    ["a position past the projection", "SELECT * FROM t ORDER BY 9"],
    ["a top-level LIMIT", "SELECT * FROM t ORDER BY name LIMIT 10"],
    ["a top-level OFFSET", "SELECT * FROM t ORDER BY name OFFSET 10"],
    ["a top-level aggregate", "SELECT count(*) AS name FROM t"],
    ["a USING operator", "SELECT * FROM t ORDER BY name USING >"],
  ])("returns null for %s", (_label, sql) => {
    expect(resolveOrderKeys(sql, COLS)).toBeNull();
  });

  it("returns null when an ordered name appears twice in the result", () => {
    expect(
      resolveOrderKeys("SELECT name FROM t ORDER BY name", ["name", "name"])
    ).toBeNull();
  });
});

const ORDER: HandleOrder = {
  keys: [{ column: "amount", direction: "asc", nulls: "last" }],
  tiebreaker: "_record_id",
};

describe("orderBySql (#1267)", () => {
  it("spells every key's direction and nulls, then the tiebreaker", () => {
    expect(
      orderBySql({
        keys: [
          { column: "amount", direction: "desc", nulls: "first" },
          { column: "name", direction: "asc", nulls: "last" },
        ],
        tiebreaker: "_record_id",
      })
    ).toBe(
      `"amount" DESC NULLS FIRST, "name" ASC NULLS LAST, "_record_id" ASC`
    );
  });
});

// Postgres type oids, as postgres-js reports a result's columns.
const OID = {
  text: 25,
  numeric: 1700,
  int4: 23,
  timestamptz: 1184,
  timestamp: 1114,
  jsonb: 3802,
  geometry: 99999,
};
const typed = (pairs: Array<[string, number]>) =>
  pairs.map(([name, type]) => ({ name, type }));
const VIEW = typed([
  ["_record_id", OID.text],
  ["name", OID.text],
  ["amount", OID.numeric],
  ["created", OID.timestamptz],
  ["meta", OID.jsonb],
]);

describe("resolveHandleOrder (#1267 review)", () => {
  it("totally orders one view's rows by its keys, then _record_id", () => {
    expect(
      resolveHandleOrder('SELECT * FROM "v" ORDER BY amount DESC', VIEW)
    ).toEqual({
      keys: [{ column: "amount", direction: "desc", nulls: "first" }],
      tiebreaker: "_record_id",
    });
    expect(
      resolveHandleOrder('SELECT * FROM "v" WHERE amount > 5', VIEW)
    ).toEqual({ keys: [], tiebreaker: "_record_id" });
  });

  it("orders by a timestamp key as it is, at full precision", () => {
    expect(
      resolveHandleOrder('SELECT * FROM "v" ORDER BY created', VIEW)?.keys
    ).toEqual([{ column: "created", direction: "asc", nulls: "last" }]);
  });

  it("has no order on a key a cursor can't carry", () => {
    expect(
      resolveHandleOrder('SELECT * FROM "v" ORDER BY meta', VIEW)
    ).toBeNull();
    const geo = typed([
      ["_record_id", OID.text],
      ["shape", OID.geometry],
    ]);
    expect(
      resolveHandleOrder('SELECT * FROM "v" ORDER BY shape', geo)
    ).toBeNull();
  });

  // A bare `id` can be a user's own field, and repeat.
  it("never takes `id` as the tiebreaker", () => {
    const ids = typed([
      ["id", OID.int4],
      ["name", OID.text],
    ]);
    expect(resolveHandleOrder('SELECT * FROM "v"', ids)).toBeNull();
  });

  // _record_id is unique only in rows read from one view.
  it.each([
    [
      "a join",
      'SELECT o._record_id, i.name FROM "o" o JOIN "i" i ON i.oid = o._record_id',
    ],
    ["a comma join", 'SELECT o._record_id FROM "o" o, "i" i'],
    ["a set operation", 'SELECT * FROM "v" UNION ALL SELECT * FROM "v"'],
    ["a CTE", 'WITH c AS (SELECT * FROM "v") SELECT * FROM c'],
    ["a subquery", 'SELECT * FROM (SELECT * FROM "v") s'],
    ["a function", "SELECT * FROM generate_series(1, 3) _record_id"],
    ["a renamed column", 'SELECT name AS _record_id FROM "v"'],
  ])("has no order over %s", (_label, sql) => {
    const cols = typed([
      ["_record_id", OID.text],
      ["name", OID.text],
    ]);
    expect(resolveHandleOrder(sql, cols)).toBeNull();
  });

  it("keeps _record_id read straight from the one view", () => {
    const cols = typed([
      ["_record_id", OID.text],
      ["name", OID.text],
    ]);
    expect(
      resolveHandleOrder('SELECT v._record_id, name FROM "v" v', cols)
    ).not.toBeNull();
    expect(
      resolveHandleOrder('SELECT _record_id AS _record_id, name FROM "v"', cols)
    ).not.toBeNull();
  });
});

describe("keysetAfterSql (#1267)", () => {
  it("orders by the tiebreaker alone when there are no keys", () => {
    expect(
      keysetAfterSql({ keys: [], tiebreaker: "_record_id" }, ["r-9"])
    ).toBe(`("_record_id" > 'r-9')`);
  });

  it("asc nulls last, value present: greater, or null", () => {
    expect(keysetAfterSql(ORDER, [5, "r-1"])).toBe(
      `(("amount" > '5' OR "amount" IS NULL)` +
        ` OR ("amount" = '5' AND "_record_id" > 'r-1'))`
    );
  });

  it("asc nulls last, value null: only ties on the tiebreaker follow", () => {
    expect(keysetAfterSql(ORDER, [null, "r-1"])).toBe(
      `(("amount" IS NULL AND "_record_id" > 'r-1'))`
    );
  });

  it("asc nulls first, value null: every non-null follows", () => {
    const order: HandleOrder = {
      keys: [{ column: "amount", direction: "asc", nulls: "first" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, [null, 7])).toBe(
      `("amount" IS NOT NULL OR ("amount" IS NULL AND "_record_id" > '7'))`
    );
  });

  it("asc nulls first, value present: greater only", () => {
    const order: HandleOrder = {
      keys: [{ column: "amount", direction: "asc", nulls: "first" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, [5, 7])).toBe(
      `("amount" > '5' OR ("amount" = '5' AND "_record_id" > '7'))`
    );
  });

  it("desc nulls first, value present: smaller only", () => {
    const order: HandleOrder = {
      keys: [{ column: "amount", direction: "desc", nulls: "first" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, [5, 7])).toBe(
      `("amount" < '5' OR ("amount" = '5' AND "_record_id" > '7'))`
    );
  });

  it("desc nulls first, value null: every non-null follows", () => {
    const order: HandleOrder = {
      keys: [{ column: "amount", direction: "desc", nulls: "first" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, [null, 7])).toBe(
      `("amount" IS NOT NULL OR ("amount" IS NULL AND "_record_id" > '7'))`
    );
  });

  it("desc nulls last, value present: smaller, or null", () => {
    const order: HandleOrder = {
      keys: [{ column: "amount", direction: "desc", nulls: "last" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, [5, 7])).toBe(
      `(("amount" < '5' OR "amount" IS NULL)` +
        ` OR ("amount" = '5' AND "_record_id" > '7'))`
    );
  });

  it("chains three keys, each later one under the earlier ones' equality", () => {
    const order: HandleOrder = {
      keys: [
        { column: "a", direction: "asc", nulls: "first" },
        { column: "b", direction: "desc", nulls: "first" },
      ],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, ["x", true, 1])).toBe(
      `("a" > 'x'` +
        ` OR ("a" = 'x' AND "b" < 'true')` +
        ` OR ("a" = 'x' AND "b" = 'true' AND "_record_id" > '1'))`
    );
  });

  it("escapes quotes in values and identifiers", () => {
    const order: HandleOrder = {
      keys: [{ column: 'we"ird', direction: "asc", nulls: "first" }],
      tiebreaker: "_record_id",
    };
    expect(keysetAfterSql(order, ["O'Brien", "x'); DROP TABLE t; --"])).toBe(
      `("we""ird" > 'O''Brien'` +
        ` OR ("we""ird" = 'O''Brien' AND "_record_id" > 'x''); DROP TABLE t; --'))`
    );
  });

  it("refuses a value list that doesn't match the order", () => {
    expect(() => keysetAfterSql(ORDER, ["only-one"])).toThrow();
  });
});

describe("handle cursor (#1267)", () => {
  const SQL = "SELECT * FROM t ORDER BY amount";
  const fp = handleOrderFingerprint(SQL, ORDER);

  function expectInvalid(fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      expect(err).toMatchObject({
        status: 400,
        code: ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID,
      });
      return;
    }
    throw new Error("expected the cursor to be refused");
  }

  it("fingerprints the sql and order, stably", () => {
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(handleOrderFingerprint(SQL, ORDER)).toBe(fp);
    expect(handleOrderFingerprint(`${SQL} `, ORDER)).not.toBe(fp);
    expect(handleOrderFingerprint(SQL, { ...ORDER, keys: [] })).not.toBe(fp);
  });

  it("round-trips a position and the last row's key values", () => {
    const raw = encodeHandleCursor({
      fingerprint: fp,
      position: 100_050,
      after: [12.5, "r-1"],
    });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeHandleCursor(raw, ORDER, fp)).toEqual({
      position: 100_050,
      after: [12.5, "r-1"],
    });
  });

  it("carries a date as its ISO string", () => {
    const raw = encodeHandleCursor({
      fingerprint: fp,
      position: 1,
      after: [new Date("2026-01-02T03:04:05.000Z"), "r-1"],
    });
    expect(decodeHandleCursor(raw, ORDER, fp).after[0]).toBe(
      "2026-01-02T03:04:05.000Z"
    );
  });

  it("refuses to encode a value a cursor can't carry", () => {
    expect(() =>
      encodeHandleCursor({ fingerprint: fp, position: 1, after: [{}, "r"] })
    ).toThrow();
  });

  it("refuses a cursor from another handle's query or order", () => {
    const raw = encodeHandleCursor({
      fingerprint: handleOrderFingerprint("SELECT 1", ORDER),
      position: 1,
      after: [1, "r"],
    });
    expectInvalid(() => decodeHandleCursor(raw, ORDER, fp));
  });

  it("refuses a cursor whose values don't match the order's length", () => {
    const raw = encodeHandleCursor({
      fingerprint: fp,
      position: 1,
      after: ["r"],
    });
    expectInvalid(() => decodeHandleCursor(raw, ORDER, fp));
  });

  // #1267 adversarial walk: a forged cursor returned the reader's own rows
  // under a false range.
  it("refuses a null tiebreaker, which no row has", () => {
    const raw = encodeHandleCursor({
      fingerprint: fp,
      position: 100_050,
      after: [12.5, null],
    });
    expectInvalid(() => decodeHandleCursor(raw, ORDER, fp));
  });

  it("refuses a position before the saved rows end", () => {
    const at = (position: number) =>
      encodeHandleCursor({ fingerprint: fp, position, after: [1, "r"] });
    expectInvalid(() => decodeHandleCursor(at(5), ORDER, fp, 99_999));
    expect(decodeHandleCursor(at(99_999), ORDER, fp, 99_999).position).toBe(
      99_999
    );
  });

  it.each([
    ["not base64url", "!!!"],
    ["not JSON", Buffer.from("nope").toString("base64url")],
    [
      "an object value",
      Buffer.from(
        JSON.stringify({ v: 1, f: "x", p: 1, after: [{ a: 1 }, "r"] })
      ).toString("base64url"),
    ],
    [
      "a negative position",
      Buffer.from(
        JSON.stringify({ v: 1, f: "x", p: -1, after: [1, "r"] })
      ).toString("base64url"),
    ],
    [
      "another version",
      Buffer.from(
        JSON.stringify({ v: 2, f: "x", p: 1, after: [1, "r"] })
      ).toString("base64url"),
    ],
    ["over 4 KiB", "A".repeat(4_097)],
  ])("refuses %s", (_label, raw) => {
    expectInvalid(() => decodeHandleCursor(raw, ORDER, fp));
  });
});

describe("isScalarKeyType (#1305)", () => {
  it.each([
    [16, true],
    [23, true],
    [25, true],
    [2950, true],
    [1184, true],
    [3802, false], // jsonb
    [1009, false], // text[]
    [17, false], // bytea
  ])("oid %i → %s", (oid, expected) => {
    expect(isScalarKeyType(oid)).toBe(expected);
  });
});
