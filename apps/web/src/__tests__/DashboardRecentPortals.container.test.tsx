import { jest } from "@jest/globals";

const mockPortalsList = jest.fn((_params: unknown) => ({
  data: {
    portals: [
      {
        id: "p1",
        name: "Q3 review",
        stationName: "Sales Ops",
        created: Date.now(),
        lastOpened: Date.now(),
        capabilities: { read: true, write: true, delete: true },
      },
    ],
    total: 1,
  },
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
}));

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { portals: { list: mockPortalsList } },
  queryKeys: {},
}));

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { DashboardRecentPortals } =
  await import("../components/DashboardRecentPortals.component");
const { RECENT_PORTALS_PARAMS } =
  await import("../utils/portal-launcher.context");

describe("DashboardRecentPortals (#1139)", () => {
  it("lists the caller's own latest portals, with the launcher's query", async () => {
    const { container } = render(
      <DashboardRecentPortals onDeletePortal={jest.fn()} />
    );
    // One list everywhere: the header's and the palette's Recent portals
    // read the same query (the caller's own, with stations).
    expect(mockPortalsList).toHaveBeenCalledWith(RECENT_PORTALS_PARAMS);
    expect(RECENT_PORTALS_PARAMS).toMatchObject({
      mine: "true",
      include: "station",
    });
    expect(screen.getByRole("link", { name: /^Q3 review/ })).toHaveAttribute(
      "href",
      "/portals/p1"
    );
    await expectNoAxeViolations(container);
  });
});
