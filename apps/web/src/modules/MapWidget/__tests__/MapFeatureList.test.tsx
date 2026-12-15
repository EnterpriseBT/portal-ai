import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";
import { MapFeatureListUI } from "../MapFeatureList.component";

import type { RenderedFeature } from "../utils/rendered-features.util";

// #796: the keyboard route into a map's features.

const item = (n: number): RenderedFeature => ({
  key: `s::${n}`,
  layerId: "layer-0-circle",
  source: "s",
  featureId: n,
  label: `Parcel ${n}`,
  properties: {},
  lngLat: [0, 0],
});

describe("MapFeatureListUI", () => {
  it("heads the list with the count in view", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1), item(2)]}
        total={2}
        selectedKey={null}
        onSelect={() => {}}
      />
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Features in view (2)" })
    ).toBeInTheDocument();
  });

  it("lists each feature as a button named by its label", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1), item(2)]}
        total={2}
        selectedKey={null}
        onSelect={() => {}}
      />
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Parcel 2" })
    ).toBeInTheDocument();
  });

  it("marks the selected feature pressed", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1), item(2)]}
        total={2}
        selectedKey="s::2"
        onSelect={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: "Parcel 2" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "Parcel 1" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("says how many more are in view past the cap", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1)]}
        total={250}
        selectedKey={null}
        onSelect={() => {}}
      />
    );
    expect(
      screen.getByText("and 249 more. Zoom in to list them.")
    ).toBeInTheDocument();
  });

  it("says when nothing is in view", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[]}
        total={0}
        selectedKey={null}
        onSelect={() => {}}
      />
    );
    expect(screen.getByText("No features in view.")).toBeInTheDocument();
  });

  it("selects a feature", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1)]}
        total={1}
        selectedKey={null}
        onSelect={onSelect}
      />
    );
    await user.click(screen.getByRole("button", { name: "Parcel 1" }));
    expect(onSelect).toHaveBeenCalledWith(item(1));
  });

  // #796 smoke: both hosts (a portal session, a pin's detail page) put the
  // map directly under the page's h1, so an h3 failed axe's heading-order.
  it("is an h2 by default, directly under a page's h1", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[]}
        total={0}
        selectedKey={null}
        onSelect={() => {}}
      />
    );
    expect(screen.getByRole("heading", { level: 2 })).toBeInTheDocument();
  });

  it("takes its heading level from the page", () => {
    render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[]}
        total={0}
        selectedKey={null}
        onSelect={() => {}}
        headingLevel={4}
      />
    );
    expect(screen.getByRole("heading", { level: 4 })).toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <MapFeatureListUI
        expanded
        onToggleExpanded={() => {}}
        items={[item(1), item(2)]}
        total={300}
        selectedKey="s::1"
        onSelect={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// #1320: the list starts collapsed behind a disclosure button, like "Show
// data", so a long list stays out of the way and is one tab stop.
describe("MapFeatureListUI collapsed (#1320)", () => {
  const props = {
    items: [item(1), item(2)],
    total: 2,
    selectedKey: null,
    onSelect: () => {},
  };

  it("keeps the count in the heading and hides the list", () => {
    render(
      <MapFeatureListUI
        {...props}
        expanded={false}
        onToggleExpanded={() => {}}
      />
    );
    expect(
      screen.getByRole("heading", { name: "Features in view (2)" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Parcel 1" })).toBeNull();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("names the toggle and reports its state", () => {
    const { rerender } = render(
      <MapFeatureListUI
        {...props}
        expanded={false}
        onToggleExpanded={() => {}}
      />
    );
    const show = screen.getByRole("button", {
      name: "Show list of features in view",
    });
    expect(show).toHaveTextContent("Show list");
    expect(show).toHaveAttribute("aria-expanded", "false");
    const listId = show.getAttribute("aria-controls");
    expect(listId).toBeTruthy();
    expect(document.getElementById(listId as string)).not.toBeNull();

    rerender(
      <MapFeatureListUI {...props} expanded onToggleExpanded={() => {}} />
    );
    const hide = screen.getByRole("button", {
      name: "Hide list of features in view",
    });
    expect(hide).toHaveTextContent("Hide list");
    expect(hide).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("toggles on a click, Enter and Space", async () => {
    const user = userEvent.setup();
    const onToggleExpanded = jest.fn();
    render(
      <MapFeatureListUI
        {...props}
        expanded={false}
        onToggleExpanded={onToggleExpanded}
      />
    );
    const button = screen.getByRole("button", {
      name: "Show list of features in view",
    });
    await user.click(button);
    button.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onToggleExpanded).toHaveBeenCalledTimes(3);
  });

  it("has no toggle when nothing is in view", () => {
    render(
      <MapFeatureListUI
        items={[]}
        total={0}
        selectedKey={null}
        onSelect={() => {}}
        expanded={false}
        onToggleExpanded={() => {}}
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("No features in view.")).toBeInTheDocument();
  });

  it("has no axe violations collapsed", async () => {
    const { container } = render(
      <MapFeatureListUI
        {...props}
        total={300}
        expanded={false}
        onToggleExpanded={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// Adversarial walk: an empty map with hidden categories offers a way back.
describe("MapFeatureListUI hidden categories (#1320)", () => {
  const base = {
    items: [],
    total: 0,
    selectedKey: null,
    onSelect: jest.fn(),
    expanded: false,
    onToggleExpanded: jest.fn(),
  };

  it("says how many categories are hidden and offers to show them", async () => {
    const onShowAll = jest.fn();
    render(
      <MapFeatureListUI {...base} hiddenCount={3} onShowAll={onShowAll} />
    );
    expect(
      screen.getByText("No features in view. 3 categories are hidden.")
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Show all categories" })
    );
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });

  it("offers nothing when no category is hidden", () => {
    render(
      <MapFeatureListUI {...base} hiddenCount={0} onShowAll={jest.fn()} />
    );
    expect(screen.getByText("No features in view.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Show all categories" })
    ).toBeNull();
  });

  it("has no axe violations with the offer showing", async () => {
    const { container } = render(
      <MapFeatureListUI {...base} hiddenCount={1} onShowAll={jest.fn()} />
    );
    await expectNoAxeViolations(container);
  });
});
