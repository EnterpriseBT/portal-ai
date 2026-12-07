import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";
import type { InvitationResponse } from "@portalai/core/contracts";

const { render, screen, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { ResendInvitationDialog } =
  await import("../components/ResendInvitationDialog.component");

const invitation = {
  id: "inv-1",
  email: "sam@example.com",
} as unknown as InvitationResponse;

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  invitation,
  onConfirm: jest.fn(),
  isPending: false,
  serverError: null,
};

describe("ResendInvitationDialog (#1184)", () => {
  const user = userEvent.setup();

  beforeEach(() => jest.clearAllMocks());

  it("names the invitee and offers the email ticked by default", () => {
    render(<ResendInvitationDialog {...defaultProps} />);
    expect(screen.getByText("Resend invitation")).toBeInTheDocument();
    expect(screen.getByText("sam@example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Email the new link" })
    ).toBeChecked();
  });

  it("does not render when closed", () => {
    render(<ResendInvitationDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("Resend invitation")).not.toBeInTheDocument();
  });

  it("resends with the email by default", async () => {
    const onConfirm = jest.fn();
    render(<ResendInvitationDialog {...defaultProps} onConfirm={onConfirm} />);
    await user.click(screen.getByRole("button", { name: "Resend" }));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it("resends without the email when unticked", async () => {
    const onConfirm = jest.fn();
    render(<ResendInvitationDialog {...defaultProps} onConfirm={onConfirm} />);
    await user.click(
      screen.getByRole("checkbox", { name: "Email the new link" })
    );
    await user.click(screen.getByRole("button", { name: "Resend" }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it("confirms exactly once on a real Enter key press on Resend", async () => {
    const onConfirm = jest.fn();
    render(<ResendInvitationDialog {...defaultProps} onConfirm={onConfirm} />);
    // The checkbox takes focus on open; let it land before moving on.
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Email the new link" })
      ).toHaveFocus()
    );
    screen.getByRole("button", { name: "Resend" }).focus();
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Cancel", async () => {
    const onClose = jest.fn();
    render(<ResendInvitationDialog {...defaultProps} onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the loading state and can't be dismissed while pending", async () => {
    const onClose = jest.fn();
    render(
      <ResendInvitationDialog {...defaultProps} onClose={onClose} isPending />
    );
    expect(
      screen.getByRole("button", { name: "Resending..." })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders a FormAlert for a server error, and none without one", () => {
    const { rerender } = render(<ResendInvitationDialog {...defaultProps} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(
      <ResendInvitationDialog
        {...defaultProps}
        serverError={{ message: "Invitation not found", code: "X" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("not found");
  });

  it("has no axe violations when open, and with a server error", async () => {
    const { rerender } = render(<ResendInvitationDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <ResendInvitationDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });
});
