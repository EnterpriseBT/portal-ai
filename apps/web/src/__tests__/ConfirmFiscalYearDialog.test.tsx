import { jest } from "@jest/globals";

const { render, screen, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { ConfirmFiscalYearDialogUI } =
  await import("../components/ConfirmFiscalYearDialog.component");

const props = {
  open: true,
  setName: "Retail calendar",
  followerCount: 3,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("ConfirmFiscalYearDialogUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("says what moves, with no axe violations", async () => {
    render(<ConfirmFiscalYearDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Make Retail calendar your fiscal year?",
    });
    expect(dialog).toHaveAccessibleDescription(
      /3 sets follow the fiscal year and will move with it/
    );
    await expectNoAxeViolations(dialog);
  });

  it("counts one follower, and leaves followers out when there are none", async () => {
    const { rerender } = render(
      <ConfirmFiscalYearDialogUI {...props} followerCount={1} />
    );
    expect(
      await screen.findByText(/1 set follows the fiscal year/)
    ).toBeInTheDocument();
    rerender(<ConfirmFiscalYearDialogUI {...props} followerCount={0} />);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/follow/);
  });

  it("does not render when closed", () => {
    render(<ConfirmFiscalYearDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirms on click and on Enter, and closes on Cancel", async () => {
    render(<ConfirmFiscalYearDialogUI {...props} />);
    const confirm = await screen.findByRole("button", {
      name: "Change fiscal year",
    });
    await user.click(confirm);
    confirm.focus();
    await pressEnter(confirm);
    expect(props.onConfirm).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("can't be dismissed while saving", async () => {
    render(<ConfirmFiscalYearDialogUI {...props} isPending />);
    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect(saving).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("shows a refusal, with no axe violations, and no alert without one", async () => {
    const { rerender } = render(<ConfirmFiscalYearDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <ConfirmFiscalYearDialogUI
        {...props}
        serverError={{
          message: "Sets of months follow the fiscal year.",
          code: "PERIOD_SET_ANCHOR_MISMATCH",
        }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Sets of months");
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });
});
