import { withDataRefusal } from "../utils/pin-access-label.util";

describe("withDataRefusal (#1248)", () => {
  const groupPin = {
    mode: "group" as const,
    definer: { id: "g-1", displayName: "Finance analysts" },
  };

  it("marks a group pin's group deleted when its data says so", () => {
    expect(withDataRefusal(groupPin, "group-deleted")).toEqual({
      mode: "group",
      definer: { id: "g-1", displayName: "Finance analysts", deleted: true },
    });
  });

  it("leaves the pin as it is for any other answer", () => {
    for (const refusal of [null, "access-lost", "unavailable"] as const) {
      expect(withDataRefusal(groupPin, refusal)).toBe(groupPin);
    }
  });

  it("leaves a pin that doesn't run as a group as it is", () => {
    const userPin = {
      mode: "user" as const,
      definer: { id: "u-1", displayName: "Ada" },
    };
    expect(withDataRefusal(userPin, "group-deleted")).toBe(userPin);
  });

  it("returns a pin already marked deleted unchanged", () => {
    const gone = {
      ...groupPin,
      definer: { ...groupPin.definer, deleted: true },
    };
    expect(withDataRefusal(gone, "group-deleted")).toBe(gone);
  });
});
