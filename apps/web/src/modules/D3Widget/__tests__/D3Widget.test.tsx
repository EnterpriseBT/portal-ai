import type { ReactElement } from "react";

import { jest } from "@jest/globals";
import {
  render as rtlRender,
  screen,
  waitFor,
  fireEvent,
  type RenderOptions,
} from "@testing-library/react";

import { ThemeProvider } from "@portalai/core/ui";

import type {
  D3BlockContent,
  WidgetRefreshResponse,
} from "@portalai/core/contracts";
import type { HandleSnapshotPayload } from "../../../api/portal-sql.api";
import type { D3SandboxTheme } from "../utils/sandbox-theme.util";

// The app always renders inside the brand ThemeProvider, whose palette
// carries `dataViz` (#1022); MUI's default theme doesn't.
const render = (ui: ReactElement, options?: RenderOptions) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <ThemeProvider defaultTheme="brand">{children}</ThemeProvider>
    ),
    ...options,
  });

// ── SDK mock ─────────────────────────────────────────────────────────

const mutateAsync =
  jest.fn<
    (vars: {
      handleId: string;
      offset: number;
      limit: number;
    }) => Promise<HandleSnapshotPayload>
  >();

// #640: the live data query a pin ref reads; tests swap it per case.
interface PinDataState {
  data: WidgetRefreshResponse | undefined;
  error: null;
  isFetching: boolean;
  dataUpdatedAt: number;
  refetch: () => void;
}
const pinDataIdle = (): PinDataState => ({
  data: undefined,
  error: null,
  isFetching: false,
  dataUpdatedAt: 0,
  refetch: jest.fn(),
});
let pinData: PinDataState = pinDataIdle();

// #796: the "Show data" table's paged read; tests inspect its calls. One
// stable result, as React Query's is: the pager keeps what arrives by
// identity (#1305).
const SNAPSHOT = {
  data: { rows: [{ x: 7 }], total: 1, offset: 0, limit: 10 },
  error: null,
  isFetching: false,
};
const handleSnapshot = jest.fn(
  (
    _handleId: string,
    _params: { offset?: number; limit?: number },
    _options?: { enabled?: boolean }
  ) => SNAPSHOT
);

const refreshMutate =
  jest.fn<
    (vars: {
      messageId: string;
      blockIndex: number;
    }) => Promise<WidgetRefreshResponse>
  >();

jest.unstable_mockModule("../../../api/sdk", () => ({
  sdk: {
    portalSql: {
      handleSnapshot: (
        handleId: string,
        params: { offset?: number; limit?: number },
        options?: { enabled?: boolean }
      ) => handleSnapshot(handleId, params, options),
      handleSnapshotPage: () => ({ mutateAsync }),
      widgetRefresh: () => ({ mutateAsync: refreshMutate, isPending: false }),
    },
    portalResults: {
      // #640: a pin's live data query — inert unless a test sets it.
      data: () => pinData,
    },
  },
}));

const { D3Widget, D3WidgetUI } = await import("../D3Widget.component");
const { ApiError } = await import("../../../utils/api.util");
// The themed render: the theme names every CircularProgress "Loading".
const { expectNoAxeViolations, render: renderThemed } =
  await import("../../../__tests__/test-utils");

// ── Fixtures ─────────────────────────────────────────────────────────

const THEME: D3SandboxTheme = {
  mode: "light",
  background: "#fff",
  text: "#111",
  fontFamily: "sans-serif",
  monospaceFontFamily: "monospace",
  categorical: ["#123456"],
  dashes: ["none"],
  symbols: ["symbolCircle"],
};

const PROGRAM = "api.d3.select(api.container);";

const uiBase = {
  summary: "Totals rise each month.",
  program: PROGRAM,
  theme: THEME,
  batches: [],
  totalRows: 2_250,
  receivedRows: 0,
  complete: false,
  loading: true,
  error: null as string | null,
  onFrameError: jest.fn(),
};

beforeEach(() => {
  handleSnapshot.mockClear();
  mutateAsync.mockReset();
  refreshMutate.mockReset();
  pinData = pinDataIdle();
});

// Unique block refs per test so the module-level freshness map doesn't leak
// hydration timestamps across cases.
let refSeq = 0;
const freshRef = () => ({
  kind: "message" as const,
  messageId: `msg-${++refSeq}`,
  blockIndex: 1,
});
const STALE = 0; // epoch 0 → always past the freshness window
const inlineBlock = (rows: Array<Record<string, unknown>> = [{ x: 1 }]) =>
  ({ program: PROGRAM, rows }) as D3BlockContent;

// ── D3WidgetUI (spec cases 21–22) ────────────────────────────────────

describe("D3WidgetUI", () => {
  it("shows the loading state with the row-count label before the first batch", () => {
    render(<D3WidgetUI {...uiBase} />);
    expect(screen.getByTestId("d3-widget-loading")).toBeInTheDocument();
    expect(screen.getByText(/Loading 2,250 rows/)).toBeInTheDocument();
  });

  it('renders the truncated row count as "N+"', () => {
    render(<D3WidgetUI {...uiBase} truncated />);
    expect(screen.getByText(/Loading 2,250\+ rows/)).toBeInTheDocument();
  });

  // #1267: a chart of a capped result says how much it draws, once drawn.
  describe("partial-data notice (#1267)", () => {
    const drawn = {
      ...uiBase,
      loading: false,
      totalRows: 100_000,
      batches: [{ rows: [{ x: 1 }], seq: 0, done: true }],
      receivedRows: 100_000,
    };

    it("says what it draws of a capped result once drawing ends", async () => {
      const { container } = render(
        <D3WidgetUI
          {...drawn}
          truncated
          matchedCount={413_311}
          matchedCountExact={false}
          complete
        />
      );
      expect(
        screen.getByTestId("d3-widget-partial-notice")
      ).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent(
        "This chart draws the first 100,000 of at least 413,311 rows."
      );
      await expectNoAxeViolations(container);
    });

    it("mounts the notice empty while the chart still draws", () => {
      render(
        <D3WidgetUI
          {...drawn}
          truncated
          matchedCount={413_311}
          complete={false}
        />
      );
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
    });

    it("has no notice for a result that wasn't capped", () => {
      render(<D3WidgetUI {...drawn} receivedRows={2_250} complete />);
      expect(screen.queryByTestId("d3-widget-partial-notice")).toBeNull();
    });
  });

  it("shows the true matched total, not the staged totalRows (#340)", () => {
    render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        totalRows={100_000}
        truncated
        matchedCount={413_311}
        matchedCountExact
        batches={[{ rows: [{ x: 1 }], seq: 0, done: false }]}
        receivedRows={5_000}
      />
    );
    expect(
      screen.getByText(/Rendering 5,000 of 413,311 rows/)
    ).toBeInTheDocument();
  });

  it('renders matchedCount as "N+" when not exact (#340)', () => {
    render(
      <D3WidgetUI
        {...uiBase}
        matchedCount={413_311}
        matchedCountExact={false}
      />
    );
    expect(screen.getByText(/Loading 413,311\+ rows/)).toBeInTheDocument();
  });

  it("shows a progress caption while batches are incomplete, gone when complete", () => {
    const batches = [{ rows: [{ x: 1 }], seq: 0, done: false }];
    const { rerender } = render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        batches={batches}
        receivedRows={1_000}
      />
    );
    expect(
      screen.getByText(/Rendering 1,000 of 2,250 rows/)
    ).toBeInTheDocument();

    rerender(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        batches={[{ rows: [{ x: 1 }], seq: 0, done: true }]}
        receivedRows={2_250}
        complete
      />
    );
    expect(
      screen.queryByText(/Rendering .* of .* rows/)
    ).not.toBeInTheDocument();
  });

  it("renders the title when provided", () => {
    render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        batches={[{ rows: [], seq: 0, done: true }]}
        complete
        title="Monthly totals"
      />
    );
    expect(screen.getByText("Monthly totals")).toBeInTheDocument();
  });

  it("renders the error card instead of the frame", () => {
    const { container } = render(
      <D3WidgetUI {...uiBase} loading={false} error="Program threw: boom" />
    );
    expect(screen.getByTestId("d3-widget-error")).toBeInTheDocument();
    expect(screen.getByText(/Program threw: boom/)).toBeInTheDocument();
    expect(container.querySelector("iframe")).toBeNull();
  });

  // #278: horizontal scrolling is the ONLY overflow affordance — the widget
  // always fits its visualization vertically and never scrolls vertically.
  it("bounds the chart area horizontally only — no height cap", () => {
    const { container } = render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        batches={[{ rows: [{ x: 1 }], seq: 0, done: true }]}
        complete
      />
    );
    const iframe = container.querySelector("iframe") as HTMLIFrameElement;
    const chartArea = iframe.parentElement as HTMLElement;

    expect(chartArea.style.overflowX).toBe("auto");
    expect(chartArea.style.maxHeight).toBe("");
    expect(chartArea.style.height).toBe("");
  });

  // #278 follow-up: `overflowY: "visible"` was a lie — CSS computes `visible`
  // to `auto` when the other axis is `auto`, so declaring it read back as a
  // vertical scroll container. The invariant has to be asserted as the real
  // absence of vertical overflow (the frame fits its content, so the wrapper
  // has nothing to scroll), never as an inline style that cannot hold.
  it("declares no overflowY it cannot honor", () => {
    const { container } = render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        batches={[{ rows: [{ x: 1 }], seq: 0, done: true }]}
        complete
      />
    );
    const chartArea = (container.querySelector("iframe") as HTMLIFrameElement)
      .parentElement as HTMLElement;

    // Unset, so it computes from overflowX rather than claiming `visible`.
    expect(chartArea.style.overflowY).toBe("");
    // Height is content-driven, so there is never vertical overflow to scroll.
    expect(chartArea.scrollHeight).toBe(chartArea.clientHeight);
  });
});

// ── D3Widget container (spec cases 23–24) ────────────────────────────

const MODEL = {
  modelId: "claude-sonnet-4-6",
  displayName: "Claude Sonnet 4.6",
  account: "platform" as const,
};

describe("D3Widget", () => {
  it("names the model that wrote the chart, and nothing for an older chart (#1180)", async () => {
    const content: D3BlockContent = {
      program: PROGRAM,
      rows: [{ month: "Jan", total: 12 }],
    };
    // The label is a router link, so these render under the shared router.
    const { unmount } = renderThemed(
      <D3Widget content={{ ...content, model: MODEL }} />
    );
    expect(
      screen.getByRole("link", {
        name: "Written by Claude Sonnet 4.6 · Portals AI. Open AI model settings",
      })
    ).toBeInTheDocument();
    unmount();
    renderThemed(<D3Widget content={content} />);
    expect(
      screen.queryByRole("link", { name: /Open AI model settings/ })
    ).toBeNull();
  });

  it("renders inline content as a single done batch with no SDK call", async () => {
    const content: D3BlockContent = {
      program: PROGRAM,
      rows: [{ month: "Jan", total: 12 }],
    };
    const { container } = render(<D3Widget content={content} />);

    await waitFor(() =>
      expect(container.querySelector("iframe")).not.toBeNull()
    );
    expect(mutateAsync).not.toHaveBeenCalled();
    // Complete immediately — no progress caption.
    expect(
      screen.queryByText(/Rendering .* of .* rows/)
    ).not.toBeInTheDocument();
  });

  it("drives handle content through the paged SDK and forwards envelope metadata", async () => {
    mutateAsync.mockImplementation(async ({ offset }) => ({
      rows:
        offset === 0
          ? Array.from({ length: 1_000 }, (_, i) => ({ id: i }))
          : Array.from({ length: 250 }, (_, i) => ({ id: 1_000 + i })),
      total: 1_250,
      offset,
      limit: 1_000,
      range: null,
      truncated: false,
      continuable: false,
      nextCursor: null,
    }));
    const content: D3BlockContent = {
      program: PROGRAM,
      queryHandle: "qh-widget",
      rowCount: 1_250,
      schema: [{ name: "id", type: "numeric" }],
      truncated: true,
      samplePeek: [],
      sql: "SELECT id FROM t",
    };
    const { container } = render(<D3Widget content={content} />);

    // Envelope rowCount + truncated flow into the visible label ("N+")
    // synchronously, in the pre-first-batch loading state.
    expect(screen.getByText(/Loading 1,250\+ rows/)).toBeInTheDocument();

    await waitFor(() =>
      expect(container.querySelector("iframe")).not.toBeNull()
    );
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ handleId: "qh-widget", offset: 0 })
    );
  });

  it("shows the error card for content that fails the block contract", () => {
    render(<D3Widget content={{ title: "no program" } as never} />);
    expect(screen.getByTestId("d3-widget-error")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});

// ── D3WidgetUI frame + status chip (#271, pure) ──────────────────────

describe("D3WidgetUI frame + status (#271)", () => {
  const done = {
    ...uiBase,
    loading: false,
    batches: [{ rows: [{ x: 1 }], seq: 0, done: true }],
    complete: true,
  };

  it("renders inside an outlined Paper frame", () => {
    render(<D3WidgetUI {...done} />);
    expect(screen.getByTestId("d3-widget").className).toMatch(/MuiPaper/);
  });

  it.each([
    ["loading", "Loading"],
    ["rendering", "Rendering"],
    ["refreshing", "Refreshing"],
    ["stale", "Stale"],
    ["error", "Error"],
  ] as const)("shows the %s status chip", (status, label) => {
    render(<D3WidgetUI {...done} status={status} />);
    expect(screen.getByTestId("widget-freshness-status")).toHaveTextContent(
      label
    );
  });

  it("shows no status chip when ready", () => {
    render(<D3WidgetUI {...done} status="ready" />);
    expect(
      screen.queryByTestId("widget-freshness-status")
    ).not.toBeInTheDocument();
  });
});

// ── D3WidgetUI refresh affordance (#270, pure) ───────────────────────

describe("D3WidgetUI refresh affordance (#270)", () => {
  const done = {
    ...uiBase,
    loading: false,
    batches: [{ rows: [{ x: 1 }], seq: 0, done: true }],
    complete: true,
  };

  it("renders the manual refresh button when canRefresh", () => {
    render(<D3WidgetUI {...done} canRefresh onRefresh={jest.fn()} />);
    expect(
      screen.getByRole("button", { name: /refresh chart/i })
    ).toBeInTheDocument();
  });

  it("does not render the button when canRefresh is false", () => {
    render(<D3WidgetUI {...done} canRefresh={false} />);
    expect(
      screen.queryByRole("button", { name: /refresh chart/i })
    ).not.toBeInTheDocument();
  });

  it("disables the button and shows a spinner while refreshing", () => {
    render(
      <D3WidgetUI {...done} canRefresh isRefreshing onRefresh={jest.fn()} />
    );
    expect(
      screen.getByRole("button", { name: /refresh chart/i })
    ).toBeDisabled();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("shows the 'Updated … ago' freshness cue", () => {
    render(<D3WidgetUI {...done} canRefresh lastUpdatedAt={Date.now()} />);
    expect(screen.getByTestId("widget-freshness-updated")).toHaveTextContent(
      /Updated/
    );
  });

  it("shows the not-refreshable note and no button", () => {
    render(<D3WidgetUI {...done} canRefresh={false} notRefreshable />);
    expect(screen.getByTestId("d3-widget-not-refreshable")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /refresh chart/i })
    ).not.toBeInTheDocument();
  });
});

// ── D3Widget container refresh (#270) ────────────────────────────────

describe("D3Widget container refresh (#270)", () => {
  it("auto-refreshes on mount when the data is stale", async () => {
    refreshMutate.mockResolvedValue({ kind: "inline", rows: [{ x: 2 }] });
    const ref = freshRef();
    render(
      <D3Widget content={inlineBlock()} blockRef={ref} dataUpdatedAt={STALE} />
    );
    await waitFor(() =>
      expect(refreshMutate).toHaveBeenCalledWith({
        messageId: ref.messageId,
        blockIndex: 1,
      })
    );
  });

  // #1038: a stored block has no rows of its own, so it reads on mount even
  // moments after its message was created.
  it("reads on mount even when its message was just created", async () => {
    refreshMutate.mockResolvedValue({ kind: "inline", rows: [{ x: 2 }] });
    render(
      <D3Widget
        content={inlineBlock()}
        blockRef={freshRef()}
        dataUpdatedAt={Date.now()}
      />
    );
    await waitFor(() => expect(refreshMutate).toHaveBeenCalled());
  });

  it("does not auto-refresh and shows no button without a blockRef", async () => {
    render(<D3Widget content={inlineBlock()} dataUpdatedAt={STALE} />);
    await waitFor(() => expect(screen.getByTestId("d3-widget")).toBeTruthy());
    expect(refreshMutate).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: /refresh chart/i })
    ).not.toBeInTheDocument();
  });

  it("the manual button forces a refresh", async () => {
    refreshMutate.mockResolvedValue({ kind: "inline", rows: [{ x: 2 }] });
    const ref = freshRef();
    render(
      <D3Widget
        content={inlineBlock()}
        blockRef={ref}
        dataUpdatedAt={Date.now()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /refresh chart/i }));
    await waitFor(() => expect(refreshMutate).toHaveBeenCalledTimes(1));
  });

  // #1038: a persisted chart never draws the rows its block carries, so a
  // failed first read leaves nothing to keep on screen.
  it("a persisted chart's failed first read shows the error, never the stored rows", async () => {
    refreshMutate.mockRejectedValue(new Error("refresh boom"));
    const { container } = render(
      <D3Widget
        content={inlineBlock()}
        blockRef={freshRef()}
        dataUpdatedAt={STALE}
      />
    );
    await waitFor(() =>
      expect(screen.getByTestId("d3-widget-error")).toBeInTheDocument()
    );
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("a stored chart with no recipe shows as not kept (#1038)", async () => {
    refreshMutate.mockRejectedValue(
      new ApiError("no pipeline", "VIZ_WIDGET_NOT_REFRESHABLE", 422)
    );
    const { container } = render(
      <D3Widget
        content={inlineBlock()}
        blockRef={freshRef()}
        dataUpdatedAt={STALE}
      />
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "This result isn't kept after the conversation"
      )
    );
    expect(container.querySelector("iframe")).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("a reader who lost access sees no longer available (#1038)", async () => {
    refreshMutate.mockRejectedValue(
      new ApiError("gone", "VIZ_WIDGET_DATA_UNAVAILABLE", 422)
    );
    const { container } = render(
      <D3Widget
        content={inlineBlock()}
        blockRef={freshRef()}
        dataUpdatedAt={STALE}
      />
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "This result is no longer available to you."
      )
    );
    expect(container.querySelector("iframe")).toBeNull();
    await expectNoAxeViolations(container);
  });
});

// ── #640: a pin's data arrives after mount; the frame must show it ───

describe("D3Widget pin data (#640)", () => {
  const pinRef = () => ({
    kind: "pin" as const,
    portalResultId: `pin-${++refSeq}`,
  });
  // The pin detail view hands the widget its recipe with no rows.
  const pinBlock = () => ({ program: PROGRAM, rows: [] }) as D3BlockContent;

  it("shows the loading state, not an empty chart, until the pin's data arrives", () => {
    pinData = { ...pinDataIdle(), isFetching: true };
    const { container } = render(
      <D3Widget content={pinBlock()} blockRef={pinRef()} />
    );
    expect(screen.getByTestId("d3-widget-loading")).toBeInTheDocument();
    expect(screen.getByText("Loading rows…")).toBeInTheDocument();
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("names the model that wrote a pinned chart (#1180)", () => {
    renderThemed(
      <D3Widget
        content={{ ...pinBlock(), model: MODEL } as D3BlockContent}
        blockRef={pinRef()}
      />
    );
    expect(
      screen.getByRole("link", {
        name: "Written by Claude Sonnet 4.6 · Portals AI. Open AI model settings",
      })
    ).toBeInTheDocument();
  });

  it("renders the chart once the pin's data arrives", () => {
    const ref = pinRef();
    pinData = { ...pinDataIdle(), isFetching: true };
    const { container, rerender } = render(
      <D3Widget content={pinBlock()} blockRef={ref} />
    );
    pinData = {
      ...pinDataIdle(),
      data: { kind: "inline", rows: [{ x: 1 }, { x: 2 }] },
      dataUpdatedAt: Date.now(),
    };
    rerender(<D3Widget content={pinBlock()} blockRef={ref} />);
    expect(container.querySelector("iframe")).not.toBeNull();
    expect(screen.queryByTestId("d3-widget-loading")).not.toBeInTheDocument();
  });
});

describe("D3Widget frame replacement", () => {
  // The sandbox accumulates rows, so a delivery that REPLACES the data must
  // start a new frame; reusing the old one dropped it (#640 smoke walk).
  it("mounts a new frame when a refresh replaces the rendered rows", async () => {
    refreshMutate
      .mockResolvedValueOnce({ kind: "inline", rows: [{ x: 1 }] })
      .mockResolvedValueOnce({ kind: "inline", rows: [{ x: 2 }] });
    const { container } = render(
      <D3Widget
        content={inlineBlock()}
        blockRef={freshRef()}
        dataUpdatedAt={Date.now()}
      />
    );
    // #1038: the mount read draws the first frame.
    await waitFor(() =>
      expect(container.querySelector("iframe")).not.toBeNull()
    );
    const before = container.querySelector("iframe");
    fireEvent.click(screen.getByRole("button", { name: /refresh chart/i }));
    await waitFor(() => expect(refreshMutate).toHaveBeenCalled());
    await waitFor(() => {
      const after = container.querySelector("iframe");
      expect(after).not.toBeNull();
      expect(after).not.toBe(before);
    });
  });
});

// #796: the chart is a figure named by its title and described by its summary.
describe("D3Widget as a figure (#796)", () => {
  it("is named by its title, or 'Chart' without one", () => {
    const { rerender } = render(<D3WidgetUI {...uiBase} title="Revenue" />);
    expect(screen.getByRole("figure", { name: "Revenue" })).toBeInTheDocument();
    rerender(<D3WidgetUI {...uiBase} />);
    expect(screen.getByRole("figure", { name: "Chart" })).toBeInTheDocument();
  });

  it("is described by its visible summary", () => {
    render(<D3WidgetUI {...uiBase} title="Revenue" />);
    expect(
      screen.getByRole("figure", { name: "Revenue" })
    ).toHaveAccessibleDescription("Totals rise each month.");
  });

  it("names its iframe after the chart", () => {
    const { container } = render(
      <D3WidgetUI
        {...uiBase}
        title="Revenue"
        loading={false}
        complete
        batches={[{ rows: [{ x: 1 }], seq: 0, done: true }]}
      />
    );
    expect(container.querySelector("iframe")).toHaveAttribute(
      "title",
      "Revenue (chart)"
    );
  });

  it("uses the block's summary, or derives one when it has none", () => {
    const { rerender } = render(
      <D3Widget
        content={{
          program: PROGRAM,
          title: "Sales",
          summary: "Sales double in June.",
          rows: [{ month: "Jan", total: 12 }],
        }}
      />
    );
    expect(
      screen.getByRole("figure", { name: "Sales" })
    ).toHaveAccessibleDescription("Sales double in June.");
    rerender(
      <D3Widget
        content={{
          program: PROGRAM,
          title: "Sales",
          rows: [{ month: "Jan", total: 12 }],
        }}
      />
    );
    expect(
      screen.getByRole("figure", { name: "Sales" })
    ).toHaveAccessibleDescription("Chart: Sales. 1 row; fields month, total.");
  });

  it("has no axe violations", async () => {
    const { container } = renderThemed(
      <D3WidgetUI {...uiBase} title="Revenue" />
    );
    await expectNoAxeViolations(container);
  });
});

// #796: the chart's data, one disclosure away.
describe("D3Widget data alternative (#796)", () => {
  it("toggles the data the UI is given", async () => {
    render(<D3WidgetUI {...uiBase} title="Revenue" data={<p>the rows</p>} />);
    fireEvent.click(screen.getByRole("button", { name: "Show data" }));
    expect(
      screen.getByRole("region", { name: "Data for Revenue" })
    ).toHaveTextContent("the rows");
  });

  it("still offers the data when the chart failed to render", () => {
    render(
      <D3WidgetUI
        {...uiBase}
        loading={false}
        error="boom"
        data={<p>the rows</p>}
      />
    );
    expect(screen.getByTestId("d3-widget-error")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Show data" })
    ).toBeInTheDocument();
  });

  it("shows an inline block's rows with no request", () => {
    render(
      <D3Widget
        content={{
          program: PROGRAM,
          title: "Sales",
          rows: [{ month: "Jan", total: 12 }],
        }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Show data" }));
    expect(screen.getByRole("table", { name: "Sales data" })).toHaveTextContent(
      "Jan"
    );
    // The paged read is mounted (hooks can't be conditional) but disabled.
    for (const [, , options] of handleSnapshot.mock.calls) {
      expect(options?.enabled).toBe(false);
    }
  });

  it("pages a handle block's staged rows by offset", () => {
    mutateAsync.mockResolvedValue({
      rows: [],
      total: 0,
      offset: 0,
      limit: 1000,
      range: null,
      truncated: false,
      continuable: false,
      nextCursor: null,
    });
    render(
      <D3Widget
        content={{
          program: PROGRAM,
          title: "Sales",
          queryHandle: "qh-data",
          rowCount: 5000,
          schema: [{ name: "x", type: "numeric" }],
          truncated: false,
          samplePeek: [],
          sql: "SELECT x FROM t",
        }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Show data" }));
    expect(handleSnapshot).toHaveBeenCalledWith(
      "qh-data",
      { offset: 0, limit: 10 },
      expect.objectContaining({ enabled: true })
    );
    expect(screen.getByRole("table", { name: "Sales data" })).toHaveTextContent(
      "7"
    );
  });

  it("offers no data for a pin before its delivery", () => {
    render(
      <D3Widget
        content={{ program: PROGRAM, rows: [] }}
        blockRef={{ kind: "pin", portalResultId: "pin-data-1" }}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Show data" })
    ).not.toBeInTheDocument();
  });

  it("has no axe violations with the data open", async () => {
    const { container } = renderThemed(
      <D3WidgetUI {...uiBase} title="Revenue" data={<p>the rows</p>} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Show data" }));
    await expectNoAxeViolations(container);
  });
});
