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
const { ApiError } = await import("../utils/api.util");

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

// A request that fails answers its error, with no data.
let ERRORS: Record<string, InstanceType<typeof ApiError>> = {};
const refetches = new Map<string, jest.Mock>();

beforeEach(() => {
  jest.useFakeTimers();
  ERRORS = {};
  refetches.clear();
  const results = new Map<string, unknown>();
  mockHandleSnapshot.mockImplementation((...args: unknown[]) => {
    const key = k(args[1] as Record<string, unknown>);
    if (!results.has(key)) {
      const refetch = jest.fn();
      refetches.set(key, refetch);
      results.set(key, {
        data: ERRORS[key] ? undefined : PAGES[key],
        isPlaceholderData: false,
        isFetching: false,
        error: ERRORS[key] ?? null,
        refetch,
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

  it("keeps the table and its search when a search is refused for now, offering Retry", async () => {
    const limited = { offset: 0, limit: 10, search: "y" };
    ERRORS[k(limited)] = new ApiError(
      "Too many table page requests. Try again in 15 seconds.",
      "PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED",
      429
    );
    const { container } = render(
      <VisualDataTable label="Data for Sales" source={source} />
    );
    const box = screen.getByRole("textbox", { name: "Search Data for Sales" });
    fireEvent.change(box, { target: { value: "y" } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(asked().at(-1)).toEqual(limited);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Too many table page requests"
    );
    // The table and the reader's search stay, so the search can be edited.
    expect(
      screen.getByRole("table", { name: "Data for Sales" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Search Data for Sales" })
    ).toHaveValue("y");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetches.get(k(limited))).toHaveBeenCalled();
    jest.useRealTimers();
    await expectNoAxeViolations(container);
  });

  it("says a later page's own failure after a sort was dropped", async () => {
    ERRORS[k({ offset: 0, limit: 10, sortBy: "v", sortDir: "asc" })] =
      new ApiError(
        "Can't sort by v: it isn't a column of this result.",
        "PORTAL_SQL_INVALID_QUERY",
        400
      );
    ERRORS[k({ offset: 10, limit: 10 })] = new ApiError(
      "Too many table page requests. Try again in 15 seconds.",
      "PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED",
      429
    );
    const { container } = render(
      <VisualDataTable label="Data for Sales" source={source} />
    );
    fireEvent.click(screen.getByRole("button", { name: "v" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Can't sort by v");
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    // The page's own failure, with Retry, not the old sort's reason.
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Too many table page requests"
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetches.get(k({ offset: 10, limit: 10 }))).toHaveBeenCalled();
    jest.useRealTimers();
    await expectNoAxeViolations(container);
  });

  it("replaces the table when access is lost after a sort was dropped", () => {
    ERRORS[k({ offset: 0, limit: 10, sortBy: "v", sortDir: "asc" })] =
      new ApiError(
        "Can't sort by v: it isn't a column of this result.",
        "PORTAL_SQL_INVALID_QUERY",
        400
      );
    ERRORS[k({ offset: 10, limit: 10 })] = new ApiError(
      "You don't have permission to read this view.",
      "PERMISSION_DENIED",
      403
    );
    render(<VisualDataTable label="Data for Sales" source={source} />);
    fireEvent.click(screen.getByRole("button", { name: "v" }));
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You don't have permission to read this view."
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("replaces the table when its first page fails", () => {
    ERRORS[k({ offset: 0, limit: 10 })] = new ApiError(
      "The query timed out.",
      "PORTAL_SQL_TIMEOUT",
      503
    );
    render(<VisualDataTable label="Data for Sales" source={source} />);
    expect(screen.getByRole("alert")).toHaveTextContent("The query timed out.");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
