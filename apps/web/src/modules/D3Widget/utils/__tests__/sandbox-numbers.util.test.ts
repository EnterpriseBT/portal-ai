import { sandboxNumbers } from "../sandbox-numbers.util";

describe("sandboxNumbers (#1349)", () => {
  it("takes a handle's numeric columns and its unit columns' displays", () => {
    const numbers = sandboxNumbers({
      schema: [
        { name: "name", type: "text", unit: null, scale: null },
        {
          name: "rent",
          type: "numeric",
          unit: "USD",
          scale: 2,
          currency: "USD",
        },
        { name: "n", type: "bigint", unit: null, scale: null },
      ],
    });
    expect(numbers.columns).toEqual(["rent", "n"]);
    expect(Object.keys(numbers.displays)).toEqual(["rent"]);
    expect(numbers.displays.rent.unit?.currency).toBe("USD");
  });

  it("takes an inline result's number columns", () => {
    const numbers = sandboxNumbers({
      numberColumns: {
        total: { unit: null, scale: null },
        area: { unit: "sq ft", scale: 0 },
      },
    });
    expect(numbers.columns).toEqual(["total", "area"]);
    expect(numbers.displays.area.unit?.named?.suffix).toBe("sq ft");
  });

  it("is empty without either", () => {
    expect(sandboxNumbers({})).toEqual({ columns: [], displays: {} });
  });
});
