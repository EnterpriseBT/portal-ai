import { jest } from "@jest/globals";

const { render, screen, within, fireEvent, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { DeleteUnitDialogUI } =
  await import("../components/DeleteUnitDialog.component");

const props = {
  open: true,
  unitLabel: "Desks",
  inUse: null,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("DeleteUnitDialogUI (#1349)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("names the unit, with no axe violations", async () => {
    render(<DeleteUnitDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", { name: "Delete Desks" });
    expect(dialog).toHaveTextContent("cannot be undone");
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<DeleteUnitDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirms on Delete and on Enter, and closes on Cancel", async () => {
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    render(
      <DeleteUnitDialogUI {...props} onConfirm={onConfirm} onClose={onClose} />
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await pressEnter(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can't be dismissed while deleting", async () => {
    const onClose = jest.fn();
    render(<DeleteUnitDialogUI {...props} isPending onClose={onClose} />);
    expect(
      await screen.findByRole("button", { name: "Deleting…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("lists the columns that use it and counts those the caller can't see", async () => {
    render(
      <DeleteUnitDialogUI
        {...props}
        inUse={{
          referrers: [
            { type: "column_definition", id: "c1", name: "Desk count" },
          ],
          hiddenCount: 2,
        }}
        serverError={{ message: "This unit is in use.", code: "UNIT_IN_USE" }}
      />
    );
    const list = await screen.findByRole("list", {
      name: "Columns that use Desks",
    });
    expect(
      within(list).getByRole("link", { name: /Desk count/ })
    ).toHaveAttribute("href", "/column-definitions/c1");
    expect(screen.getByText("and 2 more you can't see")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("in use");
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("holds Delete after a refusal, on click and on Enter", async () => {
    const onConfirm = jest.fn();
    render(
      <DeleteUnitDialogUI
        {...props}
        onConfirm={onConfirm}
        inUse={{ referrers: [], hiddenCount: 1 }}
      />
    );
    const del = await screen.findByRole("button", { name: "Delete" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("Change these columns' unit first");
    expect(screen.getByText("1 column you can't see")).toBeInTheDocument();
    await user.click(del);
    del.focus();
    await pressEnter(del);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows no alert without a server error", async () => {
    render(<DeleteUnitDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
