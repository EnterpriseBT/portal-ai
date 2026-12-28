const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ImpactSummaryUI } =
  await import("../components/ImpactSummary.component");

describe("ImpactSummaryUI", () => {
  it("lists each nonzero count and leaves a zero out", async () => {
    const { container } = render(
      <ImpactSummaryUI
        items={[
          { count: 3, label: "field mappings" },
          { count: 0, label: "stations" },
        ]}
      />
    );
    expect(screen.getByText("3 field mappings")).toBeInTheDocument();
    expect(screen.queryByText(/stations/)).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("says when nothing else is removed", () => {
    render(<ImpactSummaryUI items={[{ count: 0, label: "stations" }]} />);
    expect(screen.getByText("No associated data found.")).toBeInTheDocument();
  });

  it("shows nothing until the impact is known", () => {
    render(<ImpactSummaryUI items={null} />);
    expect(screen.queryByText(/associated data/)).not.toBeInTheDocument();
  });
});
