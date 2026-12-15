import { jest } from "@jest/globals";

import type { GeoBlockContent } from "@portalai/core/contracts";

// #1212: the placeholder keeps the live widget's whole height, measured by
// the gate once the widget has drawn (onReady), never while it's loading. The
// widget is stubbed: the gate's job is the swap, and jsdom can't draw it.

let mockInView = true;
let mockReady: (() => void) | undefined;
jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => mockInView,
  UI_INVIEW_MARGIN: "100% 0px",
}));
jest.unstable_mockModule("../MapWidget.component", () => ({
  MapWidget: ({ onReady }: { onReady?: () => void }) => {
    mockReady = onReady;
    return <div data-testid="map-widget">live</div>;
  },
}));

const { render, screen, act, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { MapWidgetGate } = await import("../MapWidgetGate.component");

const content = {
  title: "Sites",
  summary: "Three sites.",
} as unknown as GeoBlockContent;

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
  const frame = (await screen.findByTestId("map-widget")).parentElement!;
  frame.getBoundingClientRect = () => ({ height }) as DOMRect;
  act(() => observers.filter((o) => o.live).forEach((o) => o.cb()));
};

describe("MapWidgetGate height (#1212)", () => {
  it("keeps the drawn widget's measured height when it scrolls out", async () => {
    const { rerender } = render(<MapWidgetGate content={content} />);
    await screen.findByTestId("map-widget");
    act(() => mockReady?.());
    await resizeFrameTo(657);

    mockInView = false;
    rerender(<MapWidgetGate content={content} />);
    expect(screen.getByTestId("map-widget-placeholder").style.height).toBe(
      "657px"
    );
  });

  it("doesn't measure a remount that's still loading", async () => {
    const { rerender } = render(<MapWidgetGate content={content} />);
    await screen.findByTestId("map-widget");
    act(() => mockReady?.());
    await resizeFrameTo(657);
    mockInView = false;
    rerender(<MapWidgetGate content={content} />);

    // Back in view: it remounts and shows its short loading state, then
    // scrolls out again before it draws.
    mockInView = true;
    rerender(<MapWidgetGate content={content} />);
    await resizeFrameTo(120);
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

  // #796 / #1355: the placeholder announces the map from its data, never
  // from a stored agent summary.
  it("describes the placeholder from its data, ignoring a stored summary", () => {
    mockInView = false;
    render(
      <MapWidgetGate
        content={
          {
            type: "geo",
            title: "Sites",
            summary: "Three sites.",
            spec: {
              layers: [
                {
                  kind: "points",
                  source: { latColumn: "lat", lngColumn: "lng" },
                },
              ],
            },
            rows: [
              { lat: 1, lng: 2 },
              { lat: 3, lng: 4 },
            ],
          } as unknown as GeoBlockContent
        }
      />
    );
    expect(
      screen.getByRole("figure", { name: "Sites" })
    ).toHaveAccessibleDescription(
      "Map: Sites. 2 features in 1 layer (points)."
    );
  });

  it("has no axe violations as an offscreen placeholder", async () => {
    mockInView = false;
    const { container } = render(<MapWidgetGate content={content} />);
    await expectNoAxeViolations(container);
  });
});
