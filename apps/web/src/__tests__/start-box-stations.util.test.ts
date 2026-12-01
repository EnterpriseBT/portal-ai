import {
  RECENT_PORTALS_GROUP,
  SUGGESTED_PORTALS_LIMIT,
  suggestPortals,
} from "../utils/start-box-stations.util";

const portal = (id: string, stationName: string | null) => ({
  id,
  name: `Portal ${id}`,
  stationName,
});

describe("suggestPortals (#1139)", () => {
  it("suggests the caller's latest portals, at most three, under Recent portals", () => {
    expect(SUGGESTED_PORTALS_LIMIT).toBe(3);
    const suggested = suggestPortals([
      portal("p1", "Sales"),
      portal("p2", "Ops"),
      portal("p3", "Sales"),
      portal("p4", "Finance"),
    ]);
    expect(suggested).toEqual([
      {
        id: "p1",
        name: "Portal p1",
        stationName: "Sales",
        group: RECENT_PORTALS_GROUP,
      },
      {
        id: "p2",
        name: "Portal p2",
        stationName: "Ops",
        group: RECENT_PORTALS_GROUP,
      },
      {
        id: "p3",
        name: "Portal p3",
        stationName: "Sales",
        group: RECENT_PORTALS_GROUP,
      },
    ]);
    expect(RECENT_PORTALS_GROUP).toBe("Recent portals");
  });

  it("skips a portal whose station is gone or unreadable", () => {
    expect(
      suggestPortals([portal("p1", null), portal("p2", "Ops")]).map((p) => p.id)
    ).toEqual(["p2"]);
  });

  it("suggests nothing without portals", () => {
    expect(suggestPortals([])).toEqual([]);
  });
});
