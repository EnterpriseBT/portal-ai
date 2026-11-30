import { jest } from "@jest/globals";

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { DashboardViewUI } = await import("../views/Dashboard.view");

// Pure UI: the parts that fetch come in as nodes from the container.
const defaultUIProps = {
  startBox: <form aria-label="Start a portal" />,
  healthCheck: <span>API connected — dev (local)</span>,
  recentPortals: <p>recent portals body</p>,
  favoriteStations: (
    <ul aria-label="Favorite stations">
      <li>
        <h3>Finance Close</h3>
      </li>
    </ul>
  ),
  favoritePins: (
    <ul aria-label="Favorite pins">
      <li>
        <h3>Q3 variance</h3>
      </li>
    </ul>
  ),
  browseByTag: <p>browse by tag body</p>,
  needsAttention: <p>needs attention body</p>,
};

describe("DashboardViewUI", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders one h1, with Recent portals in the workbench", async () => {
    const { container } = render(<DashboardViewUI {...defaultUIProps} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument();
    const workbench = screen.getByTestId("workbench-recent-and-tags");
    expect(workbench).toContainElement(
      screen.getByRole("heading", { name: "Recent portals" })
    );
    expect(workbench).toContainElement(screen.getByText("recent portals body"));
    expect(screen.getByText("API connected — dev (local)")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  // #1081: favorite pin tiles replace the Pinned Results list.
  it("renders Favorite pins under its h2, tiles as h3s, and no Pinned Results list", async () => {
    const { container } = render(<DashboardViewUI {...defaultUIProps} />);
    const h2 = screen.getByRole("heading", { level: 2, name: "Favorite pins" });
    const tile = screen.getByRole("heading", { level: 3, name: "Q3 variance" });
    expect(
      h2.compareDocumentPosition(tile) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Pinned Results" })
    ).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("links Favorite pins to all pinned results", () => {
    render(<DashboardViewUI {...defaultUIProps} />);
    expect(
      screen.getByRole("link", { name: "All pinned results" })
    ).toHaveAttribute("href", "/portal-results");
  });

  // #1083: Needs attention fills the workbench's attention slot.
  it("renders Needs attention in the workbench, linking to all jobs", async () => {
    const { container } = render(<DashboardViewUI {...defaultUIProps} />);
    const slot = screen.getByTestId("workbench-attention");
    expect(slot).toContainElement(
      screen.getByRole("heading", { level: 2, name: "Needs attention" })
    );
    expect(slot).toContainElement(screen.getByText("needs attention body"));
    expect(screen.getByRole("link", { name: "All jobs" })).toHaveAttribute(
      "href",
      "/jobs"
    );
    await expectNoAxeViolations(container);
  });

  // #1082: Browse by tag fills the workbench's tags slot.
  it("renders Browse by tag in the workbench, linking to all tags", async () => {
    const { container } = render(<DashboardViewUI {...defaultUIProps} />);
    const workbench = screen.getByTestId("workbench-recent-and-tags");
    expect(workbench).toContainElement(
      screen.getByRole("heading", { level: 2, name: "Browse by tag" })
    );
    expect(workbench).toContainElement(screen.getByText("browse by tag body"));
    expect(screen.getByRole("link", { name: "All tags" })).toHaveAttribute(
      "href",
      "/tags"
    );
    await expectNoAxeViolations(container);
  });

  it("does not render a default-station line", () => {
    render(<DashboardViewUI {...defaultUIProps} />);
    expect(screen.queryByText(/Default station/i)).not.toBeInTheDocument();
  });

  // #1079: the start box replaces the dashboard's own Open Portal; the
  // header's launcher stays the shell's.
  it("has no Open Portal of its own", () => {
    render(<DashboardViewUI {...defaultUIProps} />);
    expect(
      screen.queryByRole("button", { name: /Open Portal/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("puts the start box in the workbench's start slot, under the h1", () => {
    render(<DashboardViewUI {...defaultUIProps} />);
    const form = screen.getByRole("form", { name: "Start a portal" });
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(
      h1.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByTestId("workbench-recent-and-tags")
    ).not.toContainElement(form);
  });

  // #1080: the favorite stations section, in the workbench's stations slot.
  it("renders Favorite stations under its h2, cards as h3s", async () => {
    const { container } = render(<DashboardViewUI {...defaultUIProps} />);
    const h2 = screen.getByRole("heading", {
      level: 2,
      name: "Favorite stations",
    });
    const card = screen.getByRole("heading", {
      level: 3,
      name: "Finance Close",
    });
    expect(
      h2.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it("keeps the section's see-all as All stations", () => {
    render(<DashboardViewUI {...defaultUIProps} />);
    expect(screen.getByRole("link", { name: "All stations" })).toHaveAttribute(
      "href",
      "/stations"
    );
  });
});
