const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { PinAccessChipUI } =
  await import("../components/PinAccessChip.component");

describe("PinAccessChipUI (#1248)", () => {
  it("names the access in bold after its lead-in, with its icon", async () => {
    const { container } = render(
      <PinAccessChipUI
        kind="group"
        prefix="Current:"
        name="Finance analysts (group)"
        data-testid="chip"
      />
    );
    const chip = screen.getByTestId("chip");
    expect(chip).toHaveTextContent("Current: Finance analysts (group)");
    expect(chip.querySelector("strong")).toHaveTextContent(
      "Finance analysts (group)"
    );
    expect(
      chip.querySelector('[data-testid="GroupsOutlinedIcon"]')
    ).not.toBeNull();
    await expectNoAxeViolations(container);
  });
});
