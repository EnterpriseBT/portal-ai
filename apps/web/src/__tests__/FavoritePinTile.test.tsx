/**
 * #1081: one favorite pin on the dashboard. It loads once scrolled into view,
 * renders the pin as its detail page does, and contains its own failures.
 */
import { jest } from "@jest/globals";

let mockInView = false;
jest.unstable_mockModule("../utils/use-in-view.util", () => ({
  UI_INVIEW_MARGIN: "100% 0px",
  useInView: () => mockInView,
}));

let mockDataError: { code: string; message: string } | null = null;
const mockData = jest.fn((_id: string, _options?: { enabled?: boolean }) => ({
  data: undefined,
  error: mockDataError,
}));
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { portalResults: { data: mockData } },
}));

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { registerBlockRenderer } = await import("@portalai/core");
const { FavoritePinTile } =
  await import("../components/FavoritePinTile.component");

let mockThrow = false;
beforeAll(() => {
  registerBlockRenderer("d3", (_block, ctx) => {
    if (mockThrow) throw new Error("chart crashed");
    return <div data-testid="chart-stub">{ctx?.blockRef?.kind}</div>;
  });
});

const chart = {
  id: "pin-1",
  name: "Q3 variance",
  type: "d3" as const,
  content: { program: "api.svg;", pipeline: { sql: "SELECT 1" } },
  created: 1_000,
};
const text = {
  id: "pin-2",
  name: "Notes",
  type: "text" as const,
  content: "Plain notes" as unknown as Record<string, unknown>,
  created: 1_000,
};

let consoleError: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  mockInView = false;
  mockThrow = false;
  mockDataError = null;
  mockData.mockClear();
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("FavoritePinTile", () => {
  it("shows its loading frame and makes no data request until in view", () => {
    render(<FavoritePinTile result={chart} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading Q3 variance…"
    );
    expect(screen.queryByTestId("chart-stub")).toBeNull();
    expect(mockData).not.toHaveBeenCalled();
  });

  it("renders the pin once in view, reading data for a data pin only", async () => {
    mockInView = true;
    const { container, unmount } = render(<FavoritePinTile result={chart} />);
    expect(screen.getByTestId("chart-stub")).toHaveTextContent("pin");
    expect(mockData).toHaveBeenCalledWith("pin-1", { enabled: true });
    await expectNoAxeViolations(container);
    unmount();

    mockData.mockClear();
    render(<FavoritePinTile result={text} />);
    expect(screen.getByText("Plain notes")).toBeInTheDocument();
    expect(mockData).toHaveBeenCalledWith("pin-2", { enabled: false });
  });

  // #1138: the tile sits under the dashboard section's h2, so an answer's
  // markdown headings start at h3.
  it("starts the pin's headings at h3", () => {
    mockInView = true;
    registerBlockRenderer("heading-probe", (_block, ctx) => (
      <div data-testid="heading-base">{String(ctx?.headingBase)}</div>
    ));
    render(
      <FavoritePinTile result={{ ...chart, type: "heading-probe" as never }} />
    );
    expect(screen.getByTestId("heading-base")).toHaveTextContent("3");
  });

  it("keeps its content after scrolling away", () => {
    mockInView = true;
    const { rerender } = render(<FavoritePinTile result={chart} />);
    mockInView = false;
    rerender(<FavoritePinTile result={chart} />);
    expect(screen.getByTestId("chart-stub")).toBeInTheDocument();
  });

  it("shows the detail page's notice for a pin with no data", () => {
    mockInView = true;
    mockDataError = {
      code: "PORTAL_RESULT_DATA_UNAVAILABLE",
      message: "This pin's data isn't available.",
    };
    render(<FavoritePinTile result={chart} />);
    expect(screen.getByTestId("pinned-data-unavailable")).toHaveTextContent(
      "This pin's data isn't available."
    );
  });

  it("contains a crash, and Retry remounts the content", async () => {
    const user = userEvent.setup();
    mockInView = true;
    mockThrow = true;
    const { container } = render(<FavoritePinTile result={chart} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load this result."
    );
    await expectNoAxeViolations(container);
    mockThrow = false;
    await user.click(screen.getByRole("button", { name: /Retry/ }));
    expect(await screen.findByTestId("chart-stub")).toBeInTheDocument();
  });

  it("caps its body as a named region", () => {
    mockInView = true;
    render(<FavoritePinTile result={chart} />);
    expect(
      screen.getByRole("region", { name: "Q3 variance content" })
    ).toContainElement(screen.getByTestId("chart-stub"));
  });

  // #1081 code review: a row's tiles share its height through the wrapper.
  it("passes the grid row's height through to its card", () => {
    mockInView = true;
    render(<FavoritePinTile result={text} />);
    const card = screen.getByTestId("pin-tile-pin-2");
    expect(getComputedStyle(card).height).toBe("100%");
    expect(getComputedStyle(card.parentElement!).height).toBe("100%");
  });
});
