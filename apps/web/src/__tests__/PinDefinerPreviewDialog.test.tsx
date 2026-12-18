import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { PinDefinerPreviewDialogUI } =
  await import("../components/PinDefinerPreviewDialog.component");

const ROWS = {
  kind: "rows" as const,
  rows: [
    { name: "big", amount: 100 },
    { name: "small", amount: 10 },
  ],
  truncated: false,
};

const props = () => ({
  open: true,
  onClose: jest.fn(),
  onConfirm: jest.fn(),
  currentName: "Ana",
  targetName: "Finance analysts",
  before: ROWS,
  after: { ...ROWS, rows: [ROWS.rows[0]!] },
  isPending: false,
  serverError: null,
});

describe("PinDefinerPreviewDialogUI (#1248)", () => {
  const user = userEvent.setup();

  it("shows both samples, side by side, named by whose access", async () => {
    render(<PinDefinerPreviewDialogUI {...props()} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Change whose access this pin runs with",
    });
    expect(dialog).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "Now, as Ana" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "After, as Finance analysts" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("small")).toHaveLength(1);
  });

  it("does not render when closed", () => {
    render(<PinDefinerPreviewDialogUI {...props()} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has no axe violations when open, and with a server error", async () => {
    const { rerender } = render(<PinDefinerPreviewDialogUI {...props()} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <PinDefinerPreviewDialogUI
        {...props()}
        serverError={{ message: "Not a member", code: "TEST" }}
      />
    );
    await screen.findByText(/Not a member/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("confirms on click, and once on a real Enter", async () => {
    const p = props();
    render(<PinDefinerPreviewDialogUI {...p} />);
    const confirm = await screen.findByRole("button", { name: "Confirm" });
    await user.click(confirm);
    expect(p.onConfirm).toHaveBeenCalledTimes(1);
    confirm.focus();
    await user.keyboard("{Enter}");
    expect(p.onConfirm).toHaveBeenCalledTimes(2);
  });

  it("can't confirm while a sample is loading", async () => {
    const p = props();
    render(<PinDefinerPreviewDialogUI {...p} after={null} />);
    const confirm = await screen.findByRole("button", { name: "Confirm" });
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("progressbar", {
        name: "Loading After, as Finance analysts",
      })
    ).toBeInTheDocument();
    confirm.focus();
    await user.keyboard("{Enter}");
    expect(p.onConfirm).not.toHaveBeenCalled();
  });

  it("shows the saving state and can't be closed or confirmed while pending", async () => {
    const p = props();
    render(<PinDefinerPreviewDialogUI {...p} isPending />);
    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect(saving).toHaveAttribute("aria-disabled", "true");
    saving.focus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.keyboard("{Escape}");
    expect(p.onConfirm).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it("calls onClose on Cancel", async () => {
    const p = props();
    render(<PinDefinerPreviewDialogUI {...p} />);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("renders a FormAlert only for a server error", async () => {
    const { rerender } = render(<PinDefinerPreviewDialogUI {...props()} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <PinDefinerPreviewDialogUI
        {...props()}
        serverError={{ message: "You aren't in this group", code: "X" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You aren't in this group"
    );
  });

  it("says when an access would read nothing, and when the pin is a map", async () => {
    render(
      <PinDefinerPreviewDialogUI
        {...props()}
        before={{ kind: "map" }}
        after={{ kind: "unavailable", code: "PORTAL_RESULT_DATA_UNAVAILABLE" }}
      />
    );
    expect(await screen.findByTestId("preview-side-map")).toBeInTheDocument();
    expect(screen.getByTestId("preview-side-unavailable")).toHaveTextContent(
      /would show no data/
    );
  });
});
