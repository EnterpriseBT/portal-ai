/**
 * #1123: the favorite pins UI. #1081: its container on the dashboard, reading
 * the caller's newest favorite pins and rendering each as a live tile.
 */
import { jest } from "@jest/globals";

type Query = {
  data?: { portalResults: unknown[]; total: number };
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  refetch: () => void;
};
const mockRefetch = jest.fn();
let mockQuery: Query;
const mockList = jest.fn((_params: unknown) => mockQuery);

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { portalResults: { list: mockList } },
}));
// Each tile is FavoritePinTile; here only which tiles render matters.
jest.unstable_mockModule("../components/FavoritePinTile.component", () => ({
  FavoritePinTile: ({ result }: { result: { id: string; name: string } }) => (
    <article data-testid={`tile-${result.id}`}>
      <h3>{result.name}</h3>
    </article>
  ),
}));

const { expectNoAxeViolations, render, screen, within } =
  await import("./test-utils");
const { expectEmptyListHelp } = await import("./empty-list-help.assert");
const userEvent = (await import("@testing-library/user-event")).default;
const { FavoritePins, FavoritePinsUI } =
  await import("../components/FavoritePins.component");

const item = (n: number) => ({
  pin: { id: `r${n}`, title: `Pin ${n}` },
  status: "ready" as const,
  content: <p>Content {n}</p>,
});

describe("FavoritePinsUI", () => {
  it("renders a tile per pin with its content", async () => {
    const { container } = render(<FavoritePinsUI pins={[item(1), item(2)]} />);
    const list = screen.getByRole("list", { name: "Favorite pins" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Content 2")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("shows at most six by default", () => {
    render(<FavoritePinsUI pins={[1, 2, 3, 4, 5, 6, 7, 8].map(item)} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.queryByText("Pin 7")).not.toBeInTheDocument();
  });

  it("honours a smaller max", () => {
    render(<FavoritePinsUI pins={[1, 2, 3].map(item)} max={2} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("says how to fill an empty section and links to Help", async () => {
    const { container } = render(<FavoritePinsUI pins={[]} />);
    expect(screen.getByText("No favorite pins yet")).toBeInTheDocument();
    // #1148: its sentence and a link to Help.
    expectEmptyListHelp("favoritePins");
    // #1150: under the section's h2, not beside it.
    expect(
      screen.getByRole("heading", { level: 3, name: "No favorite pins yet" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  // #1081: the dashboard's container renders each tile itself.
  it("renders each tile through renderTile when given", () => {
    render(
      <FavoritePinsUI
        pins={[item(1), item(2)]}
        renderTile={(it) => <p key={it.pin.id}>Custom {it.pin.title}</p>}
      />
    );
    expect(screen.getByText("Custom Pin 1")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("renders PinTileUI by default", () => {
    render(<FavoritePinsUI pins={[item(1)]} />);
    expect(
      screen.getByRole("heading", { level: 3, name: "Pin 1" })
    ).toBeInTheDocument();
  });
});

// ── Container ────────────────────────────────────────────────────────

const row = (n: number) => ({
  id: `p${n}`,
  name: `Pin ${n}`,
  type: "d3",
  content: { program: "api.svg;", pipeline: { sql: "SELECT 1" } },
  created: n,
});
const loaded = (rows: unknown[]): Query => ({
  data: { portalResults: rows, total: rows.length },
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
  refetch: mockRefetch,
});

describe("FavoritePins (#1081)", () => {
  beforeEach(() => {
    mockList.mockClear();
    mockRefetch.mockClear();
    mockQuery = loaded([row(2), row(1)]);
  });

  it("asks for the caller's six newest favorite pins", () => {
    render(<FavoritePins />);
    expect(mockList).toHaveBeenCalledWith({
      favorite: "true",
      sortBy: "created",
      sortOrder: "desc",
      limit: 6,
      offset: 0,
    });
  });

  it("renders a live tile per pin, named by the pin", async () => {
    const { container } = render(<FavoritePins />);
    const list = screen.getByRole("list", { name: "Favorite pins" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByTestId("tile-p2")).toHaveTextContent("Pin 2");
    await expectNoAxeViolations(container);
  });

  it("shows the empty state when there are none", () => {
    mockQuery = loaded([]);
    render(<FavoritePins />);
    expect(screen.getByText("No favorite pins yet")).toBeInTheDocument();
  });

  it("shows the shared loading state", () => {
    mockQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
      refetch: mockRefetch,
    };
    render(<FavoritePins />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("shows an inline error with Retry", async () => {
    const user = userEvent.setup();
    mockQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("Failed to list pinned results"),
      refetch: mockRefetch,
    };
    render(<FavoritePins />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Failed to list pinned results"
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalled();
  });
});
