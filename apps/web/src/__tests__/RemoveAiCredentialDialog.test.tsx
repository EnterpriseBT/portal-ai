import { jest } from "@jest/globals";

const { render, screen, fireEvent, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { RemoveAiCredentialDialogUI } =
  await import("../components/RemoveAiCredentialDialog.component");

const props = {
  open: true,
  accountName: "Acme Anthropic key",
  usedBy: [] as string[],
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("RemoveAiCredentialDialogUI (#1181)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("names the account and is described by its message", async () => {
    render(<RemoveAiCredentialDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Acme Anthropic key",
    });
    expect(dialog).toHaveAccessibleDescription(/can't be recovered/);
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<RemoveAiCredentialDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says which features run on the account", async () => {
    render(
      <RemoveAiCredentialDialogUI
        {...props}
        usedBy={["Portal agent", "Chart builder"]}
      />
    );
    expect(
      await screen.findByText(
        "Portal agent, Chart builder run on this account. Move them to another account before removing it."
      )
    ).toBeInTheDocument();
  });

  it("confirms on Remove and on Enter, and closes on Cancel", async () => {
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    render(
      <RemoveAiCredentialDialogUI
        {...props}
        onConfirm={onConfirm}
        onClose={onClose}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await pressEnter(screen.getByRole("button", { name: "Remove" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can't be dismissed while removing", async () => {
    const onClose = jest.fn();
    render(
      <RemoveAiCredentialDialogUI {...props} isPending onClose={onClose} />
    );
    expect(
      await screen.findByRole("button", { name: "Removing…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a refusal, with no axe violations, and no alert without one", async () => {
    const { rerender } = render(
      <RemoveAiCredentialDialogUI
        {...props}
        serverError={{
          message: "Portal agent runs on this account.",
          code: "AI_CREDENTIAL_IN_USE",
        }}
      />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "runs on this account"
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(<RemoveAiCredentialDialogUI {...props} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
