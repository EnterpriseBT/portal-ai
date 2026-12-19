import type { PeriodSetSummary } from "@portalai/core/contracts";

import {
  fiscalYearChoices,
  formatPeriodLength,
  formatPeriodSpan,
  periodSetReferrerHref,
} from "../utils/period-set-display.util";
import {
  FEB_FISCAL_YEAR,
  FISCAL_QUARTERS,
  RETAIL_445,
  SPRINTS,
} from "../stories/period-sets-fixtures";

/** A 52-week retail year, which can be the fiscal year. */
const RETAIL_YEAR: PeriodSetSummary = {
  ...RETAIL_445,
  id: "ps-retail-year",
  key: "retail_year",
  name: "Retail year",
  definition: {
    ...(RETAIL_445.definition as Extract<
      PeriodSetSummary["definition"],
      { unit: "weeks" }
    >),
    periodWeeks: [52],
  },
};

/** Retail months that follow the fiscal year: a set of weeks. */
const FOLLOWING_RETAIL: PeriodSetSummary = {
  ...RETAIL_445,
  id: "ps-following-retail",
  key: "following_retail",
  definition: {
    ...(RETAIL_445.definition as Extract<
      PeriodSetSummary["definition"],
      { unit: "weeks" }
    >),
    anchor: { type: "fiscal_year" },
  },
};

describe("period set display (#1350)", () => {
  describe("fiscalYearChoices", () => {
    it("offers the calendar year and whole years, holding back one that strands followers", () => {
      const { choices, followerCount } = fiscalYearChoices(
        [FEB_FISCAL_YEAR, FISCAL_QUARTERS, RETAIL_YEAR, RETAIL_445, SPRINTS],
        "fiscal_feb"
      );
      expect(followerCount).toBe(1);
      expect(choices).toEqual([
        {
          key: "calendar_year",
          name: "Calendar year",
          disabledReason: undefined,
        },
        { key: "fiscal_feb", name: "Fiscal year", disabledReason: undefined },
        {
          key: "retail_year",
          name: "Retail year",
          disabledReason:
            "1 set of months follows the fiscal year, and a year of weeks can't place it",
        },
      ]);
    });

    it("counts the calendar year as months", () => {
      const { choices } = fiscalYearChoices(
        [RETAIL_YEAR, FOLLOWING_RETAIL],
        "retail_year"
      );
      expect(choices[0]).toEqual({
        key: "calendar_year",
        name: "Calendar year",
        disabledReason:
          "1 set of weeks follows the fiscal year, and a year of months can't place it",
      });
      expect(choices[1].disabledReason).toBeUndefined();
    });

    it("never holds back the current fiscal year", () => {
      const { choices } = fiscalYearChoices(
        [FOLLOWING_RETAIL],
        "calendar_year"
      );
      expect(choices).toEqual([
        {
          key: "calendar_year",
          name: "Calendar year",
          disabledReason: undefined,
        },
      ]);
    });
  });

  it("links pins and views, but not period sets", () => {
    expect(periodSetReferrerHref({ type: "pin", id: "p1", name: "P" })).toBe(
      "/portal-results/p1"
    );
    expect(
      periodSetReferrerHref({ type: "curated_view", id: "v1", name: "V" })
    ).toBe("/views/v1");
    expect(
      periodSetReferrerHref({ type: "period_set", id: "s1", name: "S" })
    ).toBeNull();
  });

  it("formats a set's span by year, or by day within one year", () => {
    expect(
      formatPeriodSpan({ periodCount: 0, firstStart: null, lastEnd: null })
    ).toBe("No periods");
    expect(
      formatPeriodSpan({
        periodCount: 2400,
        firstStart: "1950-01-01",
        lastEnd: "2149-12-31",
      })
    ).toBe("2,400 periods · 1950 – 2149");
    expect(
      formatPeriodSpan({
        periodCount: 1,
        firstStart: "2025-03-15",
        lastEnd: "2025-09-14",
      })
    ).toBe("1 period · 15 Mar – 14 Sep 2025");
  });

  it("gives a period's length in months, weeks or days", () => {
    expect(formatPeriodLength("2025-02-01", "2025-04-30", "months")).toBe(
      "3 months"
    );
    expect(formatPeriodLength("2025-03-15", "2025-09-14", "months")).toBe(
      "6 months"
    );
    expect(formatPeriodLength("2025-01-01", "2025-12-31", "months")).toBe(
      "12 months"
    );
    // A month set's odd period falls back to days.
    expect(formatPeriodLength("2025-03-15", "2025-03-31", "months")).toBe(
      "17 days"
    );
    expect(formatPeriodLength("2025-02-02", "2025-03-01", "days")).toBe(
      "4 weeks"
    );
    expect(formatPeriodLength("2025-01-08", "2025-01-21", "days")).toBe(
      "2 weeks"
    );
    expect(formatPeriodLength("2025-03-15", "2025-09-14", "days")).toBe(
      "184 days"
    );
    expect(formatPeriodLength("2025-06-01", "2025-06-01", "days")).toBe(
      "1 day"
    );
  });
});
