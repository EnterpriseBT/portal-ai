import {
  EMPTY_PERIOD_SET_FORM,
  defaultNameTemplate,
  formFieldOf,
  formFromSet,
  keyFromName,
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

const create = { editing: false, isFiscalYear: false };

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
      isFiscalYear: set.isFiscalYear,
    });
    expect(r.success && r.definition).toEqual(set.definition);
  });

  it("derives a key from a name", () => {
    expect(keyFromName("Team Sprints (2025)")).toBe("team_sprints_2025");
    expect(keyFromName("2025 goals")).toBe("goals");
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
      isFiscalYear: true,
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.errors.kind).toMatch(/whole years/);
  });

  it("suggests a name template for each shape", () => {
    expect(
      defaultNameTemplate({ ...EMPTY_PERIOD_SET_FORM, monthsPerPeriod: "6" })
    ).toBe("FY{fy} H{n}");
    expect(
      defaultNameTemplate({
        ...EMPTY_PERIOD_SET_FORM,
        kind: "weeks",
        periodWeeks: "1",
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
    [SPRINTS, "Every 2 weeks from 8 Jan 2025"],
    [ENDED_SPRINTS, "Every 3 weeks from 3 Jan 2024 until 31 Dec 2024"],
    [GOAL_WINDOW, "1 listed period"],
  ])("describes %#", (set, text) => {
    expect(describePeriodSet(set.definition)).toBe(text);
  });
});
