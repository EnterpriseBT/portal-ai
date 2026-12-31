import { describe, it, expect } from "@jest/globals";

import { entityOptionsFromWorkbook } from "../utils/layout-plan-mapping.util";

// The regression cases for #1480's sheet keys. They import only what the source
// before the fix exports, so they load there and fail on an assertion.
describe("entityOptionsFromWorkbook — sheet entity keys (#1480)", () => {
  const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
  const sheet = (id: string, name: string) => ({
    id,
    name,
    rowCount: 1,
    colCount: 1,
    cells: [["x"]],
  });

  it("gives a tab with punctuation a valid key, not its sheet id, labelled with the tab's name", () => {
    const [option] = entityOptionsFromWorkbook({
      sheets: [sheet("sheet_0_q3-sales", "Q3-Sales")],
    });
    expect(option!.value).toMatch(KEY_PATTERN);
    expect(option!.value.length).toBeLessThanOrEqual(58);
    expect(option!.value).not.toBe("sheet_0_q3-sales");
    expect(option!.label).toBe("Q3-Sales");
  });

  it("gives a tab named with a leading digit, or with nothing usable, a valid key", () => {
    const options = entityOptionsFromWorkbook({
      sheets: [sheet("sheet_0_2024", "2024"), sheet("sheet_1_!!!", "!!!")],
    });
    expect(options.map((o) => o.value)).toEqual(["f_2024", "field"]);
  });

  it("#1481: folds a tab name's accents into its key, as every create form does", () => {
    const [option] = entityOptionsFromWorkbook({
      sheets: [sheet("sheet_0_cafe", "Café Sales")],
    });
    expect(option!.value).toBe("cafe_sales");
    expect(option!.label).toBe("Café Sales");
  });
});
