import { describe, it, expect } from "@jest/globals";

import { pinSourceLine, pinSourceText } from "../utils/pin-source.util";

const row = (over: Record<string, unknown>) => ({
  curatedViewId: null,
  connectorEntityId: null,
  sourceName: null,
  sourceDeleted: false,
  sourceReadable: false,
  ...over,
});

describe("pinSourceLine (#1389)", () => {
  it("has none for a pin of a portal result", () => {
    expect(pinSourceLine(row({}))).toBeNull();
  });

  it("links a readable view or entity to its page", () => {
    expect(
      pinSourceLine(
        row({ curatedViewId: "v1", sourceName: "Big", sourceReadable: true })
      )
    ).toEqual({
      kind: "curated_view",
      name: "Big",
      deleted: false,
      href: "/views/v1",
    });
    expect(
      pinSourceLine(
        row({
          connectorEntityId: "e1",
          sourceName: "Deals",
          sourceReadable: true,
        })
      )?.href
    ).toBe("/entities/e1");
  });

  it("links neither an unreadable nor a deleted source", () => {
    expect(
      pinSourceLine(row({ curatedViewId: "v1", sourceName: "Big" }))?.href
    ).toBeNull();
    const deleted = pinSourceLine(
      row({
        connectorEntityId: "e1",
        sourceName: "Deals",
        sourceDeleted: true,
        sourceReadable: true,
      })
    )!;
    expect(deleted.href).toBeNull();
    expect(pinSourceText(deleted)).toBe("Entity deleted");
  });
});
