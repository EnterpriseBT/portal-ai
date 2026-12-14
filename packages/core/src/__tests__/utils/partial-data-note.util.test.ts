import { partialDataNote } from "../../utils/partial-data-note.util";

describe("partialDataNote (#1267)", () => {
  const base = { shown: 100_000, truncated: true } as const;

  it("is undefined when the result isn't truncated", () => {
    expect(
      partialDataNote({
        ...base,
        truncated: false,
        matchedCount: 2_000_000,
        matchedCountExact: true,
        unit: "rows",
        surface: "data",
      })
    ).toBeUndefined();
  });

  it("is undefined when the total doesn't exceed what's shown", () => {
    expect(
      partialDataNote({
        ...base,
        matchedCount: 100_000,
        matchedCountExact: true,
        unit: "rows",
        surface: "data",
      })
    ).toBeUndefined();
  });

  describe.each([
    [
      "table",
      "Showing the first 100,000 of 1,234,567 rows. The rest can't be paged here.",
    ],
    ["data", "Showing the first 100,000 of 1,234,567 rows."],
    ["chart", "This chart draws the first 100,000 of 1,234,567 rows."],
  ] as const)("surface %s", (surface, exact) => {
    it("states an exact total", () => {
      expect(
        partialDataNote({
          ...base,
          matchedCount: 1_234_567,
          matchedCountExact: true,
          unit: "rows",
          surface,
        })
      ).toBe(exact);
    });

    it("says 'at least' for an inexact total", () => {
      expect(
        partialDataNote({
          ...base,
          matchedCount: 1_234_567,
          matchedCountExact: false,
          unit: "rows",
          surface,
        })
      ).toBe(exact.replace("of 1,234,567", "of at least 1,234,567"));
    });

    it("says 'more than' the shown count when there is no total", () => {
      expect(partialDataNote({ ...base, unit: "rows", surface })).toBe(
        exact.replace("of 1,234,567", "of more than 100,000")
      );
    });
  });

  it("treats a missing exactness flag as a lower bound", () => {
    expect(
      partialDataNote({
        ...base,
        matchedCount: 150_000,
        unit: "rows",
        surface: "data",
      })
    ).toBe("Showing the first 100,000 of at least 150,000 rows.");
  });

  it("speaks of features on a map", () => {
    expect(
      partialDataNote({
        shown: 5_000,
        truncated: true,
        matchedCount: 12_000,
        matchedCountExact: true,
        unit: "features",
        surface: "map",
      })
    ).toBe("Showing the first 5,000 of 12,000 features.");
  });

  it("groups digits in en-US style", () => {
    expect(
      partialDataNote({
        shown: 1_000,
        truncated: true,
        matchedCount: 10_000_000,
        matchedCountExact: true,
        unit: "rows",
        surface: "data",
      })
    ).toBe("Showing the first 1,000 of 10,000,000 rows.");
  });
});

describe("partialDataNote for a search over the saved rows (#1305)", () => {
  const saved = {
    shown: 100_000,
    truncated: true,
    unit: "rows" as const,
    scope: "saved" as const,
  };

  it.each([
    [{ matchedCount: 1_234_567, matchedCountExact: true }, "of 1,234,567"],
    [
      { matchedCount: 100_001, matchedCountExact: false },
      "of at least 100,001",
    ],
    [{}, "of more than 100,000"],
  ])("says the search covers only the saved rows (%o)", (counts, total) => {
    for (const surface of ["table", "data"] as const) {
      expect(partialDataNote({ ...saved, ...counts, surface })).toBe(
        `Search and sort cover the first 100,000 rows ${total}; the rest isn't included.`
      );
    }
  });
});
