import { jest } from "@jest/globals";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";

// The container reads rows from the SDK for handle-backed content and drives
// its freshness from useWidgetRefresh — both mocked so these cases stay at the
// module boundary (no auth, no react-query provider).
const mockHandleSnapshot = jest.fn<(...a: unknown[]) => unknown>();
jest.unstable_mockModule("../../../api/sdk", () => ({
  sdk: { portalSql: { handleSnapshot: mockHandleSnapshot } },
  queryKeys: {},
}));

const mockUseWidgetRefresh = jest.fn<(...a: unknown[]) => unknown>();
jest.unstable_mockModule("../../../utils/use-widget-refresh.util", () => ({
  useWidgetRefresh: mockUseWidgetRefresh,
}));

const { TableWidget, TableWidgetUI } = await import("../TableWidget.component");
const { expectNoAxeViolations } = await import("../../../__tests__/test-utils");

const REFRESH_IDLE = {
  fresh: null,
  isRefreshing: false,
  error: null,
  notRefreshable: false,
  unavailable: false,
  lastUpdatedAt: null,
  refresh: jest.fn(),
};

const rows = [
  { name: "North Ridge", acres: 412 },
  { name: "Cedar Flat", acres: 388 },
];

/** A whole page of a handle, as the route answers it (#1267). */
const pageOf = (over: Record<string, unknown> = {}) => ({
  rows,
  total: rows.length,
  offset: 0,
  limit: 100,
  range: { from: 1, to: rows.length },
  truncated: false,
  continuable: false,
  nextCursor: null,
  ...over,
});
const SMALL_PAGE = pageOf();

beforeEach(() => {
  jest.clearAllMocks();
  mockUseWidgetRefresh.mockReturnValue({ ...REFRESH_IDLE });
  mockHandleSnapshot.mockReturnValue({
    data: SMALL_PAGE,
    isPlaceholderData: false,
    isFetching: false,
    error: null,
    refetch: jest.fn(),
  });
});

// ── Pure UI ──────────────────────────────────────────────────────────

describe("TableWidgetUI", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <TableWidgetUI
        columns={["name", "acres"]}
        rows={rows}
        lastUpdatedAt={Date.now()}
        canRefresh
        onRefresh={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("renders columns and rows", () => {
    render(<TableWidgetUI columns={["name", "acres"]} rows={rows} />);
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
    expect(screen.getByText("412")).toBeInTheDocument();
  });

  it("renders the freshness cue and refresh button", () => {
    const onRefresh = jest.fn();
    render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        lastUpdatedAt={Date.now()}
        canRefresh
        onRefresh={onRefresh}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh table" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("renders the degraded chip while keeping the rows on screen", () => {
    render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        lastUpdatedAt={Date.now() - 60_000}
        canRefresh
        degraded
        onRefresh={jest.fn()}
      />
    );
    expect(screen.getByTestId("widget-freshness-degraded")).toBeInTheDocument();
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
  });

  it("renders the cue with no refresh button when notRefreshable", () => {
    render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        lastUpdatedAt={Date.now()}
        canRefresh
        notRefreshable
        onRefresh={jest.fn()}
      />
    );
    expect(screen.getByTestId("widget-freshness-updated")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh table" })).toBeNull();
  });

  // #1267: the table pages every row it can; it says when it can't.
  const PAGING = {
    total: 1_234_567,
    page: 0,
    rowsPerPage: 100,
    onPageChange: jest.fn(),
    onRowsPerPageChange: jest.fn(),
  };

  it("pages on the server, with the notice's line reserved", () => {
    render(<TableWidgetUI columns={["name"]} rows={rows} paging={PAGING} />);
    expect(screen.getByText("1–100 of 1,234,567")).toBeInTheDocument();
    expect(
      screen.getByTestId("table-widget-partial-notice")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("table-search")).toBeNull();
  });

  it("says when the table can't page past its saved rows", async () => {
    const note =
      "Showing the first 100,000 of 1,234,567 rows. The rest can't be paged here.";
    const { container } = render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        paging={PAGING}
        partialNote={note}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(note);
    await expectNoAxeViolations(container);
  });

  it("shows a page error with Retry, keeping the rows", async () => {
    const onRetryPage = jest.fn();
    const { container } = render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        paging={PAGING}
        pageError="This page didn't load."
        onRetryPage={onRetryPage}
      />
    );
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This page didn't load."
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryPage).toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it("offers no Retry when the page can't be tried again", () => {
    render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        paging={PAGING}
        pageError="You don't have permission to read this."
      />
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("says the rows now come from a fresh run", () => {
    render(<TableWidgetUI columns={["name"]} rows={rows} renewed />);
    expect(screen.getByTestId("table-widget-renewed")).toHaveTextContent(
      "Rows now come from a fresh run."
    );
  });

  it("searches and sorts in hand without paging", () => {
    render(<TableWidgetUI columns={["name"]} rows={rows} />);
    expect(screen.queryByTestId("table-widget-partial-notice")).toBeNull();
  });

  it("renders the codegen-fallback message when present", () => {
    render(
      <TableWidgetUI
        columns={["name"]}
        rows={rows}
        message="Couldn't generate the visualization; showing the query result as a table."
      />
    );
    expect(screen.getByTestId("table-widget-message")).toHaveTextContent(
      /Couldn't generate/
    );
  });

  it("renders an error instead of the table", () => {
    render(<TableWidgetUI columns={[]} rows={[]} error="handle expired" />);
    expect(screen.getByTestId("table-widget-error")).toHaveTextContent(
      "handle expired"
    );
  });

  it("renders a loading state", () => {
    render(<TableWidgetUI columns={[]} rows={[]} loading rowCount={9} />);
    expect(screen.getByTestId("table-widget-loading")).toBeInTheDocument();
  });

  /**
   * The sharpest hazard in #349. `QueryResultDataBlockUI` rendered its rows by
   * constructing a synthetic data-table block and re-entering
   * `ContentBlockRenderer` — and once `data-table` resolves to TableWidget,
   * that path is infinite recursion. TableWidgetUI must call DataTableBlock
   * directly. Rendering it inside a registry where `data-table` maps back to
   * TableWidget would blow the stack if it ever regressed.
   */
  it("does not re-enter the block renderer registry", async () => {
    const { registerBlockRenderer } = await import("@portalai/core");
    registerBlockRenderer("data-table", () => (
      <TableWidgetUI columns={["name"]} rows={rows} />
    ));
    expect(() =>
      render(<TableWidgetUI columns={["name"]} rows={rows} />)
    ).not.toThrow();
    expect(screen.getAllByText("North Ridge").length).toBeGreaterThan(0);
  });
});

// ── Container ────────────────────────────────────────────────────────

describe("TableWidget", () => {
  // Hooks can't be conditional, so the query is always constructed — what
  // matters is that it is DISABLED, so an inline table issues no request.
  it("renders inline content without issuing a snapshot request", () => {
    render(
      <TableWidget
        content={{ type: "data-table", columns: ["name", "acres"], rows }}
      />
    );
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
    expect(mockHandleSnapshot).toHaveBeenCalledWith(
      "",
      expect.anything(),
      expect.objectContaining({ enabled: false })
    );
  });

  it("fetches the snapshot for handle-backed content", async () => {
    render(
      <TableWidget
        content={{
          type: "data-table",
          queryHandle: "qh-1",
          rowCount: 2,
          schema: [],
          samplePeek: [],
          truncated: false,
          sql: null,
        }}
      />
    );
    await waitFor(() =>
      expect(mockHandleSnapshot).toHaveBeenCalledWith(
        "qh-1",
        expect.anything(),
        expect.objectContaining({ enabled: true })
      )
    );
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
  });

  it("derives columns from the rows when content carries none", () => {
    render(<TableWidget content={{ type: "data-table", rows }} />);
    expect(screen.getByText("name")).toBeInTheDocument();
    expect(screen.getByText("acres")).toBeInTheDocument();
  });

  it("shows a unit column's cells with its unit, from the result's number columns (#1349)", () => {
    render(
      <TableWidget
        content={{
          type: "data-table",
          columns: ["name", "rent", "total"],
          rows: [{ name: "a", rent: "1234.5", total: "99.125" }],
          numberColumns: {
            rent: { unit: "USD", scale: 2, currency: "USD" },
            total: { unit: null, scale: null },
          },
        }}
      />
    );
    const cells = screen.getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("$1,234.50");
    // A computed number column shows as returned.
    expect(cells[2]).toHaveTextContent("99.125");
  });

  it("shows the degraded chip on a refresh error, keeping the previous rows", () => {
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      error: { message: "rate limited", code: "VIZ_REFRESH_RATE_LIMITED" },
      lastUpdatedAt: Date.now() - 60_000,
    });
    render(
      <TableWidget
        content={{ type: "data-table", columns: ["name"], rows }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByTestId("widget-freshness-degraded")).toBeInTheDocument();
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
  });

  // #1038: a persisted table with no recipe has nothing it may draw; its
  // stored rows are never shown.
  it("shows a persisted table with no pipeline as not kept, never its rows", () => {
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      notRefreshable: true,
    });
    render(
      <TableWidget
        content={{ type: "data-table", columns: ["name"], rows }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "This result isn't kept after the conversation"
    );
    expect(screen.queryByText("North Ridge")).toBeNull();
  });

  it("paints nothing from a persisted block before its read answers (#1038)", () => {
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      isRefreshing: true,
    });
    render(
      <TableWidget
        content={{ type: "data-table", columns: ["name"], rows }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByTestId("table-widget-loading")).toBeInTheDocument();
    expect(screen.queryByText("North Ridge")).toBeNull();
  });

  it("shows no longer available when the reader lost access (#1038)", async () => {
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      unavailable: true,
    });
    const { container } = render(
      <TableWidget
        content={{
          type: "data-table",
          columns: ["name"],
          pipeline: { sql: "SELECT name", stationId: "s", organizationId: "o" },
        }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "This result is no longer available to you."
    );
    await expectNoAxeViolations(container);
  });

  it("shows a not-kept block's notice (#1038)", async () => {
    const { container } = render(
      <TableWidget
        content={{
          type: "data-table",
          notKept: true,
          columns: ["name"],
          rowCount: 2,
        }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "This result isn't kept after the conversation"
    );
    await expectNoAxeViolations(container);
  });

  it("prefers a fresh inline delivery over the block's baked rows", () => {
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      fresh: { kind: "inline", rows: [{ name: "New Burn", acres: 902 }] },
      lastUpdatedAt: Date.now(),
    });
    render(
      <TableWidget
        content={{ type: "data-table", columns: ["name", "acres"], rows }}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    expect(screen.getByText("New Burn")).toBeInTheDocument();
    expect(screen.queryByText("North Ridge")).toBeNull();
  });

  it("offers no refresh affordance without a blockRef (streaming block)", () => {
    render(
      <TableWidget content={{ type: "data-table", columns: ["name"], rows }} />
    );
    expect(screen.queryByRole("button", { name: "Refresh table" })).toBeNull();
  });
});

// ── Paging a handle (#1267) ─────────────────────────────────────────

describe("TableWidget paging a handle (#1267)", () => {
  const HANDLE = {
    type: "data-table",
    queryHandle: "qh-big",
    rowCount: 201,
    schema: [],
    samplePeek: [],
    truncated: true,
    sql: "SELECT * FROM t",
  };
  const rowsFrom = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({ name: `row ${from + i}` }));
  // 200 saved rows of a 250-row result, then two pages by cursor.
  const page = (
    offset: number,
    count: number,
    over: Record<string, unknown> = {}
  ) =>
    pageOf({
      rows: rowsFrom(offset, count),
      total: 200,
      offset,
      range: { from: offset + 1, to: offset + count },
      truncated: true,
      matchedCount: 250,
      matchedCountExact: true,
      continuable: true,
      ...over,
    });
  const PAGES: Record<string, ReturnType<typeof pageOf>> = {
    "offset:0": page(0, 100),
    "offset:100": page(100, 100, { nextCursor: "c2" }),
    "cursor:c2": page(200, 25, { nextCursor: "c2b" }),
    "cursor:c2b": page(225, 25),
    "offset:0:25": page(0, 25, { limit: 25 }),
  };
  type Params = { offset?: number; cursor?: string; limit: number };
  const keyOf = (p: Params) =>
    p.cursor !== undefined
      ? `cursor:${p.cursor}`
      : `offset:${p.offset}${p.limit === 100 ? "" : `:${p.limit}`}`;

  function serve(
    failures: Record<
      string,
      { code: string; status: number; message: string }
    > = {}
  ) {
    const refetch = jest.fn();
    const results = new Map<string, unknown>();
    mockHandleSnapshot.mockImplementation((...args: unknown[]) => {
      const key = keyOf(args[1] as Params);
      if (!results.has(key)) {
        const error = failures[key];
        results.set(
          key,
          error
            ? {
                data: undefined,
                isPlaceholderData: false,
                isFetching: false,
                error,
                refetch,
              }
            : {
                data: PAGES[key],
                isPlaceholderData: false,
                isFetching: false,
                error: null,
                refetch,
              }
        );
      }
      return results.get(key);
    });
    return { refetch };
  }
  const lastParams = () =>
    mockHandleSnapshot.mock.calls[mockHandleSnapshot.mock.calls.length - 1]![1];
  const next = () =>
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
  const previous = () =>
    fireEvent.click(screen.getByRole("button", { name: /previous page/i }));

  it("pages the saved rows by offset, then the rest by cursor, to the last row", async () => {
    serve();
    const { container } = render(<TableWidget content={HANDLE} />);
    expect(screen.getByText("row 0")).toBeInTheDocument();
    expect(screen.getByText("1–100 of 250")).toBeInTheDocument();
    await expectNoAxeViolations(container);

    next();
    expect(lastParams()).toEqual({ offset: 100, limit: 100 });
    expect(screen.getByText("row 100")).toBeInTheDocument();

    next();
    expect(lastParams()).toEqual({ cursor: "c2", limit: 100 });
    expect(screen.getByText("row 200")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /next page/i })).toBeEnabled();
  });

  it("goes back past the saved rows with the cursor it kept", () => {
    serve();
    PAGES["cursor:c2"] = page(200, 25, { nextCursor: "c2b", limit: 100 });
    render(<TableWidget content={HANDLE} />);
    next();
    next();
    expect(screen.getByText("row 200")).toBeInTheDocument();
    previous();
    expect(lastParams()).toEqual({ offset: 100, limit: 100 });
    next();
    expect(lastParams()).toEqual({ cursor: "c2", limit: 100 });
  });

  it("offers the last saved page, not Last, whose page lies past them", () => {
    serve();
    render(<TableWidget content={HANDLE} />);
    expect(
      screen.queryByRole("button", { name: "Go to last page" })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Go to last saved page" })
    );
    expect(lastParams()).toEqual({ offset: 100, limit: 100 });
  });

  // #1267 adversarial walk: a cursor page refused for good (the view's sort
  // column removed mid-walk) showed the page before under the failed page's
  // range, with a Retry that could never succeed. The pager now stays on the
  // page it shows, says why, and offers no Retry; Next asks again.
  it("stays on the page shown when a page is refused, without Retry", () => {
    const { refetch } = serve({
      "cursor:c2": {
        code: "PORTAL_SQL_FORBIDDEN",
        status: 400,
        message: "unknown column: c_name",
      },
    });
    render(<TableWidget content={HANDLE} />);
    next();
    next();
    expect(lastParams()).toEqual({ cursor: "c2", limit: 100 });
    expect(screen.getByText("row 100")).toBeInTheDocument();
    expect(screen.getByText("101–200 of 250")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "unknown column: c_name"
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    next();
    expect(refetch).toHaveBeenCalled();
  });

  it("starts again at page one when the page size changes", async () => {
    serve();
    render(<TableWidget content={HANDLE} />);
    next();
    fireEvent.mouseDown(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "25" }));
    expect(lastParams()).toEqual({ offset: 0, limit: 25 });
  });

  it("says when the rest can't be paged", () => {
    PAGES["offset:0"] = page(0, 100, { continuable: false });
    serve();
    render(<TableWidget content={HANDLE} />);
    expect(screen.getByTestId("table-widget-partial-notice")).toHaveTextContent(
      "Showing the first 200 of 250 rows. The rest can't be paged here."
    );
    PAGES["offset:0"] = page(0, 100);
  });

  // #1038: rows never outlive the reader's access. A page refused for lost
  // access drops the rows and says why, in the server's words: a pin's
  // refusal names whose access ended (smoke walk; review).
  it.each([
    ["PERMISSION_DENIED", 403, "You don't have permission to read this view."],
    [
      "PORTAL_RESULT_DEFINER_ACCESS_LOST",
      422,
      "The person this pin's data is shown as no longer has access to it.",
    ],
  ])(
    "drops the rows and gives the server's reason when a page is refused (%s)",
    async (code, status, message) => {
      serve({ "offset:100": { code, status, message } });
      const { container } = render(<TableWidget content={HANDLE} />);
      next();
      expect(screen.queryByText("row 0")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(screen.queryByRole("button", { name: /next page/i })).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      await expectNoAxeViolations(container);
    }
  );

  it("keeps the rows, says why and offers no Retry for a 422 that isn't lost access", () => {
    serve({
      "offset:100": {
        code: "PORTAL_SQL_SOMETHING_ELSE",
        status: 422,
        message: "Not this time.",
      },
    });
    render(<TableWidget content={HANDLE} />);
    next();
    expect(screen.getByText("row 0")).toBeInTheDocument();
    expect(screen.getByText("1–100 of 250")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Not this time.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  // #1267 review: a fresh run can be shorter than the page the reader was on.
  // The route refuses an offset past the saved rows; start again at page one.
  it("starts again at page one when the page is past a shorter result", () => {
    serve({
      "offset:100": {
        code: "PORTAL_SQL_INVALID_QUERY",
        status: 400,
        message: "offset is past the saved rows",
      },
    });
    render(<TableWidget content={HANDLE} />);
    next();
    expect(lastParams()).toEqual({ offset: 0, limit: 100 });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["INTERNAL", 500],
    ["API_RATE_LIMITED", 429],
    ["NETWORK_ERROR", 0],
  ])("offers Retry for a page that may load next time (%s)", (code, status) => {
    const { refetch } = serve({
      "offset:100": { code, status, message: "Boom" },
    });
    render(<TableWidget content={HANDLE} />);
    next();
    expect(screen.getByText("row 0")).toBeInTheDocument();
    expect(screen.getByText("1–100 of 250")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("runs an expired table again once, and says so", async () => {
    const refresh = jest.fn();
    mockUseWidgetRefresh.mockReturnValue({
      ...REFRESH_IDLE,
      allowed: true,
      refresh,
      fresh: {
        kind: "handle",
        queryHandle: "qh-big",
        rowCount: 201,
        truncated: true,
        schema: [],
        samplePeek: [],
        sql: "SELECT * FROM t",
      },
    });
    serve({
      "offset:100": {
        code: "READ_HANDLE_EXPIRED",
        status: 404,
        message: "expired",
      },
    });
    render(
      <TableWidget
        content={HANDLE}
        blockRef={{ kind: "message", messageId: "m1", blockIndex: 0 }}
      />
    );
    next();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("table-widget-renewed")).toBeInTheDocument();
  });
});

// #1305: a paged table searches and sorts its whole result on the server.
describe("TableWidget search and sort (#1305)", () => {
  const HANDLE = {
    type: "data-table",
    queryHandle: "qh-big",
    rowCount: 201,
    schema: [],
    samplePeek: [],
    truncated: true,
    sql: "SELECT * FROM t",
  };
  const named = (prefix: string, from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      name: `${prefix} ${from + i}`,
    }));
  const page = (
    prefix: string,
    offset: number,
    count: number,
    over: Record<string, unknown> = {}
  ) =>
    pageOf({
      rows: named(prefix, offset, count),
      total: 200,
      offset,
      range: { from: offset + 1, to: offset + count },
      truncated: true,
      matchedCount: 250,
      matchedCountExact: true,
      continuable: true,
      ...over,
    });

  type Params = Record<string, unknown>;
  // Pages keyed by everything the table asks for.
  function serve(pages: Record<string, unknown>) {
    const results = new Map<string, unknown>();
    const refetch = jest.fn();
    mockHandleSnapshot.mockImplementation((...args: unknown[]) => {
      const key = JSON.stringify(args[1]);
      if (!results.has(key)) {
        const served = pages[key];
        const isError =
          served != null && typeof served === "object" && "code" in served;
        results.set(key, {
          data: isError ? undefined : served,
          isPlaceholderData: false,
          isFetching: false,
          error: isError ? served : null,
          refetch,
        });
      }
      return results.get(key);
    });
    return { refetch };
  }
  const k = (p: Params) => JSON.stringify(p);
  const asked = () => mockHandleSnapshot.mock.calls.map((c) => c[1] as Params);
  const searchBox = () =>
    screen.getByRole("textbox", { name: "Search Query results" });

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("asks for a search once typing pauses, from page one", async () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 100, limit: 100 })]: page("row", 100, 100),
      [k({ offset: 0, limit: 100, search: "acme" })]: page("acme", 0, 42, {
        total: 42,
        matchedCount: 42,
        truncated: false,
        continuable: false,
      }),
    });
    const { container } = render(<TableWidget content={HANDLE} />);
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByText("row 100")).toBeInTheDocument();

    for (const value of ["a", "ac", "acm", "acme"]) {
      fireEvent.change(searchBox(), { target: { value } });
    }
    expect(asked().some((p) => "search" in p)).toBe(false);
    act(() => {
      jest.advanceTimersByTime(300);
    });
    const searches = asked().filter((p) => "search" in p);
    expect(new Set(searches.map((p) => k(p)))).toEqual(
      new Set([k({ offset: 0, limit: 100, search: "acme" })])
    );
    expect(screen.getByText("acme 0")).toBeInTheDocument();
    expect(screen.getByText("1–42 of 42")).toBeInTheDocument();
    // A search that narrows to one page still searches on the server.
    expect(searchBox()).toHaveValue("acme");
    jest.useRealTimers();
    await expectNoAxeViolations(container);
  });

  it("sorts by a column, then returns to the result's own order", () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 0, limit: 100, sortBy: "name", sortDir: "asc" })]: page(
        "up",
        0,
        100
      ),
      [k({ offset: 0, limit: 100, sortBy: "name", sortDir: "desc" })]: page(
        "down",
        0,
        100
      ),
    });
    render(<TableWidget content={HANDLE} />);
    const header = () => screen.getByRole("button", { name: /name/ });
    fireEvent.click(header());
    expect(screen.getByText("up 0")).toBeInTheDocument();
    fireEvent.click(header());
    expect(screen.getByText("down 0")).toBeInTheDocument();
    fireEvent.click(header());
    expect(screen.getByText("row 0")).toBeInTheDocument();
    expect(asked().at(-1)).toEqual({ offset: 0, limit: 100 });
  });

  it("drops the result's cursors for a search, and pages the search by its own", () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 100, limit: 100 })]: page("row", 100, 100, {
        nextCursor: "c-result",
      }),
      [k({ cursor: "c-result", limit: 100 })]: page("row", 200, 50),
      [k({ offset: 0, limit: 100, search: "a" })]: page("a", 0, 100),
      [k({ offset: 100, limit: 100, search: "a" })]: page("a", 100, 100, {
        nextCursor: "c-view",
      }),
      [k({ cursor: "c-view", limit: 100, search: "a" })]: page("a", 200, 30),
    });
    render(<TableWidget content={HANDLE} />);
    const next = () =>
      fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    next();
    fireEvent.change(searchBox(), { target: { value: "a" } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText("a 0")).toBeInTheDocument();
    next();
    next();
    expect(asked().at(-1)).toEqual({
      cursor: "c-view",
      limit: 100,
      search: "a",
    });
    expect(screen.getByText("a 200")).toBeInTheDocument();
    expect(asked().some((p) => p.cursor === "c-result")).toBe(false);
  });

  it("gives a refused sort's reason without Retry", () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 0, limit: 100, sortBy: "name", sortDir: "asc" })]: {
        code: "PORTAL_SQL_INVALID_QUERY",
        status: 400,
        message: "Can't sort by name: it isn't a column of this result.",
      },
    });
    render(<TableWidget content={HANDLE} />);
    fireEvent.click(screen.getByRole("button", { name: /name/ }));
    expect(screen.getByTestId("table-widget-page-error")).toHaveTextContent(
      "Can't sort by name"
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    // #1305 code review: the refused sort is dropped, so the table isn't
    // stuck on it: the result's own order is back, and the reason stays.
    expect(
      screen.getByRole("columnheader", { name: /name/ })
    ).not.toHaveAttribute("aria-sort");
    expect(asked().at(-1)).toEqual({ offset: 0, limit: 100 });
    expect(screen.getByText("row 0")).toBeInTheDocument();
  });

  it("drops a kept sort the next result refuses, and clears the reason on the next change", () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 0, limit: 100, sortBy: "name", sortDir: "asc" })]: page(
        "up",
        0,
        100
      ),
    });
    const { rerender } = render(<TableWidget content={HANDLE} />);
    fireEvent.click(screen.getByRole("button", { name: /name/ }));
    expect(screen.getByText("up 0")).toBeInTheDocument();

    // A re-run whose result no longer has the column.
    serve({
      [k({ offset: 0, limit: 100 })]: page("new", 0, 100),
      [k({ offset: 0, limit: 100, sortBy: "name", sortDir: "asc" })]: {
        code: "PORTAL_SQL_INVALID_QUERY",
        status: 400,
        message: "Can't sort by name: it isn't a column of this result.",
      },
      [k({ offset: 0, limit: 100, search: "n" })]: page("n", 0, 3, {
        total: 3,
        matchedCount: 3,
        truncated: false,
        continuable: false,
      }),
    });
    rerender(<TableWidget content={{ ...HANDLE, queryHandle: "qh-rerun" }} />);
    expect(screen.getByText("new 0")).toBeInTheDocument();
    expect(screen.getByTestId("table-widget-page-error")).toHaveTextContent(
      "Can't sort by name"
    );
    fireEvent.change(searchBox(), { target: { value: "n" } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText("n 0")).toBeInTheDocument();
    expect(screen.queryByTestId("table-widget-page-error")).toBeNull();
  });

  it("offers Retry when a search's build fails on the server", () => {
    const { refetch } = serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100),
      [k({ offset: 0, limit: 100, search: "x" })]: {
        code: "PORTAL_SQL_QUERY_FAILED",
        status: 500,
        message: "Internal server error",
      },
    });
    render(<TableWidget content={HANDLE} />);
    fireEvent.change(searchBox(), { target: { value: "x" } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("says when a search covered only the saved rows", () => {
    serve({
      [k({ offset: 0, limit: 100 })]: page("row", 0, 100, {
        continuable: false,
      }),
      [k({ offset: 0, limit: 100, search: "r" })]: page("r", 0, 100, {
        total: 150,
        matchedCount: 150,
        truncated: false,
        continuable: false,
        scope: "saved",
      }),
    });
    render(<TableWidget content={HANDLE} />);
    fireEvent.change(searchBox(), { target: { value: "r" } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByTestId("table-widget-partial-notice")).toHaveTextContent(
      "Search and sort cover the first 200 rows of 250; the rest isn't included."
    );
  });

  it("searches a one-page table in the browser, with no request", () => {
    serve({ [k({ offset: 0, limit: 100 })]: SMALL_PAGE });
    render(
      <TableWidget
        content={{ ...HANDLE, truncated: false, rowCount: rows.length }}
      />
    );
    const before = mockHandleSnapshot.mock.calls.length;
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "zzz-no-match" },
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    const after = asked().slice(before);
    expect(after.every((p) => !("search" in p))).toBe(true);
  });
});

// #1321: a custom tool's staged result has no query to re-run, so its stored
// block keeps the handle's id (never rows) and the table reads it until it
// expires.
describe("TableWidget over a stored handle with no recipe (#1321)", () => {
  const STORED = {
    type: "data-table",
    queryHandle: "qh-custom",
    rowCount: 100_001,
    matchedCount: 120_000,
    matchedCountExact: true,
    schema: [
      { name: "name", type: "text" },
      { name: "acres", type: "int4" },
    ],
    truncated: true,
    samplePeek: [],
    sql: null,
  };
  const REF = { kind: "message" as const, messageId: "m1", blockIndex: 0 };
  const handlesAsked = () =>
    mockHandleSnapshot.mock.calls.map((c) => c[0] as string | null);

  it("reads its stored handle, with no re-run and no Refresh", async () => {
    const { container } = render(
      <TableWidget content={STORED} blockRef={REF} />
    );
    expect(mockUseWidgetRefresh).toHaveBeenCalledWith(undefined);
    expect(handlesAsked()).toContain("qh-custom");
    expect(screen.getByText("North Ridge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /refresh/i })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("says who the result is kept for, and how long, once it can't be read", () => {
    const refresh = jest.fn();
    mockUseWidgetRefresh.mockReturnValue({ ...REFRESH_IDLE, refresh });
    mockHandleSnapshot.mockReturnValue({
      data: undefined,
      isPlaceholderData: false,
      isFetching: false,
      error: { code: "READ_HANDLE_EXPIRED", status: 404, message: "expired" },
      refetch: jest.fn(),
    });
    render(<TableWidget content={STORED} blockRef={REF} />);
    expect(
      screen.getByText(
        "This result is kept for 24 hours, for the person who ran the tool."
      )
    ).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("still re-runs a stored block that has a recipe, never its handle", () => {
    render(
      <TableWidget
        content={{
          ...STORED,
          pipeline: {
            sql: "SELECT * FROM t",
            stationId: "st-1",
            organizationId: "org-1",
          },
        }}
        blockRef={REF}
      />
    );
    expect(mockUseWidgetRefresh).toHaveBeenCalledWith(REF);
    expect(handlesAsked()).not.toContain("qh-custom");
  });
});
