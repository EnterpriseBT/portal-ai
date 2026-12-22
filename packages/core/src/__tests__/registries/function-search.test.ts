import {
  HELP_FUNCTION_DOCUMENTS,
  findHelpOrFunctionDocument,
  functionHelpUrl,
  searchFunctions,
  searchHelpAndFunctions,
} from "../../registries/function-search.util.js";
import {
  FUNCTION_LIBRARY,
  isLibraryFunction,
} from "../../registries/function-library.js";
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

describe("function entries in Help (#1370)", () => {
  const id = (m: { doc: { surface: string; slug: string } }) =>
    `${m.doc.surface}:${m.doc.slug}`;

  it("lists every library function once, and no compact one", () => {
    const library = FUNCTION_LIBRARY.filter(isLibraryFunction);
    expect(HELP_FUNCTION_DOCUMENTS.map((d) => d.title)).toEqual(
      library.map((e) => e.name)
    );
    expect(HELP_FUNCTION_DOCUMENTS.some((d) => d.title === "ST_AREA")).toBe(
      false
    );
  });

  it("shows a function's signature, description and NULL rule", () => {
    const pmt = findHelpOrFunctionDocument("function", "pmt")!;
    expect(pmt.title).toBe("PMT");
    expect(pmt.category).toBe("financial");
    expect(pmt.body.split("\n")[0]).toBe("PMT(rate, nper, pv, [fv], [type])");
    expect(pmt.body).toMatch(/Returns NULL when: /);
  });

  it("deep-links a function to the Functions tab", () => {
    expect(functionHelpUrl("PMT")).toBe(
      "/help?tab=functions#function-entry-pmt"
    );
    expect(functionHelpUrl("PERIOD_OF")).toBe(
      "/help?tab=functions#function-entry-period-of"
    );
  });

  it("ranks a function by its name first, IF included", () => {
    expect(searchHelpAndFunctions("if").map(id)[0]).toBe("function:if");
    expect(searchHelpAndFunctions("pmt").map(id)[0]).toBe("function:pmt");
  });

  it("finds a help entry and a function together", () => {
    const ids = searchHelpAndFunctions("debt service coverage").map(id);
    expect(ids[0]).toBe("function:dscr");
  });

  it("filters to the function surface and a family", () => {
    const matches = searchHelpAndFunctions("rate", {
      surfaces: ["function"],
      category: "ratio",
    });
    expect(matches.length).toBeGreaterThan(0);
    expect(
      matches.every(
        (m) => m.doc.surface === "function" && m.doc.category === "ratio"
      )
    ).toBe(true);
  });
});
