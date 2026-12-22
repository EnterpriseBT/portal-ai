import { jest } from "@jest/globals";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { NumberColumnSettingsUI } =
  await import("../components/NumberColumnSettings.component");
const { NO_UNIT } = await import("../components/UnitPicker.component");

const props = {
  scale: 2,
  unit: NO_UNIT,
  orgUnits: [],
  onScaleChange: jest.fn(),
  onUnitChange: jest.fn(),
  scaleChanged: false,
  addUnitGate: { kind: "allow" } as const,
  onAddUnit: jest.fn(),
};

describe("NumberColumnSettingsUI (#1349)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("shows the decimal places and the unit, with no axe violations", async () => {
    const { container } = render(<NumberColumnSettingsUI {...props} />);
    expect(
      screen.getByRole("combobox", { name: "Decimal places" })
    ).toHaveTextContent("2 — 0.01");
    expect(
      screen.getByRole("combobox", { name: "Currency" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ties to the nearest even digit/)
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("sets the places, or exact", async () => {
    const onScaleChange = jest.fn();
    render(<NumberColumnSettingsUI {...props} onScaleChange={onScaleChange} />);
    await user.click(screen.getByRole("combobox", { name: "Decimal places" }));
    await user.click(
      await screen.findByRole("option", { name: "0 — whole numbers" })
    );
    expect(onScaleChange).toHaveBeenLastCalledWith(0);
    await user.click(screen.getByRole("combobox", { name: "Decimal places" }));
    await user.click(
      await screen.findByRole("option", { name: "Exact, as given" })
    );
    expect(onScaleChange).toHaveBeenLastCalledWith(null);
  });

  it("shows exact when the column keeps values as given", () => {
    render(<NumberColumnSettingsUI {...props} scale={null} />);
    expect(
      screen.getByRole("combobox", { name: "Decimal places" })
    ).toHaveTextContent("Exact, as given");
  });

  it("says stored values are re-checked only when the places change", () => {
    const { rerender } = render(<NumberColumnSettingsUI {...props} />);
    expect(screen.queryByText(/re-checked/)).toBeNull();
    rerender(<NumberColumnSettingsUI {...props} scaleChanged />);
    expect(
      screen.getByText(/re-checked at the new number of places/)
    ).toBeInTheDocument();
  });
});
