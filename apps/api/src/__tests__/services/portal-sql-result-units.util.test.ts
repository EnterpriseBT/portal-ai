/**
 * #1370: units for result columns computed by a library function, read from
 * the parsed statement. The database side (`_meta_columns`, the row
 * description) is `portal-sql-units.integration.test.ts`.
 */
import { describe, it, expect } from "@jest/globals";

import {
  referencedColumns,
  resolveUnits,
  unitTargets,
  type ColumnUnit,
} from "../../services/portal-sql-result-units.util.js";

const UNITS: Record<string, ColumnUnit> = {
  "deals.amount": { unit: "USD", currency: "USD" },
  "deals.area": { unit: "sq ft", currency: null },
  "leases.amount": { unit: "EUR", currency: "EUR" },
};
const lookup = (rel: string, col: string) => UNITS[`${rel}.${col}`];

const units = (sql: string, fields: number) => {
  const targets = unitTargets(sql, fields);
  return targets && resolveUnits(targets, lookup).map((u) => u?.unit ?? null);
};

describe("unitTargets / resolveUnits (#1370)", () => {
  it("gives each rule's unit, nested, through casts", () => {
    expect(
      units(
        "SELECT pmt(0.05, 12, amount), per_unit(amount, area), round(pmt(0.05, 12, amount::numeric), 2), margin(amount, amount), amount FROM deals",
        5
      )
    ).toEqual(["USD", "USD / sq ft", "USD", null, null]);
  });

  it("carries a column's unit through array_agg into an array form", () => {
    expect(
      units(
        "SELECT percentile(array_agg(amount), 0.9), xnpv(0.09, array_agg(amount ORDER BY d), array_agg(d ORDER BY d)), percentile(array_agg(area), 0.5) FROM deals",
        3
      )
    ).toEqual(["USD", "USD", "sq ft"]);
  });

  it("gives up when the targets can't be lined up with the result", () => {
    expect(unitTargets("SELECT round(amount) FROM deals", 2)).toBeNull();
    expect(unitTargets("SELECT *, round(amount) FROM deals", 2)).toBeNull();
    expect(unitTargets("SELECT d.*, round(amount) FROM deals d", 2)).toBeNull();
    expect(
      unitTargets(
        "SELECT round(amount) FROM deals UNION ALL SELECT round(amount) FROM leases",
        1
      )
    ).toBeNull();
    expect(unitTargets("not sql", 1)).toBeNull();
  });

  it("resolves a qualified column through its alias", () => {
    expect(
      units(
        "SELECT round(d.amount), round(l.amount) FROM deals d JOIN leases l ON true",
        2
      )
    ).toEqual(["USD", "EUR"]);
  });

  it("leaves a column two relations have, or one a subquery might, unitless", () => {
    expect(
      units("SELECT round(amount) FROM deals JOIN leases ON true", 1)
    ).toEqual([null]);
    expect(
      units("SELECT round(area) FROM deals, (SELECT 1 AS area) s", 1)
    ).toEqual([null]);
  });

  it("lists the columns to look up, once each", () => {
    const targets = unitTargets(
      "SELECT round(amount), pmt(0.1, 2, amount), per_unit(d.amount, area) FROM deals d",
      3
    )!;
    expect(referencedColumns(targets)).toEqual([
      { relname: "deals", column: "amount" },
      { relname: "deals", column: "area" },
    ]);
  });
});
