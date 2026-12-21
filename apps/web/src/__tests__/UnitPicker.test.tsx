import { jest } from "@jest/globals";

import type { OrgUnit } from "@portalai/core/models";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { UnitPickerUI, NO_UNIT } =
  await import("../components/UnitPicker.component");

const desk: OrgUnit = {
  id: "u1",
  organizationId: "org-1",
  key: "desk",
  label: "Desks",
  suffix: "desks",
  created: 1,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

const props = {
  value: NO_UNIT,
  orgUnits: [desk],
  onChange: jest.fn(),
  addGate: { kind: "allow" } as const,
  onAddUnit: jest.fn(),
};

describe("UnitPickerUI (#1349)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("offers a currency and a unit, with no axe violations", async () => {
    const { container } = render(<UnitPickerUI {...props} />);
    expect(
      screen.getByRole("combobox", { name: "Currency" })
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Unit" })).toBeInTheDocument();
    expect(screen.getByText(/doesn.t convert them/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("picks a currency", async () => {
    const onChange = jest.fn();
    render(<UnitPickerUI {...props} onChange={onChange} />);
    await user.type(screen.getByRole("combobox", { name: "Currency" }), "EUR");
    await user.click(await screen.findByRole("option", { name: /EUR — Euro/ }));
    expect(onChange).toHaveBeenCalledWith({ ...NO_UNIT, currency: "EUR" });
  });

  it("picks a built-in unit, keeping the currency for a rate", async () => {
    const onChange = jest.fn();
    render(
      <UnitPickerUI
        {...props}
        value={{ ...NO_UNIT, currency: "USD" }}
        onChange={onChange}
      />
    );
    await user.type(screen.getByRole("combobox", { name: "Unit" }), "Square");
    await user.click(
      await screen.findByRole("option", { name: /Square feet \(sq ft\)/ })
    );
    expect(onChange).toHaveBeenCalledWith({
      currency: "USD",
      builtin: "sqft",
      orgUnitId: null,
    });
  });

  it("picks the organization's own unit", async () => {
    const onChange = jest.fn();
    render(<UnitPickerUI {...props} onChange={onChange} />);
    await user.type(screen.getByRole("combobox", { name: "Unit" }), "Desk");
    await user.click(
      await screen.findByRole("option", { name: /Desks \(desks\)/ })
    );
    expect(onChange).toHaveBeenCalledWith({
      currency: null,
      builtin: null,
      orgUnitId: "u1",
    });
  });

  it("shows the selected unit", () => {
    render(<UnitPickerUI {...props} value={{ ...NO_UNIT, orgUnitId: "u1" }} />);
    expect(screen.getByRole("combobox", { name: "Unit" })).toHaveValue(
      "Desks (desks)"
    );
  });

  it("opens the add-unit dialog from a button reading Add", async () => {
    const onAddUnit = jest.fn();
    render(<UnitPickerUI {...props} onAddUnit={onAddUnit} />);
    const add = screen.getByRole("button", { name: "Add unit" });
    expect(add).toHaveTextContent(/^Add$/);
    await user.click(add);
    expect(onAddUnit).toHaveBeenCalledTimes(1);
  });

  it("holds Add unit without permission, saying why", async () => {
    const onAddUnit = jest.fn();
    render(
      <UnitPickerUI
        {...props}
        onAddUnit={onAddUnit}
        addGate={{ kind: "disable", reason: "Ask for access to add units" }}
      />
    );
    const add = screen.getByRole("button", { name: "Add unit" });
    expect(add).toHaveAccessibleDescription("Ask for access to add units");
    await user.click(add);
    expect(onAddUnit).not.toHaveBeenCalled();
  });
});
