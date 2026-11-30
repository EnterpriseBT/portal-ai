const { expectNoAxeViolations, render, screen, within } =
  await import("./test-utils");
const { DashboardWorkbenchUI } =
  await import("../components/DashboardWorkbench.component");
const { BrowseByTagUI } = await import("../components/BrowseByTag.component");
const { DashboardRecentPortalsUI } =
  await import("../components/DashboardRecentPortals.component");
const { FavoritePinsUI } = await import("../components/FavoritePins.component");
const { FavoriteStationsUI } =
  await import("../components/FavoriteStations.component");
const { NeedsAttentionUI } =
  await import("../components/NeedsAttention.component");
const { StartBoxUI } = await import("../components/StartBox.component");

const noop = () => undefined;
const sections = (empty: boolean) => ({
  start: (
    <StartBoxUI
      stations={empty ? [] : [{ id: "s1", name: "Finance", favorite: true }]}
      initialStationId={empty ? null : "s1"}
      pending={false}
      serverError={null}
      onStart={noop}
    />
  ),
  stations: (
    <FavoriteStationsUI
      items={
        empty
          ? []
          : [{ station: { id: "s1", name: "Finance" }, lastActivity: null }]
      }
      onLaunch={noop}
    />
  ),
  pins: (
    <FavoritePinsUI
      pins={
        empty
          ? []
          : [
              {
                pin: { id: "r1", title: "Q3" },
                status: "ready",
                content: <p>Q3 chart</p>,
              },
            ]
      }
    />
  ),
  recent: (
    <DashboardRecentPortalsUI
      portals={
        empty
          ? []
          : [
              {
                id: "p1",
                name: "Variance",
                stationName: "Finance",
                created: Date.now(),
                lastOpened: null,
              },
            ]
      }
    />
  ),
  tags: (
    <BrowseByTagUI
      tags={
        empty
          ? []
          : [{ tag: { id: "t1", name: "Finance", color: null }, count: 3 }]
      }
      selectedTagId={null}
      onSelectTag={noop}
    />
  ),
  attention: (
    <NeedsAttentionUI
      jobs={
        empty
          ? []
          : [
              {
                id: "j1",
                type: "connector_sync",
                status: "failed",
                where: "CRM",
                updated: Date.now(),
              },
            ]
      }
    />
  ),
});

const body = (name: string) => <p>{name} body</p>;
const ALL = {
  start: body("start"),
  stations: body("stations"),
  pins: body("pins"),
  recent: body("recent"),
  tags: body("tags"),
  attention: body("attention"),
};

describe("DashboardWorkbenchUI", () => {
  it("renders one h1, the start box, then the sections as h2s in workbench order", async () => {
    const { container } = render(<DashboardWorkbenchUI {...ALL} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      "Favorite stations",
      "Recent portals",
      "Favorite pins",
      "Browse by tag",
      "Needs attention",
    ]);
    expect(screen.getByText("attention body")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  // #1150: stations and portals first, side by side; tags and attention last.
  it("puts Recent portals beside Favorite stations, above the pins", () => {
    render(<DashboardWorkbenchUI {...ALL} />);
    const h2 = (name: string) =>
      screen.getByRole("heading", { level: 2, name });
    const stations = screen.getByTestId("workbench-stations");
    const recent = screen.getByTestId("workbench-recent");
    expect(stations).toContainElement(h2("Favorite stations"));
    expect(recent).toContainElement(h2("Recent portals"));
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    // Reading order follows the layout: left, then right, row by row.
    expect(follows(stations, recent)).toBe(true);
    expect(follows(recent, h2("Favorite pins"))).toBe(true);
    expect(
      follows(h2("Favorite pins"), screen.getByTestId("workbench-tags"))
    ).toBe(true);
    expect(
      follows(
        screen.getByTestId("workbench-tags"),
        screen.getByTestId("workbench-attention")
      )
    ).toBe(true);
  });

  it("marks Needs attention with a warning icon (#1148)", () => {
    render(<DashboardWorkbenchUI {...ALL} />);
    const attention = screen.getByTestId("workbench-attention");
    expect(within(attention).getByTestId("WarningIcon")).toBeInTheDocument();
    expect(within(attention).queryByTestId("WorkIcon")).toBeNull();
  });

  // #1150 review variant, removed once an order is picked.
  it("can put Recent portals first, keeping reading order and layout together", () => {
    render(<DashboardWorkbenchUI {...ALL} portalsFirst />);
    const stations = screen.getByTestId("workbench-stations");
    const recent = screen.getByTestId("workbench-recent");
    expect(
      recent.compareDocumentPosition(stations) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("gives a section the full row when its partner is absent", () => {
    render(
      <DashboardWorkbenchUI
        recent={body("recent")}
        attention={body("attention")}
      />
    );
    expect(screen.queryByTestId("workbench-stations")).toBeNull();
    expect(screen.queryByTestId("workbench-tags")).toBeNull();
    expect(screen.getByTestId("workbench-recent")).toBeInTheDocument();
    expect(screen.getByTestId("workbench-attention")).toBeInTheDocument();
  });

  it("links each favorites section to its list, and Recent portals nowhere", () => {
    render(<DashboardWorkbenchUI {...ALL} />);
    expect(screen.getByRole("link", { name: "All stations" })).toHaveAttribute(
      "href",
      "/stations"
    );
    expect(
      screen.getByRole("link", { name: "All pinned results" })
    ).toHaveAttribute("href", "/portal-results");
    expect(screen.getByRole("link", { name: "All tags" })).toHaveAttribute(
      "href",
      "/tags"
    );
    expect(screen.getByRole("link", { name: "All jobs" })).toHaveAttribute(
      "href",
      "/jobs"
    );
    expect(screen.queryByRole("link", { name: /portals/i })).toBeNull();
  });

  it("leaves out a section whose slot isn't given", async () => {
    const { container } = render(
      <DashboardWorkbenchUI recent={body("recent")} />
    );
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    ).toEqual(["Recent portals"]);
    await expectNoAxeViolations(container);
  });

  it.each([
    ["populated", false],
    ["new org (every section empty)", true],
  ])("has no axe violations with real sections: %s", async (_label, empty) => {
    const { container } = render(<DashboardWorkbenchUI {...sections(empty)} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("form", { name: "Start a portal" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders the header's action and content", () => {
    render(
      <DashboardWorkbenchUI
        headerAction={<button type="button">Open Portal</button>}
        headerContent={<p>API connected — dev (local)</p>}
      />
    );
    expect(
      screen.getByRole("button", { name: "Open Portal" })
    ).toBeInTheDocument();
    expect(screen.getByText("API connected — dev (local)")).toBeInTheDocument();
  });
});
