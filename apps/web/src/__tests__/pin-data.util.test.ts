import { describe, it, expect } from "@jest/globals";

import { isPinDataRefusal, pinDataRefusal } from "../utils/pin-data.util";

describe("pinDataRefusal", () => {
  it.each([
    ["PORTAL_RESULT_NOT_REEXECUTABLE", "not-reexecutable"],
    ["PORTAL_RESULT_DEFINER_ACCESS_LOST", "access-lost"],
    // #1248: a pin that runs as a deleted group.
    ["PORTAL_RESULT_DEFINER_GROUP_DELETED", "group-deleted"],
    ["PORTAL_RESULT_DATA_UNAVAILABLE", "unavailable"],
  ])("reads %s as a state of the pin", (code, refusal) => {
    expect(pinDataRefusal({ code })).toBe(refusal);
    expect(isPinDataRefusal({ code })).toBe(true);
  });

  it("treats anything else as a failed request, so it retries", () => {
    expect(pinDataRefusal({ code: "PORTAL_SQL_TIMEOUT" })).toBeNull();
    expect(isPinDataRefusal(null)).toBe(false);
  });
});
