import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { AiCredentialUseForDialogUI } =
  await import("../components/AiCredentialUseForDialog.component");
const { USE_FOR_ROLES } = await import("../stories/ai-models-fixtures");

const props = {
  open: true,
  accountName: "Acme Anthropic key",
  roles: USE_FOR_ROLES,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("AiCredentialUseForDialogUI (#1178)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("lists that provider's features, ticked", async () => {
    render(<AiCredentialUseForDialogUI {...props} />);
    expect(
      await screen.findByRole("dialog", { name: "Use Acme Anthropic key for" })
    ).toBeInTheDocument();
    for (const r of USE_FOR_ROLES) {
      expect(screen.getByRole("checkbox", { name: r.name })).toBeChecked();
    }
  });

  it("focuses the first feature when it opens", async () => {
    render(<AiCredentialUseForDialogUI {...props} />);
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Portal agent" })
      ).toHaveFocus()
    );
  });

  it("ticks the roles that arrive after mount, on open", async () => {
    const { rerender } = render(
      <AiCredentialUseForDialogUI {...props} open={false} roles={[]} />
    );
    rerender(<AiCredentialUseForDialogUI {...props} />);
    for (const r of USE_FOR_ROLES) {
      expect(
        await screen.findByRole("checkbox", { name: r.name })
      ).toBeChecked();
    }
  });

  it("does not render when closed", () => {
    render(<AiCredentialUseForDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has no axe violations when open, and with a server error", async () => {
    const { rerender } = render(<AiCredentialUseForDialogUI {...props} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <AiCredentialUseForDialogUI
        {...props}
        serverError={{ message: "Couldn't save", code: "X" }}
      />
    );
    await screen.findByText(/Couldn't save/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("confirms with the ticked features only", async () => {
    const onConfirm = jest.fn();
    render(<AiCredentialUseForDialogUI {...props} onConfirm={onConfirm} />);
    await user.click(
      await screen.findByRole("checkbox", { name: "Chart builder" })
    );
    await user.click(screen.getByRole("button", { name: "Use for these" }));
    expect(onConfirm).toHaveBeenCalledWith([
      "agent",
      "spreadsheet_interpret",
      "view_filter_suggester",
    ]);
  });

  it("confirms once on a real Enter key press on the confirm button", async () => {
    const onConfirm = jest.fn();
    render(<AiCredentialUseForDialogUI {...props} onConfirm={onConfirm} />);
    // Let the opening focus land first, or it takes focus back.
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Portal agent" })
      ).toHaveFocus()
    );
    screen.getByRole("button", { name: "Use for these" }).focus();
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Enter on a checkbox doesn't submit", async () => {
    const onConfirm = jest.fn();
    render(<AiCredentialUseForDialogUI {...props} onConfirm={onConfirm} />);
    (await screen.findByRole("checkbox", { name: "Portal agent" })).focus();
    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("calls onClose on Not now", async () => {
    const onClose = jest.fn();
    render(<AiCredentialUseForDialogUI {...props} onClose={onClose} />);
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the saving state and can't be dismissed while pending", async () => {
    const onClose = jest.fn();
    render(
      <AiCredentialUseForDialogUI {...props} onClose={onClose} isPending />
    );
    expect(
      await screen.findByRole("button", { name: "Saving…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders a FormAlert for a server error, and none without one", async () => {
    const { rerender } = render(
      <AiCredentialUseForDialogUI
        {...props}
        serverError={{ message: "Couldn't save", code: "X" }}
      />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save");
    rerender(<AiCredentialUseForDialogUI {...props} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
