import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";
import { MapLegendUI } from "../MapLegend.component";

import type { MapLegend } from "../utils/map-config.util";

// #1320: a map legend whose categories can be hidden and shown again.

const swatches: MapLegend = {
  kind: "swatches",
  layerIndex: 1,
  column: "zoning",
  entries: [
    { label: "R1", color: "#111", key: "R1", match: ["==", 1, 1] },
    { label: "C2", color: "#222", key: "C2", match: ["==", 1, 1] },
    {
      label: "Other (3 more, listed under Features in view)",
      color: "#999",
      key: "__other",
      match: ["==", 1, 1],
    },
  ],
  more: 3,
};
const gradient: MapLegend = {
  kind: "gradient",
  layerIndex: 0,
  column: "value",
  min: 0,
  max: 10,
  stops: [
    { value: 0, color: "#000" },
    { value: 10, color: "#fff" },
  ],
};

const entry = (name: RegExp | string) => screen.getByRole("button", { name });

describe("MapLegendUI", () => {
  it("renders each entry as a toggle that says whether it is shown", () => {
    render(
      <MapLegendUI
        legends={[swatches]}
        hidden={{ 1: ["C2"] }}
        onToggle={() => {}}
      />
    );
    expect(screen.getByText("Colour: zoning")).toBeInTheDocument();
    expect(entry("R1")).toHaveAttribute("aria-pressed", "true");
    expect(entry("C2")).toHaveAttribute("aria-pressed", "false");
  });

  it("toggles an entry by its layer and key on click", async () => {
    const onToggle = jest.fn();
    render(
      <MapLegendUI legends={[swatches]} hidden={{}} onToggle={onToggle} />
    );
    await userEvent.click(entry("C2"));
    expect(onToggle).toHaveBeenCalledWith(1, "C2");
  });

  it("toggles from the keyboard with Enter and Space", async () => {
    const onToggle = jest.fn();
    render(
      <MapLegendUI legends={[swatches]} hidden={{}} onToggle={onToggle} />
    );
    entry("R1").focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(onToggle).toHaveBeenLastCalledWith(1, "R1");
  });

  it("keeps the last shown entry, saying why", async () => {
    const onToggle = jest.fn();
    render(
      <MapLegendUI
        legends={[swatches]}
        hidden={{ 1: ["C2", "__other"] }}
        onToggle={onToggle}
      />
    );
    const last = entry("R1");
    expect(last).toHaveAttribute("aria-disabled", "true");
    expect(last).toHaveAccessibleDescription(
      "At least one category stays shown"
    );
    await userEvent.click(last);
    expect(onToggle).not.toHaveBeenCalled();
    // The hidden ones can still come back.
    await userEvent.click(entry("C2"));
    expect(onToggle).toHaveBeenCalledWith(1, "C2");
  });

  it("offers the Other entry as a toggle too", async () => {
    const onToggle = jest.fn();
    render(
      <MapLegendUI legends={[swatches]} hidden={{}} onToggle={onToggle} />
    );
    await userEvent.click(entry(/Other \(3 more/));
    expect(onToggle).toHaveBeenCalledWith(1, "__other");
  });

  it("draws a gradient with its range and no toggles", () => {
    render(
      <MapLegendUI legends={[gradient]} hidden={{}} onToggle={() => {}} />
    );
    expect(screen.getByTestId("map-widget-legend-gradient")).toHaveTextContent(
      "010"
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("has no axe violations with every entry shown", async () => {
    const { container } = render(
      <MapLegendUI
        legends={[swatches, gradient]}
        hidden={{}}
        onToggle={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("has no axe violations with entries hidden", async () => {
    const { container } = render(
      <MapLegendUI
        legends={[swatches]}
        hidden={{ 1: ["C2", "__other"] }}
        onToggle={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });
});
