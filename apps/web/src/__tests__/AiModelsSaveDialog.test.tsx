import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const { AiModelsSaveDialogUI, CONTEXT_WARNING } =
  await import("../components/AiModelsSaveDialog.component");

const props = {
  open: true,
  changes: [
    {
      role: "chart_codegen" as const,
      name: "Chart builder",
      from: "Default (Claude Opus 4.8)",
      to: "Claude Sonnet 4.6",
    },
  ],
  showContextWarning: false,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("AiModelsSaveDialogUI (#1178)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("renders its title and lists each change", async () => {
    render(<AiModelsSaveDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Save AI model changes",
    });
    const list = within(dialog).getByRole("list", { name: "Changes" });
    expect(list).toHaveTextContent(
      "Chart builder: Default (Claude Opus 4.8) → Claude Sonnet 4.6"
    );
    expect(dialog).not.toHaveTextContent(CONTEXT_WARNING);
  });

  it("warns about existing sessions only when asked to", async () => {
    render(<AiModelsSaveDialogUI {...props} showContextWarning />);
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      CONTEXT_WARNING
    );
  });

  it("has no axe violations when open", async () => {
    render(<AiModelsSaveDialogUI {...props} showContextWarning />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error", async () => {
    render(
      <AiModelsSaveDialogUI
        {...props}
        serverError={{
          message: "Not in your plan",
          code: "AI_MODEL_NOT_IN_PLAN",
        }}
      />
    );
    await screen.findByText(/Not in your plan/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("does not render when closed", () => {
    render(<AiModelsSaveDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("calls onConfirm on Save", async () => {
    const onConfirm = jest.fn();
    render(<AiModelsSaveDialogUI {...props} onConfirm={onConfirm} />);
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("confirms exactly once on a real Enter key press", async () => {
    const onConfirm = jest.fn();
    render(<AiModelsSaveDialogUI {...props} onConfirm={onConfirm} />);
    (await screen.findByRole("button", { name: "Save" })).focus();
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Cancel", async () => {
    const onClose = jest.fn();
    render(<AiModelsSaveDialogUI {...props} onClose={onClose} />);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the saving state and can't be dismissed while pending", async () => {
    const onClose = jest.fn();
    render(<AiModelsSaveDialogUI {...props} onClose={onClose} isPending />);
    expect(
      await screen.findByRole("button", { name: "Saving…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders a FormAlert for a server error, and none without one", async () => {
    const { rerender } = render(
      <AiModelsSaveDialogUI
        {...props}
        serverError={{
          message: "Not in your plan",
          code: "AI_MODEL_NOT_IN_PLAN",
        }}
      />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not in your plan"
    );
    rerender(<AiModelsSaveDialogUI {...props} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
