const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { PinDefinerPreviewSideUI } =
  await import("../components/PinDefinerPreviewSide.component");

describe("PinDefinerPreviewSideUI (#1248)", () => {
  it("draws a named sample table, and has no axe violations", async () => {
    const { container } = render(
      <PinDefinerPreviewSideUI
        heading="After, as Finance analysts"
        side={{ kind: "rows", rows: [{ name: "big" }], truncated: false }}
      />
    );
    expect(
      screen.getByRole("table", { name: "After, as Finance analysts" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("notes a truncated sample and the columns it leaves out", () => {
    const row = Object.fromEntries(
      ["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => [k, 1])
    );
    render(
      <PinDefinerPreviewSideUI
        heading="Now"
        side={{ kind: "rows", rows: [row], truncated: true }}
      />
    );
    expect(screen.getByText(/Showing the first 1 rows/)).toBeInTheDocument();
    expect(screen.getByText(/2 more columns aren't shown/)).toBeInTheDocument();
  });

  it("says when there are no rows", () => {
    render(
      <PinDefinerPreviewSideUI
        heading="Now"
        side={{ kind: "rows", rows: [], truncated: false }}
      />
    );
    expect(screen.getByTestId("preview-side-empty")).toBeInTheDocument();
  });
});
