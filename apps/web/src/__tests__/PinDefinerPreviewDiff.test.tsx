const { render, screen, expectNoAxeViolations, within } =
  await import("./test-utils");
const { PinDefinerPreviewDiffUI } =
  await import("../components/PinDefinerPreviewDiff.component");

const side = (rows: Array<Record<string, unknown>>, truncated = false) => ({
  kind: "rows" as const,
  rows,
  truncated,
});

describe("PinDefinerPreviewDiffUI (#1248)", () => {
  it("draws one table, each row tinted and named by where it shows", async () => {
    const { container } = render(
      <PinDefinerPreviewDiffUI
        now={side([{ region: "West" }, { region: "East" }])}
        after={side([{ region: "West" }, { region: "North" }])}
        toEachViewer={false}
      />
    );
    const table = screen.getByRole("table", {
      name: "Sample rows now and after the change",
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.getAttribute("data-tone"))).toEqual([
      "info",
      "success",
      "error",
    ]);
    expect(rows.map((r) => r.textContent)).toEqual([
      "BothWest",
      "Only afterNorth",
      "Only nowEast",
    ]);
    await expectNoAxeViolations(container);
  });

  it("explains the colours in a legend, with counts", () => {
    render(
      <PinDefinerPreviewDiffUI
        now={side([{ r: 1 }])}
        after={side([{ r: 1 }, { r: 2 }])}
        toEachViewer={false}
      />
    );
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((i) => i.textContent)
    ).toEqual(["Only after (1)", "Both (1)", "Only now (0)"]);
  });

  it("notes a cut-short sample and columns it leaves out", () => {
    const row = Object.fromEntries(
      ["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => [k, 1])
    );
    render(
      <PinDefinerPreviewDiffUI
        now={side([row], true)}
        after={side([row])}
        toEachViewer={false}
      />
    );
    expect(screen.getByText(/may be in both/)).toBeInTheDocument();
    expect(screen.getByText(/2 more columns aren't shown/)).toBeInTheDocument();
  });

  it("says when a side reads nothing, a map, no rows, or while loading", () => {
    const UNAVAILABLE = { kind: "unavailable" as const, code: "X" };
    const { rerender } = render(
      <PinDefinerPreviewDiffUI
        now={side([{ r: 1 }])}
        after={UNAVAILABLE}
        toEachViewer={false}
      />
    );
    expect(screen.getByTestId("preview-note")).toHaveTextContent(
      "After the change, this pin would show no data."
    );
    rerender(
      <PinDefinerPreviewDiffUI
        now={{ kind: "map" }}
        after={{ kind: "map" }}
        toEachViewer={false}
      />
    );
    expect(screen.getByTestId("preview-map")).toBeInTheDocument();
    rerender(
      <PinDefinerPreviewDiffUI now={side([])} after={side([])} toEachViewer />
    );
    expect(screen.getByTestId("preview-empty")).toBeInTheDocument();
    rerender(
      <PinDefinerPreviewDiffUI now={null} after={side([])} toEachViewer />
    );
    expect(
      screen.getByRole("progressbar", { name: "Loading the preview" })
    ).toBeInTheDocument();
  });
});
