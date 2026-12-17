import { jest } from "@jest/globals";

const {
  render,
  screen,
  fireEvent,
  pressEnter,
  waitFor,
  expectNoAxeViolations,
} = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { ConfirmBulkActionDialog } =
  await import("../components/ConfirmBulkActionDialog.component");

const props = {
  open: true,
  title: "Delete records",
  message: "Delete 12 records from Contacts?",
  confirmLabel: "Delete 12 records",
  pendingLabel: "Starting…",
  destructive: true,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};
const confirm = () => screen.getByRole("button", { name: "Delete 12 records" });
const typedField = () =>
  screen.getByLabelText(/Type "Contacts" to confirm/) as HTMLInputElement;

describe("ConfirmBulkActionDialog (#1304)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("renders its title and the count", () => {
    render(<ConfirmBulkActionDialog {...props} />);
    expect(screen.getByText("Delete records")).toBeInTheDocument();
    expect(screen.getByText(/12 records from Contacts/)).toBeInTheDocument();
  });

  it("does not render when closed", () => {
    render(<ConfirmBulkActionDialog {...props} open={false} />);
    expect(screen.queryByText("Delete records")).not.toBeInTheDocument();
  });

  it("has no axe violations, with and without a server error", async () => {
    const { rerender } = render(<ConfirmBulkActionDialog {...props} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <ConfirmBulkActionDialog
        {...props}
        typedConfirmation="Contacts"
        serverError={{ message: "Locked", code: "ENTITY_LOCKED_BY_JOB" }}
      />
    );
    await screen.findByText("Locked");
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("confirms on click, and on Enter from the focused confirm button", async () => {
    const onConfirm = jest.fn();
    render(<ConfirmBulkActionDialog {...props} onConfirm={onConfirm} />);
    fireEvent.click(confirm());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    confirm().focus();
    await pressEnter(confirm());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("a typed confirmation blocks until the name matches, then submits on Enter", async () => {
    const onConfirm = jest.fn();
    render(
      <ConfirmBulkActionDialog
        {...props}
        typedConfirmation="Contacts"
        onConfirm={onConfirm}
      />
    );
    expect(typedField()).toBeRequired();
    await waitFor(() => expect(typedField()).toHaveFocus());
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText(/exactly to confirm/)).toBeInTheDocument();
    expect(typedField()).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(typedField(), "Contacts");
    await pressEnter(typedField());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("refuses the name with a different case or a trailing space", async () => {
    const onConfirm = jest.fn();
    render(
      <ConfirmBulkActionDialog
        {...props}
        typedConfirmation="Contacts"
        onConfirm={onConfirm}
      />
    );
    await waitFor(() => expect(typedField()).toHaveFocus());
    await userEvent.type(typedField(), "contacts");
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText(/exactly to confirm/)).toBeInTheDocument();
    await userEvent.clear(typedField());
    await userEvent.type(typedField(), "Contacts ");
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(typedField()).toHaveAttribute("aria-invalid", "true");
  });

  it("Cancel closes, even with an empty required field, showing no error", () => {
    const onClose = jest.fn();
    render(
      <ConfirmBulkActionDialog
        {...props}
        typedConfirmation="Contacts"
        onClose={onClose}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/exactly to confirm/)).not.toBeInTheDocument();
  });

  it("while pending: relabels, and nothing closes it", async () => {
    const onClose = jest.fn();
    render(<ConfirmBulkActionDialog {...props} isPending onClose={onClose} />);
    const starting = screen.getByRole("button", { name: /Starting/ });
    expect(starting).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a server error only when there is one", () => {
    const { rerender } = render(<ConfirmBulkActionDialog {...props} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(
      <ConfirmBulkActionDialog
        {...props}
        serverError={{ message: "Locked", code: "ENTITY_LOCKED_BY_JOB" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Locked");
  });

  it("renders the action's extra controls", () => {
    render(
      <ConfirmBulkActionDialog {...props}>
        <label>
          <input type="checkbox" /> Email the new links
        </label>
      </ConfirmBulkActionDialog>
    );
    expect(screen.getByLabelText(/Email the new links/)).toBeInTheDocument();
  });
});
