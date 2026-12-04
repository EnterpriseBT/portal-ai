import { jest } from "@jest/globals";

import type { GeoBlockContent } from "@portalai/core/contracts";

// #1131: MapLibre is no longer preloaded, so the map's chunk loads on first
// view and can fail. The failure stays in the widget: the gate shows an error
// in its place, and the rest of the page keeps rendering.

jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => true,
  UI_INVIEW_MARGIN: "100% 0px",
}));
jest.unstable_mockModule("../MapWidget.component", () => {
  throw new TypeError(
    "Failed to fetch dynamically imported module: /assets/MapWidget.component-AAAAAAAA.js"
  );
});

const { render, screen, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { MapWidgetGate } = await import("../MapWidgetGate.component");

const content = { title: "Sites" } as unknown as GeoBlockContent;

describe("MapWidgetGate when its chunk fails to load (#1131)", () => {
  it("shows an error in the widget's place and keeps the page", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <div>
        <p>Other messages</p>
        <MapWidgetGate content={content} />
      </div>
    );
    expect(
      await screen.findByText(
        "This map couldn't load. Reload the page to try again."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("Other messages")).toBeInTheDocument();
    await expectNoAxeViolations(container);
    spy.mockRestore();
  });
});
