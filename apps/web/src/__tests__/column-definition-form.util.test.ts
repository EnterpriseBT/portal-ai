import { scaleChangeMessage } from "../utils/column-definition-form.util";

describe("scaleChangeMessage (#1349)", () => {
  it("says stored values are being re-checked", () => {
    expect(scaleChangeMessage({ pendingEntityIds: [] })).toBe(
      "Decimal places saved. Stored values are being re-checked."
    );
  });

  it("counts the entities another job held, and how to catch them up", () => {
    expect(scaleChangeMessage({ pendingEntityIds: ["e1"] })).toMatch(
      /^Decimal places saved, but 1 entity was busy .* Revalidate their records/
    );
    expect(scaleChangeMessage({ pendingEntityIds: ["e1", "e2"] })).toMatch(
      /but 2 entities were busy/
    );
  });
});
