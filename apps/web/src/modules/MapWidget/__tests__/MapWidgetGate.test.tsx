import { jest } from "@jest/globals";

import type { GeoBlockContent } from "@portalai/core/contracts";

// #1212: the map's placeholder keeps the live widget's whole height (title,
// summary, attribution, key hint, feature list), measured by the gate, not
// just the canvas. The widget itself is stubbed: MapLibre can't run in jsdom,
// and the gate's job is the swap.

let mockInView = true;
jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => mockInView,
  UI_INVIEW_MARGIN: "100% 0px",
}));
jest.unstable_mockModule("../MapWidget.component", () => ({
  MapWidget: () => <div data-testid="map-widget">a map</div>,
}));

const { render, screen, act, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { MapWidgetGate } = await import("../MapWidgetGate.component");

const content = {
  title: "Sites",
  summary: "Three sites.",
} as unknown as GeoBlockContent;

const callbacks: (() => void)[] = [];
const OriginalRO = global.ResizeObserver;

beforeEach(() => {
  mockInView = true;
  callbacks.length = 0;
  global.ResizeObserver = class {
    constructor(cb: () => void) {
      callbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterAll(() => {
  global.ResizeObserver = OriginalRO;
});

describe("MapWidgetGate (#1212)", () => {
  it("keeps the live widget's measured height when it scrolls out", async () => {
    const { rerender } = render(<MapWidgetGate content={content} />);
    const frame = (await screen.findByTestId("map-widget")).parentElement!;
    Object.defineProperty(frame, "offsetHeight", {
      configurable: true,
      value: 657,
    });
    act(() => callbacks.forEach((cb) => cb()));

    mockInView = false;
    rerender(<MapWidgetGate content={content} />);
    expect(screen.getByTestId("map-widget-placeholder").style.height).toBe(
      "657px"
    );
  });

  it("seeds the placeholder before anything is measured", () => {
    mockInView = false;
    render(<MapWidgetGate content={content} />);
    expect(screen.getByTestId("map-widget-placeholder").style.height).toBe(
      "400px"
    );
  });

  it("has no axe violations as an offscreen placeholder", async () => {
    mockInView = false;
    const { container } = render(<MapWidgetGate content={content} />);
    await expectNoAxeViolations(container);
  });
});
