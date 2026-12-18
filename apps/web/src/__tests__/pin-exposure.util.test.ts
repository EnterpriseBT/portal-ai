import { describe, it, expect } from "@jest/globals";

import { exposureLine } from "../utils/pin-exposure.util";

const source = (rowCount: number | null, columnCount = 12) => ({
  key: "invoices",
  label: "Invoices",
  rowCount,
  columnCount,
});

describe("exposureLine (#1248)", () => {
  it("counts what a person's or group's access shows, per source", () => {
    expect(
      exposureLine(
        { mode: "group", sources: [source(21960), source(1, 1)] },
        "Finance analysts"
      )
    ).toBe(
      "Everyone you share this pin with sees its data as Finance analysts sees it: 21,960 rows and 12 columns of Invoices; 1 row and 1 column of Invoices."
    );
  });

  it("says when the rows couldn't be counted, and speaks to the caller as you", () => {
    expect(exposureLine({ mode: "user", sources: [source(null)] }, "you")).toBe(
      "Everyone you share this pin with sees its data as you see it: more rows than could be counted quickly and 12 columns of Invoices."
    );
  });

  it("tells a pin that runs as each viewer that readers see their own", () => {
    expect(exposureLine({ mode: "viewer", sources: [] }, "you")).toBe(
      "Everyone you share this pin with sees only the data they can read themselves."
    );
  });

  it("says nothing before it loads, or with no sources", () => {
    expect(exposureLine(undefined, "you")).toBeNull();
    expect(exposureLine({ mode: "user", sources: [] }, "you")).toBeNull();
  });
});
