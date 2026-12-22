import { searchFunctions } from "../../registries/function-search.util.js";
import { searchHelp, HELP_CORPUS } from "../../content/help-search.util.js";

const names = (q: string, opts?: Parameters<typeof searchFunctions>[1]) =>
  searchFunctions(q, opts).map((m) => m.entry.name);

describe("searchFunctions (#1370)", () => {
  it.each([
    ["loan payment", "PMT"],
    ["monthly mortgage payment", "PMT"],
    ["debt service coverage", "DSCR"],
    ["internal rate of return", "IRR"],
    ["net present value", "NPV"],
    ["standard deviation", "STDEV"],
    ["amortization table", "AMORTIZATION_SCHEDULE"],
    ["days between two dates", "DATEDIFF"],
    ["gross margin", "MARGIN"],
  ])("%s ranks %s first", (query, expected) => {
    expect(names(query)[0]).toBe(expected);
  });

  it("an exact name comes first, whatever its case", () => {
    expect(names("pmt")[0]).toBe("PMT");
    expect(names("Share_Of_Total")[0]).toBe("SHARE_OF_TOTAL");
    // A Postgres function too (a compact entry).
    expect(names("date_trunc")[0]).toBe("DATE_TRUNC");
  });

  it("filters by family", () => {
    const matches = searchFunctions("rate", { family: "financial" });
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((m) => m.entry.family === "financial")).toBe(true);
  });

  it("limits the matches", () => {
    expect(searchFunctions("payment", { limit: 2 })).toHaveLength(2);
  });

  it("a query about nothing in the library matches nothing", () => {
    expect(names("football scores tonight")).toEqual([]);
  });

  it("never leaks into help search", () => {
    expect(HELP_CORPUS.some((d) => (d.surface as string) === "function")).toBe(
      false
    );
    expect(
      searchHelp("loan payment").some(
        (m) => (m.doc.surface as string) === "function"
      )
    ).toBe(false);
  });
});
