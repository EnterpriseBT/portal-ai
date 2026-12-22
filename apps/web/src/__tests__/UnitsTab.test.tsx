import { jest } from "@jest/globals";

import type { OrgUnit } from "@portalai/core/models";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { UnitsTabUI } = await import("../components/UnitsTab.component");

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
  units: [desk],
  editGate: { kind: "allow" } as const,
  onAdd: jest.fn(),
  onEdit: jest.fn(),
  onDelete: jest.fn(),
};

describe("UnitsTabUI (#1349)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("lists the built-ins and the organization's units, with no axe violations", async () => {
    const { container } = render(<UnitsTabUI {...props} />);
    const table = screen.getByRole("table", { name: "Units" });
    const sqft = within(table).getByText("Square feet").closest("tr")!;
    expect(within(sqft).getByText("Built-in")).toBeInTheDocument();
    expect(sqft.textContent).toContain("1,200\u00a0sq ft");
    const desks = within(table).getByText("Desks").closest("tr")!;
    expect(within(desks).queryByText("Built-in")).toBeNull();
    expect(desks.textContent).toContain("1,200\u00a0desks");
    await expectNoAxeViolations(container);
  });

  it("offers edit and delete on the organization's units only", async () => {
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    render(<UnitsTabUI {...props} onEdit={onEdit} onDelete={onDelete} />);
    expect(
      screen.queryByRole("button", { name: "Edit Square feet" })
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Edit Desks" }));
    await user.click(screen.getByRole("button", { name: "Delete Desks" }));
    expect(onEdit).toHaveBeenCalledWith(desk);
    expect(onDelete).toHaveBeenCalledWith(desk);
  });

  it("adds a unit", async () => {
    const onAdd = jest.fn();
    render(<UnitsTabUI {...props} onAdd={onAdd} />);
    await user.click(screen.getByRole("button", { name: "Add unit" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("is read-only without permission, saying why", async () => {
    const onAdd = jest.fn();
    render(
      <UnitsTabUI
        {...props}
        onAdd={onAdd}
        editGate={{ kind: "disable", reason: "Ask for access to edit units" }}
      />
    );
    const add = screen.getByRole("button", { name: "Add unit" });
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveAccessibleDescription("Ask for access to edit units");
    await user.click(add);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("says the built-ins are always there when the organization has none", () => {
    render(<UnitsTabUI {...props} units={[]} />);
    expect(screen.getByText(/You haven't added any units/)).toBeInTheDocument();
  });
});
