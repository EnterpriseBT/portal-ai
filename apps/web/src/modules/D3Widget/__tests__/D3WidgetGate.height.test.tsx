import { jest } from "@jest/globals";

import type { D3BlockContent } from "@portalai/core/contracts";

// #1212: the placeholder keeps the live widget's whole height, measured by
// the gate once the widget has drawn (onReady), never while it's loading. The
// widget is stubbed: the gate's job is the swap, and jsdom can't draw it.

let mockInView = true;
let mockReady: (() => void) | undefined;
jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => mockInView,
  UI_INVIEW_MARGIN: "100% 0px",
}));
jest.unstable_mockModule("../D3Widget.component", () => ({
  D3Widget: ({ onReady }: { onReady?: () => void }) => {
    mockReady = onReady;
    return <div data-testid="d3-widget">live</div>;
  },
}));

const { render, screen, act, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { D3WidgetGate } = await import("../D3WidgetGate.component");

const content = {
  program: "api.d3.select(api.container);",
  rows: [{ x: 1 }],
  title: "Sales",
} as unknown as D3BlockContent;

const observers: { cb: () => void; live: boolean }[] = [];
const OriginalRO = global.ResizeObserver;

beforeEach(() => {
  mockInView = true;
  mockReady = undefined;
  observers.length = 0;
  global.ResizeObserver = class {
    private entry: { cb: () => void; live: boolean };
    constructor(cb: () => void) {
      this.entry = { cb, live: true };
      observers.push(this.entry);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      this.entry.live = false;
    }
  } as unknown as typeof ResizeObserver;
});
afterAll(() => {
  global.ResizeObserver = OriginalRO;
});

/** Give the gate's frame a height and fire its observers. */
const resizeFrameTo = async (height: number) => {
  const frame = (await screen.findByTestId("d3-widget")).parentElement!;
  frame.getBoundingClientRect = () => ({ height }) as DOMRect;
  act(() => observers.filter((o) => o.live).forEach((o) => o.cb()));
};

describe("D3WidgetGate height (#1212)", () => {
  it("keeps the drawn widget's measured height when it scrolls out", async () => {
    const { rerender } = render(<D3WidgetGate content={content} />);
    await screen.findByTestId("d3-widget");
    act(() => mockReady?.());
    await resizeFrameTo(475);

    mockInView = false;
    rerender(<D3WidgetGate content={content} />);
    expect(screen.getByTestId("d3-widget-placeholder").style.height).toBe(
      "475px"
    );
  });

  it("doesn't measure a remount that's still loading", async () => {
    const { rerender } = render(<D3WidgetGate content={content} />);
    await screen.findByTestId("d3-widget");
    act(() => mockReady?.());
    await resizeFrameTo(475);
    mockInView = false;
    rerender(<D3WidgetGate content={content} />);

    // Back in view: it remounts and shows its short loading state, then
    // scrolls out again before it draws.
    mockInView = true;
    rerender(<D3WidgetGate content={content} />);
    await resizeFrameTo(120);
    mockInView = false;
    rerender(<D3WidgetGate content={content} />);
    expect(screen.getByTestId("d3-widget-placeholder").style.height).toBe(
      "475px"
    );
  });

  it("seeds the placeholder before anything is measured", () => {
    mockInView = false;
    render(<D3WidgetGate content={content} />);
    expect(screen.getByTestId("d3-widget-placeholder").style.height).toBe(
      "360px"
    );
  });

  it("has no axe violations as an offscreen placeholder", async () => {
    mockInView = false;
    const { container } = render(<D3WidgetGate content={content} />);
    await expectNoAxeViolations(container);
  });
});
