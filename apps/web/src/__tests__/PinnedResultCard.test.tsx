import { jest } from "@jest/globals";
import type { PortalResultListResponsePayload } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

type PortalResultWithIncludes =
  PortalResultListResponsePayload["portalResults"][number];

const { render, screen, fireEvent, expectNoAxeViolations } =
  await import("./test-utils");
const { PinnedResultCardUI } =
  await import("../components/PinnedResultCard.component");

const makePinnedResult = (
  overrides: Partial<PortalResultWithIncludes> = {}
): PortalResultWithIncludes => ({
  id: "result-1",
  organizationId: "org-1",
  stationId: "station-1",
  curatedViewId: null,
  connectorEntityId: null,
  portalId: "portal-1",
  messageId: null,
  blockIndex: null,
  name: "Revenue Summary",
  type: "text",
  content: { text: "Total revenue: $1.2M" },
  created: Date.now() - 3600000, // 1 hour ago
  createdBy: "user-1",
  definerPrincipalType: "user",
  definerPrincipalId: "user-1",
  definer: { id: "user-1", displayName: "Test User" },
  mode: "user",
  viewerIsDefiner: true,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: {
    read: true,
    write: true,
    delete: true,
    share: true,
    publish: true,
  },
  ...overrides,
});

// #312: durable viz kinds get their own type icons.
const d3Result = makePinnedResult({
  id: "result-d3",
  name: "Revenue Chart",
  type: "d3",
  content: { program: "api.svg;", rows: [] },
});
const geoResult = makePinnedResult({
  id: "result-geo",
  name: "Parcel Map",
  type: "geo",
  content: { layers: [] },
});

const result1 = makePinnedResult();

// ── PinnedResultCardUI ──────────────────────────────────────────────

describe("PinnedResultCardUI", () => {
  const defaultCardProps = {
    result: result1,
    onUnpin: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // #1070: a pin's tags, from the list's include=tags.
  it("shows the pin's tags", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        {...defaultCardProps}
        result={{
          ...result1,
          tags: [
            {
              id: "tag-1",
              organizationId: "org-1",
              name: "Finance",
              color: "#2563EB",
              description: null,
              sourcePortalId: null,
              created: 1,
              createdBy: "user-1",
              updated: null,
              updatedBy: null,
              deleted: null,
              deletedBy: null,
            },
          ],
        }}
      />
    );
    expect(screen.getByText("Finance")).toBeInTheDocument();
    // Smoke walk (#1070): labelled like the other cards' Tags row.
    expect(screen.getByText("Tags")).toBeInTheDocument();
  });

  it("shows no Tags row for an untagged pin", () => {
    render(<PinnedResultCardUI zone={NY} {...defaultCardProps} />);
    expect(screen.queryByText("Tags")).toBeNull();
  });

  it("should render result name and relative timestamp", () => {
    render(<PinnedResultCardUI zone={NY} {...defaultCardProps} />);
    expect(screen.getByText("Revenue Summary")).toBeInTheDocument();
    expect(screen.getByText("1h ago")).toBeInTheDocument();
  });

  // #794: the card opens its result through its title's link.
  it("links its title to the result", () => {
    render(<PinnedResultCardUI zone={NY} {...defaultCardProps} />);
    expect(
      screen.getByRole("link", { name: "Revenue Summary" })
    ).toHaveAttribute("href", "/portal-results/result-1");
  });

  it("should call onUnpin with result id when unpin button is clicked", () => {
    const onUnpin = jest.fn();
    render(
      <PinnedResultCardUI zone={NY} {...defaultCardProps} onUnpin={onUnpin} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Unpin" }));
    expect(onUnpin).toHaveBeenCalledWith("result-1");
  });

  it("describes Unpin by the card's title", () => {
    render(<PinnedResultCardUI zone={NY} {...defaultCardProps} />);
    expect(
      screen.getByRole("button", { name: "Unpin" })
    ).toHaveAccessibleDescription("Revenue Summary");
  });

  // #640: a shared pin shows its definer's data.
  it("names the definer on a data pin the viewer didn't define", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          type: "data-table",
          viewerIsDefiner: false,
          definer: { id: "u-9", displayName: "Ada Lovelace" },
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByTestId("pinned-result-definer")).toHaveTextContent(
      "Ada Lovelace's"
    );
  });

  it("names no definer on the viewer's own pin, or on a text pin", () => {
    const { rerender } = render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({ type: "data-table", viewerIsDefiner: true })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.queryByTestId("pinned-result-definer")).toBeNull();
    rerender(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({ type: "text", viewerIsDefiner: false })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.queryByTestId("pinned-result-definer")).toBeNull();
  });

  // #1389: a pin of a view or an entity names its source to every reader.
  it("names a view or entity pin's source, or that it was deleted", () => {
    const { unmount } = render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          sourceKind: "curated_view",
          sourceName: "Big deals",
          sourceDeleted: false,
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByTestId("pinned-result-source")).toHaveTextContent(
      "from Big deals"
    );
    unmount();
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          sourceKind: "connector_entity",
          sourceName: "Deals",
          sourceDeleted: true,
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByTestId("pinned-result-source")).toHaveTextContent(
      "Entity deleted"
    );
  });

  it("names no source on a pin of a portal result", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({ sourceKind: "station", sourceName: null })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.queryByTestId("pinned-result-source")).toBeNull();
  });

  it("should render portal name when portalName is provided", () => {
    const result = makePinnedResult({ portalName: "Research Portal" });
    render(
      <PinnedResultCardUI zone={NY} result={result} onUnpin={jest.fn()} />
    );
    expect(screen.getByText("from Research Portal")).toBeInTheDocument();
  });

  it("should not render portal name when portalName is null", () => {
    const result = makePinnedResult({ portalName: null });
    render(
      <PinnedResultCardUI zone={NY} result={result} onUnpin={jest.fn()} />
    );
    expect(screen.queryByText(/from/)).not.toBeInTheDocument();
  });

  it("should not render portal name when portalName is absent", () => {
    const result = makePinnedResult();
    render(
      <PinnedResultCardUI zone={NY} result={result} onUnpin={jest.fn()} />
    );
    expect(screen.queryByText(/from/)).not.toBeInTheDocument();
  });

  // #312: durable viz kinds get their own type icons.
  it("should render a chart icon for d3 results", () => {
    render(
      <PinnedResultCardUI zone={NY} {...defaultCardProps} result={d3Result} />
    );
    expect(screen.getByTestId("InsertChartOutlinedIcon")).toBeInTheDocument();
  });

  it("should render a map icon for geo results", () => {
    render(
      <PinnedResultCardUI zone={NY} {...defaultCardProps} result={geoResult} />
    );
    expect(screen.getByTestId("MapOutlinedIcon")).toBeInTheDocument();
  });
});

describe("PinnedResultCardUI gates (#690)", () => {
  it("shows Unpin on a pin the caller may delete", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult()}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Unpin" })).toBeInTheDocument();
  });

  it("hides Unpin on a pin shared with the caller read-only", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          capabilities: {
            read: true,
            write: false,
            delete: false,
            share: false,
            publish: false,
          },
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Unpin" })).toBeNull();
  });
});

describe("PinnedResultCardUI favorites (#1072)", () => {
  it("renders its title action beside the name, outside the heading", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={result1}
        onUnpin={jest.fn()}
        titleAction={
          <button
            type="button"
            aria-pressed="true"
          >{`Unfavorite ${result1.name}`}</button>
        }
      />
    );
    const star = screen.getByRole("button", {
      name: `Unfavorite ${result1.name}`,
    });
    expect(star).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: result1.name })
    ).not.toContainElement(star);
  });
});

describe("PinnedResultCardUI accessibility", () => {
  it("has no axe violations for a shared, read-only pin", async () => {
    const { container } = render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          id: "result-geo-shared",
          name: "Parcel Map",
          type: "geo",
          content: { layers: [] },
          viewerIsDefiner: false,
          definer: { id: "user-2", displayName: "Other User" },
          capabilities: {
            read: true,
            write: false,
            delete: false,
            share: false,
            publish: false,
          },
        })}
        onUnpin={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });

  // #1248: whose access the data runs with.
  it("labels a group pin and a pin that runs as each viewer", () => {
    const { unmount } = render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          type: "data-table",
          mode: "group",
          viewerIsDefiner: false,
          definer: { id: "g-1", displayName: "Finance analysts" },
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByTestId("pinned-result-definer")).toHaveTextContent(
      "Finance analysts (group)"
    );
    unmount();
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          type: "data-table",
          mode: "viewer",
          viewerIsDefiner: true,
          definer: undefined,
        })}
        onUnpin={jest.fn()}
      />
    );
    expect(screen.getByTestId("pinned-result-definer")).toHaveTextContent(
      "Each viewer"
    );
  });

  it("warns that a pin whose group was deleted shows no data", () => {
    render(
      <PinnedResultCardUI
        zone={NY}
        result={makePinnedResult({
          type: "data-table",
          mode: "group",
          viewerIsDefiner: false,
          definer: { id: "g-1", displayName: "", deleted: true },
        })}
        onUnpin={jest.fn()}
      />
    );
    const chip = screen.getByTestId("pinned-result-definer");
    expect(chip).toHaveTextContent("A deleted group (no data)");
    expect(chip).toHaveClass("MuiChip-colorWarning");
  });
});
