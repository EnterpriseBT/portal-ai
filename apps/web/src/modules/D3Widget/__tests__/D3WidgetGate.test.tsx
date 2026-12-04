import { jest } from "@jest/globals";

import type { D3BlockContent } from "@portalai/core/contracts";
import type { HandleSnapshotPayload } from "../../../api/portal-sql.api";

// ── Mocks ────────────────────────────────────────────────────────────

// Controllable in-view state so the test drives mount/teardown directly.
let mockInView = true;
jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => mockInView,
  UI_INVIEW_MARGIN: "100% 0px",
}));

const pageMutate =
  jest.fn<
    (v: {
      handleId: string;
      offset: number;
      limit: number;
    }) => Promise<HandleSnapshotPayload>
  >();
const refreshMutate = jest.fn();

jest.unstable_mockModule("../../../api/sdk", () => ({
  sdk: {
    portalSql: {
      // #796: the "Show data" table's paged read.
      handleSnapshot: () => ({
        data: undefined,
        error: null,
        isFetching: false,
      }),
      handleSnapshotPage: () => ({ mutateAsync: pageMutate }),
      widgetRefresh: () => ({ mutateAsync: refreshMutate, isPending: false }),
    },
    portalResults: {
      // #640: a pin's live data query (inert here — no pin refs).
      data: () => ({
        data: undefined,
        error: null,
        isFetching: false,
        dataUpdatedAt: 0,
        refetch: jest.fn(),
      }),
    },
  },
}));

const { render, screen, act, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { D3WidgetGate } = await import("../D3WidgetGate.component");

const PROGRAM = "api.d3.select(api.container);";
const handleContent: D3BlockContent = {
  program: PROGRAM,
  queryHandle: "qh-gate",
  rowCount: 5000,
  schema: [{ name: "x", type: "numeric" }],
  sampled: false,
  truncated: false,
  samplePeek: [],
  sql: "SELECT x FROM t",
} as D3BlockContent;

beforeEach(() => {
  mockInView = true;
  pageMutate.mockReset();
  pageMutate.mockResolvedValue({ rows: [], total: 0, offset: 0, limit: 1000 });
  refreshMutate.mockReset();
});

describe("D3WidgetGate (#271)", () => {
  it("has no axe violations when live", async () => {
    const { container } = render(
      <D3WidgetGate
        content={{ ...handleContent, title: "Sales", summary: "Sales double." }}
      />
    );
    await screen.findByTestId("d3-widget");
    await expectNoAxeViolations(container);
  });

  it("has no axe violations as an offscreen placeholder", async () => {
    mockInView = false;
    const { container } = render(
      <D3WidgetGate
        content={{ ...handleContent, title: "Sales", summary: "Sales double." }}
      />
    );
    await expectNoAxeViolations(container);
  });

  // #1131: the widget (and the d3 source it inlines) loads lazily, so an
  // in-view gate shows its placeholder until the chunk arrives.
  it("mounts the live widget when in view", async () => {
    render(<D3WidgetGate content={handleContent} />);
    expect(await screen.findByTestId("d3-widget")).toBeInTheDocument();
    expect(
      screen.queryByTestId("d3-widget-placeholder")
    ).not.toBeInTheDocument();
  });

  it("renders a height-preserving placeholder and does NOT page when offscreen", () => {
    mockInView = false;
    render(<D3WidgetGate content={handleContent} />);
    const placeholder = screen.getByTestId("d3-widget-placeholder");
    expect(placeholder).toBeInTheDocument();
    // Seed height until a render measures the real one.
    expect(placeholder.style.height).toBe("360px");
    // The live widget (and its paging) never mount.
    expect(screen.queryByTestId("d3-widget")).not.toBeInTheDocument();
    expect(pageMutate).not.toHaveBeenCalled();
  });

  // #796: an offscreen chart still announces what it is.
  it("keeps the placeholder a named, described figure", () => {
    mockInView = false;
    render(
      <D3WidgetGate
        content={{ ...handleContent, title: "Sales", summary: "Sales double." }}
      />
    );
    expect(
      screen.getByRole("figure", { name: "Sales" })
    ).toHaveAccessibleDescription("Sales double.");
  });

  it("derives the placeholder's description when the block has no summary", () => {
    mockInView = false;
    render(<D3WidgetGate content={{ ...handleContent, title: "Sales" }} />);
    expect(
      screen.getByRole("figure", { name: "Sales" })
    ).toHaveAccessibleDescription("Chart: Sales. 5,000 rows; fields x.");
  });

  // #1212: the placeholder keeps the live widget's whole height (its title,
  // summary and controls), measured by the gate, not just the chart frame.
  it("keeps the live widget's measured height when it scrolls out", async () => {
    const callbacks: (() => void)[] = [];
    const OriginalRO = global.ResizeObserver;
    global.ResizeObserver = class {
      constructor(cb: () => void) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const { rerender } = render(<D3WidgetGate content={handleContent} />);
      const frame = (await screen.findByTestId("d3-widget")).parentElement!;
      Object.defineProperty(frame, "offsetHeight", {
        configurable: true,
        value: 475,
      });
      act(() => callbacks.forEach((cb) => cb()));

      mockInView = false;
      rerender(<D3WidgetGate content={handleContent} />);
      expect(screen.getByTestId("d3-widget-placeholder").style.height).toBe(
        "475px"
      );
    } finally {
      global.ResizeObserver = OriginalRO;
    }
  });

  it("swaps live → placeholder when it scrolls out of view", async () => {
    const { rerender } = render(<D3WidgetGate content={handleContent} />);
    expect(await screen.findByTestId("d3-widget")).toBeInTheDocument();

    mockInView = false;
    rerender(<D3WidgetGate content={handleContent} />);
    expect(screen.queryByTestId("d3-widget")).not.toBeInTheDocument();
    expect(screen.getByTestId("d3-widget-placeholder")).toBeInTheDocument();
  });
});
