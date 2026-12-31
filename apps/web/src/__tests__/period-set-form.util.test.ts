import {
  EMPTY_PERIOD_SET_FORM,
  applyPreset,
  defaultNameTemplate,
  formFieldOf,
  formFromSet,
  periodSetKeyFromName,
  previewPeriods,
  validatePeriodSetForm,
} from "../utils/period-set-form.util";
import { describePeriodSet } from "../utils/period-set-display.util";
import {
  ENDED_SPRINTS,
  FEB_CONTEXT,
  FEB_FISCAL_YEAR,
  FISCAL_QUARTERS,
  GOAL_WINDOW,
  RETAIL_445,
  SPRINTS,
} from "../stories/period-sets-fixtures";

const create = { editing: false, wasFiscalYear: false };

describe("period set form (#1350)", () => {
  it.each([
    FEB_FISCAL_YEAR,
    FISCAL_QUARTERS,
    RETAIL_445,
    SPRINTS,
    ENDED_SPRINTS,
    GOAL_WINDOW,
  ])("round-trips $key through the form", (set) => {
    const r = validatePeriodSetForm(formFromSet(set), {
      editing: true,
      wasFiscalYear: set.isFiscalYear,
    });
    expect(r.success && r.definition).toEqual(set.definition);
    // An unchanged mark isn't sent.
    expect(r.success && r.body).not.toHaveProperty("isFiscalYear");
  });

  it("derives a key from a name", () => {
    expect(periodSetKeyFromName("Team Sprints (2025)")).toBe(
      "team_sprints_2025"
    );
    // #1481: a leading digit is kept behind `f_`, as in every form.
    expect(periodSetKeyFromName("2025 goals")).toBe("f_2025_goals");
  });

  it("never derives a built-in key, and refuses one typed in", () => {
    // The Fiscal year preset's name would otherwise give `fiscal_year`.
    expect(periodSetKeyFromName("Fiscal year")).toBe("fiscal_year_set");
    expect(periodSetKeyFromName("Calendar month")).toBe("calendar_month_set");
    const form = applyPreset(
      EMPTY_PERIOD_SET_FORM,
      "fiscal_year",
      "2025-06-01"
    );
    const r = validatePeriodSetForm({ ...form, key: "fiscal_year" }, create);
    expect(r).toEqual({
      success: false,
      errors: {
        key: '"fiscal_year" is a built-in period set key. Choose another key.',
      },
    });
  });

  it("maps contract error paths to form fields", () => {
    expect(formFieldOf("definition.anchor.startMonth")).toBe("startMonth");
    expect(formFieldOf("definition.anchor.yearEnd.weekday")).toBe(
      "yearEndWeekday"
    );
    expect(formFieldOf("definition.periodWeeks.1")).toBe("periodWeeks");
    expect(formFieldOf("definition.periods.0.name")).toBe("periods.0.name");
    expect(formFieldOf("key")).toBe("key");
  });

  it("reports the contract's errors against the form's fields", () => {
    const r = validatePeriodSetForm(
      {
        ...EMPTY_PERIOD_SET_FORM,
        key: "Bad Key",
        weeksPattern: "custom",
        periodWeeks: "3",
        kind: "weeks",
      },
      create
    );
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(Object.keys(r.errors)).toEqual(
        expect.arrayContaining(["name", "key", "periodWeeks"])
      );
    }
  });

  it("refuses listed periods that overlap, naming them", () => {
    const r = validatePeriodSetForm(
      {
        ...EMPTY_PERIOD_SET_FORM,
        name: "Goals",
        key: "goals",
        kind: "listed",
        periods: [
          { name: "A", start: "2025-01-01", end: "2025-03-31" },
          { name: "B", start: "2025-03-31", end: "2025-06-30" },
        ],
      },
      create
    );
    expect(r).toEqual({
      success: false,
      errors: { periods: '"A" and "B" overlap' },
    });
  });

  it("keeps the fiscal year a whole-year pattern", () => {
    const form = { ...formFromSet(FEB_FISCAL_YEAR), monthsPerPeriod: "3" };
    const r = validatePeriodSetForm(form, {
      editing: true,
      wasFiscalYear: true,
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.errors.isFiscalYear).toMatch(/whole years/);
    // Unticking it lets the set become quarters, and sends the change.
    const unmarked = validatePeriodSetForm(
      { ...form, isFiscalYear: false },
      { editing: true, wasFiscalYear: true }
    );
    expect(unmarked.success && unmarked.body).toMatchObject({
      isFiscalYear: false,
    });
  });

  it("marks a new fiscal year in the create body", () => {
    const form = applyPreset(
      EMPTY_PERIOD_SET_FORM,
      "fiscal_year",
      "2025-06-01"
    );
    const r = validatePeriodSetForm({ ...form, key: "fy" }, create);
    expect(r.success && r.body).toEqual({
      key: "fy",
      name: "Fiscal year",
      isFiscalYear: true,
      definition: {
        kind: "pattern",
        unit: "months",
        anchor: { type: "fixed", startMonth: 1, startDay: 1 },
        monthsPerPeriod: 12,
        fiscalYearLabel: "end",
        nameTemplate: "FY{fy}",
      },
    });
  });

  it.each([
    ["fiscal_quarters", "Fiscal quarters"],
    ["fiscal_months", "Fiscal months"],
    ["retail_445", "Retail calendar"],
    ["sprints", "Sprints"],
  ] as const)("fills in a valid %s set", (preset, name) => {
    const form = applyPreset(EMPTY_PERIOD_SET_FORM, preset, "2025-06-01");
    expect(form.name).toBe(name);
    expect(form.isFiscalYear).toBe(false);
    const r = validatePeriodSetForm({ ...form, key: "k" }, create);
    expect(r.success).toBe(true);
  });

  it("keeps a typed name when a preset is applied", () => {
    const form = applyPreset(
      { ...EMPTY_PERIOD_SET_FORM, name: "Team cadence" },
      "sprints",
      "2025-06-01"
    );
    expect(form).toMatchObject({
      name: "Team cadence",
      kind: "cycle",
      startDate: "2025-06-01",
      lengthDays: "14",
    });
  });

  it("offers common week patterns and keeps others as custom", () => {
    expect(formFromSet(RETAIL_445).weeksPattern).toBe("4,4,5");
    const custom = {
      ...formFromSet(RETAIL_445),
      weeksPattern: "custom" as const,
      periodWeeks: "4,4,5,4,4,5",
    };
    const ok = validatePeriodSetForm({ ...custom, key: "retail" }, create);
    expect(
      ok.success &&
        ok.definition.kind === "pattern" &&
        ok.definition.unit === "weeks"
        ? ok.definition.periodWeeks
        : null
    ).toEqual([4, 4, 5, 4, 4, 5]);
    expect(
      formFromSet({
        ...RETAIL_445,
        definition: {
          ...RETAIL_445.definition,
          periodWeeks: [4, 4, 5, 4, 4, 5],
        } as typeof RETAIL_445.definition,
      }).weeksPattern
    ).toBe("custom");
  });

  it("suggests a name template for each shape", () => {
    expect(
      defaultNameTemplate({ ...EMPTY_PERIOD_SET_FORM, monthsPerPeriod: "6" })
    ).toBe("FY{fy} H{n}");
    expect(
      defaultNameTemplate({
        ...EMPTY_PERIOD_SET_FORM,
        kind: "weeks",
        weeksPattern: "1",
      })
    ).toBe("FY{fy} W{n}");
    expect(
      defaultNameTemplate({ ...EMPTY_PERIOD_SET_FORM, kind: "cycle" })
    ).toBe("Sprint {n}");
  });

  it("previews the fiscal year around the date, and eight sprints", () => {
    const q = previewPeriods(
      FISCAL_QUARTERS.definition,
      FEB_CONTEXT,
      "2025-06-01"
    );
    expect(q.periods.map((p) => p.name)).toEqual([
      "FY2026 Q1",
      "FY2026 Q2",
      "FY2026 Q3",
      "FY2026 Q4",
    ]);
    const s = previewPeriods(SPRINTS.definition, null, "2025-06-01");
    expect(s.periods).toHaveLength(8);
    expect(s.periods[0].name).toBe("Sprint 11");
  });

  it("explains a set that can't follow the fiscal year", () => {
    const def = {
      ...RETAIL_445.definition,
      anchor: { type: "fiscal_year" as const },
    };
    expect(previewPeriods(def, FEB_CONTEXT, "2025-06-01").error).toMatch(
      /can't follow your fiscal year/
    );
  });
});

describe("describePeriodSet", () => {
  it.each([
    [FEB_FISCAL_YEAR, "Whole years, starting 1 February"],
    [FISCAL_QUARTERS, "3-month periods, following the fiscal year"],
    [
      RETAIL_445,
      "4-4-5 weeks, year ending on the Saturday nearest the end of January",
    ],
    [SPRINTS, "Every 2 weeks from 08 Jan 2025"],
    [ENDED_SPRINTS, "Every 3 weeks from 03 Jan 2024 until 31 Dec 2024"],
    [GOAL_WINDOW, "1 listed period"],
  ])("describes %#", (set, text) => {
    expect(describePeriodSet(set.definition)).toBe(text);
  });
});
