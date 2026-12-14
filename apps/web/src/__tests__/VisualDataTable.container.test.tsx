import { jest } from "@jest/globals";

// #1305: Show data reads a handle through the table's pager, so it pages
// past the saved rows by cursor and searches and sorts the whole result.
const mockHandleSnapshot = jest.fn<(...a: unknown[]) => unknown>();
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { portalSql: { handleSnapshot: mockHandleSnapshot } },
  queryKeys: {},
}));

const { act, render, screen, fireEvent, expectNoAxeViolations } =
  await import("./test-utils");
const { VisualDataTable } =
  await import("../components/VisualDataTable.component");

const page = (
  prefix: string,
  offset: number,
  count: number,
  over: Record<string, unknown> = {}
) => ({
  rows: Array.from({ length: count }, (_, i) => ({
    v: `${prefix} ${offset + i}`,
  })),
  total: 20,
  offset,
  limit: 10,
  range: { from: offset + 1, to: offset + count },
  truncated: true,
  matchedCount: 25,
  matchedCountExact: true,
  continuable: true,
  nextCursor: null,
  ...over,
});
const k = (p: Record<string, unknown>) => JSON.stringify(p);
const PAGES: Record<string, unknown> = {
  [k({ offset: 0, limit: 10 })]: page("row", 0, 10),
  [k({ offset: 10, limit: 10 })]: page("row", 10, 10, { nextCursor: "c1" }),
  [k({ cursor: "c1", limit: 10 })]: page("row", 20, 5),
  [k({ offset: 0, limit: 10, search: "x" })]: page("x", 0, 3, {
    total: 3,
    matchedCount: 3,
    truncated: false,
    continuable: false,
  }),
  [k({ offset: 0, limit: 10, sortBy: "v", sortDir: "asc" })]: page("up", 0, 10),
};

beforeEach(() => {
  jest.useFakeTimers();
  const results = new Map<string, unknown>();
  mockHandleSnapshot.mockImplementation((...args: unknown[]) => {
    const key = k(args[1] as Record<string, unknown>);
    if (!results.has(key)) {
      results.set(key, {
        data: PAGES[key],
        isPlaceholderData: false,
        isFetching: false,
        error: null,
        refetch: jest.fn(),
      });
    }
    return results.get(key);
  });
});
afterEach(() => jest.useRealTimers());

const asked = () =>
  mockHandleSnapshot.mock.calls.map((c) => c[1] as Record<string, unknown>);

describe("VisualDataTable (Show data) over a handle (#1305)", () => {
  const source = {
    kind: "handle" as const,
    handleId: "qh-chart",
    truncated: true,
  };

  it("pages past the saved rows by cursor", () => {
    render(<VisualDataTable label="Data for Sales" source={source} />);
    const next = () =>
      fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    next();
    next();
    expect(asked().at(-1)).toEqual({ cursor: "c1", limit: 10 });
    expect(screen.getByText("row 20")).toBeInTheDocument();
  });

  it("searches and sorts the whole result on the server", async () => {
    const { container } = render(
      <VisualDataTable label="Data for Sales" source={source} />
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search Data for Sales" }),
      { target: { value: "x" } }
    );
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText("x 0")).toBeInTheDocument();
    expect(screen.getByText("1–3 of 3")).toBeInTheDocument();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search Data for Sales" }),
      { target: { value: "" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "v" }));
    expect(asked().at(-1)).toEqual({
      offset: 0,
      limit: 10,
      sortBy: "v",
      sortDir: "asc",
    });
    expect(screen.getByText("up 0")).toBeInTheDocument();
    jest.useRealTimers();
    await expectNoAxeViolations(container);
  });
});
