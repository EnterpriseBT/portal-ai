import { describe, it, expect } from "@jest/globals";

import {
  CyclePatternSchema,
  ListedSetSchema,
  PERIOD_DATE_MAX,
  PERIOD_DATE_MIN,
  PeriodSetDefinitionSchema,
  PeriodSetKeySchema,
  PeriodSetModelFactory,
  RESERVED_PERIOD_SET_KEYS,
  WeeksPatternSchema,
} from "../../models/period-set.model.js";
import { PERIOD_SPAN } from "../../utils/period-set.util.js";

const quarters = {
  kind: "pattern",
  unit: "months",
  anchor: { type: "fiscal_year" },
  monthsPerPeriod: 3,
  nameTemplate: "FY{fy} Q{n}",
} as const;

describe("PeriodSetModel", () => {
  it("round-trips through the factory", () => {
    const parsed = new PeriodSetModelFactory()
      .create("user-1")
      .update({
        organizationId: "org-1",
        key: "quarters",
        name: "Quarters",
        kind: "pattern",
        definition: PeriodSetDefinitionSchema.parse(quarters),
        isFiscalYear: false,
      })
      .parse();
    expect(parsed).toMatchObject({
      key: "quarters",
      createdBy: "user-1",
      definition: { fiscalYearLabel: "end" },
    });
  });

  it("refuses a kind that doesn't match the definition", () => {
    const result = new PeriodSetModelFactory()
      .create("user-1")
      .update({
        organizationId: "org-1",
        key: "quarters",
        name: "Quarters",
        kind: "listed",
        definition: PeriodSetDefinitionSchema.parse(quarters),
        isFiscalYear: false,
      })
      .validate();
    expect(result.success).toBe(false);
  });
});

describe("PeriodSetKeySchema", () => {
  it.each(["quarters", "fy_445", "q"])("accepts %s", (key) => {
    expect(PeriodSetKeySchema.safeParse(key).success).toBe(true);
  });

  it.each(["Quarters", "1st_half", "goal-window", ""])("refuses %j", (key) => {
    expect(PeriodSetKeySchema.safeParse(key).success).toBe(false);
  });

  it("reserves the built-in keys and the fiscal-year alias", () => {
    expect(RESERVED_PERIOD_SET_KEYS).toEqual([
      "fiscal_year",
      "calendar_year",
      "calendar_quarter",
      "calendar_month",
    ]);
  });
});

describe("definition schemas", () => {
  it("requires a week pattern to divide 52", () => {
    const base = {
      kind: "pattern",
      unit: "weeks",
      anchor: { type: "fiscal_year" },
      nameTemplate: "P{n}",
    };
    expect(
      WeeksPatternSchema.safeParse({ ...base, periodWeeks: [4, 4, 5] }).success
    ).toBe(true);
    expect(
      WeeksPatternSchema.safeParse({ ...base, periodWeeks: [3] }).success
    ).toBe(false);
  });

  it("keeps cycle and listed dates within the span's fiscal years", () => {
    expect(PERIOD_DATE_MIN).toBe(`${PERIOD_SPAN.firstFiscalYear - 1}-01-01`);
    expect(PERIOD_DATE_MAX).toBe(`${PERIOD_SPAN.lastFiscalYear}-12-31`);
    const cycle = (startDate: string, endDate: string | null = null) =>
      CyclePatternSchema.safeParse({
        kind: "pattern",
        unit: "cycle",
        startDate,
        lengthDays: 7,
        endDate,
        nameTemplate: "W{n}",
      }).success;
    expect(cycle("1000-01-01")).toBe(false);
    expect(cycle("2150-01-01")).toBe(false);
    expect(cycle("2025-01-01", "2150-01-01")).toBe(false);
    expect(cycle(PERIOD_DATE_MIN, PERIOD_DATE_MAX)).toBe(true);
    const listed = (start: string, end: string) =>
      ListedSetSchema.safeParse({
        kind: "listed",
        periods: [{ name: "P", start, end }],
      }).success;
    expect(listed("1948-12-31", "1949-02-01")).toBe(false);
    expect(listed("2149-12-01", "2150-01-31")).toBe(false);
    expect(listed("2149-12-01", "2149-12-31")).toBe(true);
  });

  it("bounds a cycle's length and orders its dates", () => {
    const base = {
      kind: "pattern",
      unit: "cycle",
      startDate: "2025-01-08",
      nameTemplate: "Sprint {n}",
    };
    expect(
      CyclePatternSchema.safeParse({ ...base, lengthDays: 6 }).success
    ).toBe(false);
    expect(
      CyclePatternSchema.safeParse({ ...base, lengthDays: 365 }).success
    ).toBe(false);
    expect(
      CyclePatternSchema.safeParse({
        ...base,
        lengthDays: 14,
        endDate: "2025-01-01",
      }).success
    ).toBe(false);
    expect(
      CyclePatternSchema.parse({ ...base, lengthDays: 14 }).endDate
    ).toBeNull();
  });

  it("refuses a date that isn't real", () => {
    expect(
      CyclePatternSchema.safeParse({
        kind: "pattern",
        unit: "cycle",
        startDate: "2025-02-30",
        lengthDays: 14,
        nameTemplate: "S{n}",
      }).success
    ).toBe(false);
  });

  it("refuses a listed period that ends before it starts, and duplicate names", () => {
    expect(
      ListedSetSchema.safeParse({
        kind: "listed",
        periods: [{ name: "A", start: "2025-03-01", end: "2025-02-01" }],
      }).success
    ).toBe(false);
    expect(
      ListedSetSchema.safeParse({
        kind: "listed",
        periods: [
          { name: "A", start: "2025-01-01", end: "2025-01-31" },
          { name: "A", start: "2025-02-01", end: "2025-02-28" },
        ],
      }).success
    ).toBe(false);
  });

  it("caps a listed set at 500 periods", () => {
    const period = (i: number) => {
      const day = new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10);
      return { name: `D${i}`, start: day, end: day };
    };
    const make = (n: number) => ({
      kind: "listed",
      periods: Array.from({ length: n }, (_, i) => period(i)),
    });
    expect(ListedSetSchema.safeParse(make(500)).success).toBe(true);
    expect(ListedSetSchema.safeParse(make(501)).success).toBe(false);
  });

  it("names the field and the rule a definition breaks", () => {
    const issues = (d: unknown) => {
      const r = PeriodSetDefinitionSchema.safeParse(d);
      return r.success
        ? []
        : r.error.issues.map((i) => [i.path.join("."), i.message]);
    };
    expect(issues({ ...quarters, monthsPerPeriod: 5 })).toEqual([
      ["monthsPerPeriod", "Months per period must be 1, 2, 3, 4, 6 or 12"],
    ]);
    expect(issues({ kind: "lunar" })).toEqual([
      ["kind", "Kind must be pattern or listed"],
    ]);
    expect(issues({ kind: "pattern", unit: "days" })).toEqual([
      ["unit", "Unit must be months, weeks or cycle"],
    ]);
    const many = {
      kind: "listed",
      periods: Array.from({ length: 501 }, (_, i) => ({
        name: `D${i}`,
        start: "2030-01-01",
        end: "2030-01-01",
      })),
    };
    expect(issues(many)[0]).toEqual([
      "periods",
      "A set can list at most 500 periods",
    ]);
  });

  it("allows only the known placeholders in a name template", () => {
    for (const nameTemplate of ["FY{fy} Q{n}", "{mon} {fy2}", "Sprint {n}"]) {
      expect(
        PeriodSetDefinitionSchema.safeParse({ ...quarters, nameTemplate })
          .success
      ).toBe(true);
    }
    const r = PeriodSetDefinitionSchema.safeParse({
      ...quarters,
      nameTemplate: "FY{fy} {bogus}",
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0]!.message).toBe(
        "Unknown placeholder {bogus}: use {fy}, {fy2}, {n} or {mon}"
      );
    }
  });
});
