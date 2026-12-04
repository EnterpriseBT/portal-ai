import { jest } from "@jest/globals";

import type { D3BlockContent } from "@portalai/core/contracts";

// #1131: the widget loads lazily, so its chunk can fail to load (a network
// failure, a pruned chunk). The failure stays in the widget: the gate shows
// an error in its place, and the page around it (the rest of the portal)
// keeps rendering instead of falling to the route's error view.

jest.unstable_mockModule("../../../utils/use-in-view.util", () => ({
  useInView: () => true,
  UI_INVIEW_MARGIN: "100% 0px",
}));
jest.unstable_mockModule("../D3Widget.component", () => {
  throw new TypeError(
    "Failed to fetch dynamically imported module: /assets/D3Widget.component-AAAAAAAA.js"
  );
});

const { render, screen, expectNoAxeViolations } =
  await import("../../../__tests__/test-utils");
const { D3WidgetGate } = await import("../D3WidgetGate.component");

const content = {
  program: "api.d3.select(api.container);",
  rows: [{ x: 1 }],
  title: "Sales",
} as D3BlockContent;

describe("D3WidgetGate when its chunk fails to load (#1131)", () => {
  it("shows an error in the widget's place and keeps the page", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <div>
        <p>Other messages</p>
        <D3WidgetGate content={content} />
      </div>
    );
    expect(
      await screen.findByText(
        "This chart couldn't load. Reload the page to try again."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("Other messages")).toBeInTheDocument();
    expect(screen.queryByTestId("d3-widget")).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
    spy.mockRestore();
  });
});
