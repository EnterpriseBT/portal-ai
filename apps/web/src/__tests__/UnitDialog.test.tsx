import { jest } from "@jest/globals";

const { render, screen, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { UnitDialogUI } = await import("../components/UnitDialog.component");

const props = {
  open: true,
  editing: null,
  isPending: false,
  serverError: null,
  onSubmit: jest.fn(),
  onClose: jest.fn(),
};

describe("UnitDialogUI (#1349)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("adds a unit, with no axe violations", async () => {
    render(<UnitDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", { name: "Add unit" });
    expect(screen.getByLabelText(/Name/)).toBeRequired();
    expect(screen.getByLabelText(/Shown after values/)).toBeRequired();
    expect(screen.getByLabelText(/Key/)).toBeRequired();
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<UnitDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("submits the unit on the button and on Enter", async () => {
    const onSubmit = jest.fn();
    render(<UnitDialogUI {...props} onSubmit={onSubmit} />);
    await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/Name/), "Desks");
    await user.type(screen.getByLabelText(/Shown after values/), "desks");
    await user.type(screen.getByLabelText(/Key/), "desk");
    await user.click(screen.getByRole("button", { name: "Add unit" }));
    expect(onSubmit).toHaveBeenCalledWith({
      key: "desk",
      label: "Desks",
      suffix: "desks",
    });
    await pressEnter(screen.getByLabelText(/Key/));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("previews how values will show", async () => {
    render(<UnitDialogUI {...props} />);
    await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/Shown after values/), "desks");
    expect(screen.getByText(/Shows as/)).toHaveTextContent("1,200 desks");
  });

  it("shows field errors on an invalid submit and marks the fields invalid", async () => {
    const onSubmit = jest.fn();
    render(<UnitDialogUI {...props} onSubmit={onSubmit} />);
    await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/Key/), "Desk");
    await user.click(screen.getByRole("button", { name: "Add unit" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Key/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByText(/lowercase letters/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Name/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  it("closes on Cancel without flagging an empty field", async () => {
    const onClose = jest.fn();
    render(<UnitDialogUI {...props} onClose={onClose} />);
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/is required/)).toBeNull();
  });

  it("can't be dismissed while saving", async () => {
    const onClose = jest.fn();
    render(<UnitDialogUI {...props} isPending onClose={onClose} />);
    expect(
      await screen.findByRole("button", { name: "Saving…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renames a unit without changing its key", async () => {
    const onSubmit = jest.fn();
    render(
      <UnitDialogUI
        {...props}
        editing={{ key: "desk", label: "Desks", suffix: "desks" }}
        onSubmit={onSubmit}
      />
    );
    await screen.findByRole("dialog", { name: "Edit Desks" });
    expect(screen.getByLabelText(/Key/)).toBeDisabled();
    expect(screen.getByText("A unit's key can't change.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Name/));
    await user.type(screen.getByLabelText(/Name/), "Workstations");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith({
      key: "desk",
      label: "Workstations",
      suffix: "desks",
    });
  });

  it("shows a server error, with no axe violations", async () => {
    render(
      <UnitDialogUI
        {...props}
        serverError={{
          message: "That key is taken.",
          code: "UNIT_KEY_TAKEN",
        }}
      />
    );
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByRole("alert")).toHaveTextContent("That key is taken.");
    await expectNoAxeViolations(dialog);
  });

  it("shows no alert without a server error", async () => {
    render(<UnitDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
