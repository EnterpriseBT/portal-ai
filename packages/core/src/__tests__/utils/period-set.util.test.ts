import { describe, it, expect } from "@jest/globals";

import {
  BUILTIN_PERIOD_SETS,
  findOverlap,
  generatePeriods,
  isYearSet,
  periodAt,
  PeriodSetGenerationError,
  type FiscalYearContext,
  type GeneratedPeriod,
} from "../../utils/period-set.util.js";
import {
  CyclePatternSchema,
  ListedSetSchema,
  MonthsPatternSchema,
  WeeksPatternSchema,
  type PeriodSetDefinition,
} from "../../models/period-set.model.js";

// Expected dates below come from the published NRF 4-5-4 calendar and were
// worked out independently of this module (#1350 plan, slice 1): never from
// the generator's own output.

const months = (input: object) => MonthsPatternSchema.parse(input);
const weeks = (input: object) => WeeksPatternSchema.parse(input);
const cycle = (input: object) => CyclePatternSchema.parse(input);
const listed = (input: object) => ListedSetSchema.parse(input);

/** A fiscal year starting Feb 1. */
const FEB_FY = months({
  kind: "pattern",
  unit: "months",
  anchor: { type: "fixed", startMonth: 2, startDay: 1 },
  monthsPerPeriod: 12,
  nameTemplate: "FY{fy}",
});
const febContext: FiscalYearContext = { definition: FEB_FY };

/** The NRF retail year: ends on the Saturday nearest Jan 31. */
const NRF_FY = weeks({
  kind: "pattern",
  unit: "weeks",
  anchor: {
    type: "fixed",
    yearEnd: { weekday: 6, month: 1, rule: "nearest" },
  },
  periodWeeks: [52],
  fiscalYearLabel: "start",
  nameTemplate: "FY{fy}",
});
const nrfContext: FiscalYearContext = { definition: NRF_FY };

const anchoredQuarters = months({
  kind: "pattern",
  unit: "months",
  anchor: { type: "fiscal_year" },
  monthsPerPeriod: 3,
  nameTemplate: "FY{fy} Q{n}",
});

const at = (periods: GeneratedPeriod[], date: string) =>
  periodAt(periods, date);

describe("generatePeriods: months", () => {
  it("puts Q1 of a Feb-1 fiscal year at Feb 1 – Apr 30", () => {
    const q = generatePeriods(anchoredQuarters, febContext);
    expect(at(q, "2025-03-15")).toEqual({
      name: "FY2026 Q1",
      ordinal: 1,
      fiscalYear: 2026,
      start: "2025-02-01",
      end: "2025-04-30",
    });
  });

  it("ends Q4 on Jan 31", () => {
    const q = generatePeriods(anchoredQuarters, febContext);
    expect(at(q, "2026-01-31")).toMatchObject({
      name: "FY2026 Q4",
      start: "2025-11-01",
      end: "2026-01-31",
    });
  });

  it("labels the fiscal year by its start year when asked", () => {
    const fy = generatePeriods({ ...FEB_FY, fiscalYearLabel: "start" }, null);
    expect(at(fy, "2025-06-01")?.name).toBe("FY2025");
  });

  it("follows the calendar year when no fiscal year is marked", () => {
    const q = generatePeriods(anchoredQuarters, null);
    expect(at(q, "2025-05-20")).toMatchObject({
      name: "FY2025 Q2",
      start: "2025-04-01",
      end: "2025-06-30",
    });
  });

  it("moves an anchored set when the fiscal year moves", () => {
    const julFy = months({
      ...FEB_FY,
      anchor: { type: "fixed", startMonth: 7, startDay: 1 },
    });
    const q = generatePeriods(anchoredQuarters, { definition: julFy });
    expect(at(q, "2025-07-10")).toMatchObject({
      name: "FY2026 Q1",
      start: "2025-07-01",
      end: "2025-09-30",
    });
  });

  it.each<[1 | 2 | 4 | 6, string, string, number]>([
    [1, "2025-03-01", "2025-03-31", 2],
    [2, "2025-04-01", "2025-05-31", 2],
    [4, "2025-06-01", "2025-09-30", 2],
    [6, "2025-08-01", "2026-01-31", 2],
  ])(
    "divides the year into %i-month periods",
    (monthsPerPeriod, start, end, ordinal) => {
      const set = months({
        kind: "pattern",
        unit: "months",
        anchor: { type: "fiscal_year" },
        monthsPerPeriod,
        nameTemplate: "P{n}",
      });
      const p = at(generatePeriods(set, febContext), end);
      expect(p).toMatchObject({ start, end, ordinal });
    }
  );

  it("keeps a fixed start of its own, ignoring the fiscal year", () => {
    const set = months({
      kind: "pattern",
      unit: "months",
      anchor: { type: "fixed", startMonth: 1, startDay: 15 },
      monthsPerPeriod: 1,
      fiscalYearLabel: "start",
      nameTemplate: "{fy} M{n}",
    });
    expect(at(generatePeriods(set, febContext), "2025-02-10")).toMatchObject({
      name: "2025 M1",
      start: "2025-01-15",
      end: "2025-02-14",
    });
  });

  it("refuses a months set that follows a weeks fiscal year", () => {
    expect(() => generatePeriods(anchoredQuarters, nrfContext)).toThrow(
      PeriodSetGenerationError
    );
  });
});

describe("generatePeriods: weeks", () => {
  const nrf454 = weeks({
    kind: "pattern",
    unit: "weeks",
    anchor: { type: "fiscal_year" },
    periodWeeks: [4, 5, 4],
    nameTemplate: "FY{fy} P{n}",
  });
  const nrf445 = weeks({ ...nrf454, periodWeeks: [4, 4, 5] });

  it("finds the NRF year end: the Saturday nearest Jan 31", () => {
    const fy = generatePeriods(NRF_FY, null);
    expect(at(fy, "2023-06-01")).toMatchObject({
      name: "FY2023",
      start: "2023-01-29",
      end: "2024-02-03",
    });
    expect(at(fy, "2024-06-01")).toMatchObject({
      start: "2024-02-04",
      end: "2025-02-01",
    });
  });

  it("uses the last weekday of the month for rule 'last'", () => {
    const lastSat = weeks({
      ...NRF_FY,
      anchor: {
        type: "fixed",
        yearEnd: { weekday: 6, month: 9, rule: "last" },
      },
      fiscalYearLabel: "end",
    });
    expect(at(generatePeriods(lastSat, null), "2025-09-27")?.end).toBe(
      "2025-09-27"
    );
  });

  it("places 4-4-5 periods in a 53-week year", () => {
    const p = generatePeriods(nrf445, nrfContext);
    expect(at(p, "2023-02-25")).toMatchObject({
      ordinal: 1,
      start: "2023-01-29",
      end: "2023-02-25",
    });
    expect(at(p, "2023-02-26")).toMatchObject({
      ordinal: 2,
      start: "2023-02-26",
      end: "2023-03-25",
    });
    expect(at(p, "2023-04-29")).toMatchObject({
      ordinal: 3,
      start: "2023-03-26",
      end: "2023-04-29",
    });
  });

  it("adds the 53rd week to the year's last period", () => {
    const p = generatePeriods(nrf445, nrfContext);
    expect(at(p, "2024-02-03")).toMatchObject({
      name: "FY2023 P12",
      ordinal: 12,
      start: "2023-12-24",
      end: "2024-02-03",
    });
  });

  it("places 4-5-4 and 5-4-4 periods", () => {
    expect(at(generatePeriods(nrf454, nrfContext), "2023-04-01")).toMatchObject(
      { ordinal: 2, start: "2023-02-26", end: "2023-04-01" }
    );
    const p544 = weeks({ ...nrf454, periodWeeks: [5, 4, 4] });
    expect(at(generatePeriods(p544, nrfContext), "2023-03-04")).toMatchObject({
      ordinal: 1,
      start: "2023-01-29",
      end: "2023-03-04",
    });
  });

  it("crosses the year boundary into the next fiscal year", () => {
    const p = generatePeriods(nrf445, nrfContext);
    expect(at(p, "2024-02-04")).toMatchObject({
      name: "FY2024 P1",
      ordinal: 1,
      start: "2024-02-04",
    });
  });

  it("gives 53 weekly periods in a 53-week year", () => {
    const w = generatePeriods(
      weeks({ ...nrf454, periodWeeks: [1] }),
      nrfContext
    );
    expect(w.filter((p) => p.fiscalYear === 2023)).toHaveLength(53);
    expect(w.filter((p) => p.fiscalYear === 2024)).toHaveLength(52);
  });

  it("refuses a weeks set that follows a months or calendar fiscal year", () => {
    expect(() => generatePeriods(nrf445, febContext)).toThrow(
      PeriodSetGenerationError
    );
    expect(() => generatePeriods(nrf445, null)).toThrow(
      PeriodSetGenerationError
    );
  });
});

describe("generatePeriods: cycles", () => {
  const sprints = cycle({
    kind: "pattern",
    unit: "cycle",
    startDate: "2025-01-08",
    lengthDays: 14,
    nameTemplate: "Sprint {n}",
  });

  it("numbers sprints continuously across the year boundary", () => {
    const p = generatePeriods(sprints, null);
    expect(at(p, "2025-12-24")).toMatchObject({
      name: "Sprint 26",
      ordinal: 26,
      start: "2025-12-24",
      end: "2026-01-06",
      fiscalYear: 2025,
    });
    expect(at(p, "2026-01-07")).toMatchObject({
      name: "Sprint 27",
      start: "2026-01-07",
      fiscalYear: 2026,
    });
  });

  it("keeps its cadence through a 53-week fiscal year", () => {
    const p = generatePeriods(
      cycle({ ...sprints, startDate: "2023-01-29" }),
      nrfContext
    );
    expect(at(p, "2024-02-04")).toMatchObject({
      name: "Sprint 27",
      start: "2024-01-28",
      end: "2024-02-10",
      fiscalYear: 2023,
    });
  });

  it("supports three-week sprints", () => {
    const p = generatePeriods(cycle({ ...sprints, lengthDays: 21 }), null);
    expect(at(p, "2025-02-01")).toMatchObject({
      ordinal: 2,
      start: "2025-01-29",
      end: "2025-02-18",
    });
  });

  it("resolves a date before the start to no period", () => {
    expect(at(generatePeriods(sprints, null), "2025-01-07")).toBeNull();
  });

  it("stops at the period containing the end date", () => {
    const p = generatePeriods(
      cycle({ ...sprints, endDate: "2025-02-10" }),
      null
    );
    expect(p).toHaveLength(3);
    expect(p[2]).toMatchObject({ start: "2025-02-05", end: "2025-02-18" });
    expect(at(p, "2025-02-19")).toBeNull();
  });
});

describe("generatePeriods: listed", () => {
  const goal = listed({
    kind: "listed",
    periods: [
      { name: "H2 push", start: "2025-09-15", end: "2026-03-14" },
      { name: "Goal window", start: "2025-03-15", end: "2025-09-14" },
    ],
  });

  it("sits alongside quarters, so one date is in both", () => {
    const q = generatePeriods(anchoredQuarters, null);
    const g = generatePeriods(goal, null);
    expect(at(q, "2025-06-01")?.name).toBe("FY2025 Q2");
    expect(at(g, "2025-06-01")?.name).toBe("Goal window");
  });

  it("orders periods by start and takes the fiscal year of each start", () => {
    expect(generatePeriods(goal, febContext)).toEqual([
      {
        name: "Goal window",
        ordinal: 1,
        fiscalYear: 2026,
        start: "2025-03-15",
        end: "2025-09-14",
      },
      {
        name: "H2 push",
        ordinal: 2,
        fiscalYear: 2026,
        start: "2025-09-15",
        end: "2026-03-14",
      },
    ]);
  });

  it("resolves a gap to no period", () => {
    expect(at(generatePeriods(goal, null), "2026-04-01")).toBeNull();
  });
});

describe("generatePeriods: span and names", () => {
  const calendarMonths = BUILTIN_PERIOD_SETS.calendar_month.definition;

  it("covers fiscal years 1950–2149 and nothing outside", () => {
    const p = generatePeriods(calendarMonths, null);
    expect(at(p, "1950-06-01")).not.toBeNull();
    expect(at(p, "1949-06-01")).toBeNull();
    expect(at(p, "2150-06-01")).toBeNull();
    expect(p).toHaveLength(200 * 12);
  });

  it("renders every name token", () => {
    const set = months({
      kind: "pattern",
      unit: "months",
      anchor: { type: "fixed", startMonth: 1, startDay: 1 },
      monthsPerPeriod: 1,
      nameTemplate: "{mon} {fy} ({fy2}) #{n}",
    });
    expect(at(generatePeriods(set, null), "2025-03-03")?.name).toBe(
      "Mar 2025 (25) #3"
    );
  });

  it("names the built-in calendar sets", () => {
    const name = (key: keyof typeof BUILTIN_PERIOD_SETS) =>
      at(
        generatePeriods(BUILTIN_PERIOD_SETS[key].definition, null),
        "2025-08-20"
      )?.name;
    expect(name("calendar_year")).toBe("2025");
    expect(name("calendar_quarter")).toBe("2025 Q3");
    expect(name("calendar_month")).toBe("Aug 2025");
  });

  it("is deterministic", () => {
    expect(generatePeriods(anchoredQuarters, febContext)).toEqual(
      generatePeriods(anchoredQuarters, febContext)
    );
  });
});

describe("isYearSet", () => {
  it.each<[string, PeriodSetDefinition, boolean]>([
    ["a 12-month pattern", FEB_FY, true],
    ["a 52-week pattern", NRF_FY, true],
    [
      "quarters",
      MonthsPatternSchema.parse({ ...FEB_FY, monthsPerPeriod: 3 }),
      false,
    ],
    [
      "an anchored year",
      MonthsPatternSchema.parse({ ...FEB_FY, anchor: { type: "fiscal_year" } }),
      false,
    ],
    [
      "a 4-4-5 pattern",
      WeeksPatternSchema.parse({ ...NRF_FY, periodWeeks: [4, 4, 5] }),
      false,
    ],
    [
      "a cycle",
      CyclePatternSchema.parse({
        kind: "pattern",
        unit: "cycle",
        startDate: "2025-01-01",
        lengthDays: 364,
        nameTemplate: "C{n}",
      }),
      false,
    ],
    [
      "a listed set",
      ListedSetSchema.parse({
        kind: "listed",
        periods: [{ name: "Y", start: "2025-01-01", end: "2025-12-31" }],
      }),
      false,
    ],
  ])("%s → %s", (_label, def, expected) => {
    expect(isYearSet(def)).toBe(expected);
  });
});

describe("findOverlap", () => {
  it("allows periods that touch", () => {
    expect(
      findOverlap([
        { name: "A", start: "2025-01-01", end: "2025-03-14" },
        { name: "B", start: "2025-03-15", end: "2025-06-30" },
      ])
    ).toBeNull();
  });

  it("names the first overlapping pair, in date order", () => {
    expect(
      findOverlap([
        { name: "B", start: "2025-03-14", end: "2025-06-30" },
        { name: "A", start: "2025-01-01", end: "2025-03-14" },
      ])
    ).toEqual(["A", "B"]);
  });
});
