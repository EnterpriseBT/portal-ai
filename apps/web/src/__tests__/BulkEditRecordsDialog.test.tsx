import { jest } from "@jest/globals";

import type { ResolvedColumn } from "@portalai/core/contracts";

const {
  render,
  screen,
  fireEvent,
  pressEnter,
  waitFor,
  expectNoAxeViolations,
} = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { BulkEditRecordsDialog } =
  await import("../components/BulkEditRecordsDialog.component");

const col = (key: string, over: Partial<ResolvedColumn> = {}) =>
  ({
    key,
    normalizedKey: key,
    label: key[0].toUpperCase() + key.slice(1),
    type: "string",
    required: false,
    enumValues: null,
    defaultValue: null,
    canonicalFormat: null,
    ...over,
  }) as ResolvedColumn;

const props = {
  open: true,
  columns: [col("region"), col("label", { required: true })],
  count: 3,
  isPending: false,
  serverError: null,
  onSubmit: jest.fn(),
  onClose: jest.fn(),
};
const update = () => screen.getByRole("button", { name: "Update 3" });

describe("BulkEditRecordsDialog (#1304)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("renders with every field left unchanged", () => {
    render(<BulkEditRecordsDialog {...props} />);
    expect(screen.getByText("Edit records")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Set Region" })
    ).not.toBeChecked();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("does not render when closed", () => {
    render(<BulkEditRecordsDialog {...props} open={false} />);
    expect(screen.queryByText("Edit records")).not.toBeInTheDocument();
  });

  it("has no axe violations, with and without a server error", async () => {
    const { rerender } = render(<BulkEditRecordsDialog {...props} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <BulkEditRecordsDialog
        {...props}
        serverError={{ message: "Locked", code: "ENTITY_LOCKED_BY_JOB" }}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("refuses to submit with no field set", async () => {
    const onSubmit = jest.fn();
    render(<BulkEditRecordsDialog {...props} onSubmit={onSubmit} />);
    fireEvent.click(update());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText("Choose at least one field to set")
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Set Region" })).toHaveFocus()
    );
  });

  it("sends only the fields set, and submits on Enter", async () => {
    const onSubmit = jest.fn();
    render(<BulkEditRecordsDialog {...props} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Set Region" }));
    const field = screen.getByRole("textbox", { name: /Region/ });
    await userEvent.type(field, "EMEA");
    await pressEnter(field);
    expect(onSubmit).toHaveBeenCalledWith({ region: "EMEA" });
  });

  it("refuses an incomplete date that's set (#1398)", async () => {
    const onSubmit = jest.fn();
    render(
      <BulkEditRecordsDialog
        {...props}
        columns={[col("due", { type: "date" })]}
        onSubmit={onSubmit}
      />
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Set Due" }));
    await userEvent.click(screen.getByRole("spinbutton", { name: "Day" }));
    await userEvent.keyboard("15");
    fireEvent.click(update());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
  });

  it("validates a required field that's set but empty", async () => {
    const onSubmit = jest.fn();
    render(<BulkEditRecordsDialog {...props} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Set Label" }));
    fireEvent.click(update());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Label is required")).toBeInTheDocument();
    const field = screen.getByRole("textbox", { name: /Label/ });
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toBeRequired();
  });

  it("Cancel closes", () => {
    const onClose = jest.fn();
    render(<BulkEditRecordsDialog {...props} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("while pending: relabels, and nothing closes it", async () => {
    const onClose = jest.fn();
    render(<BulkEditRecordsDialog {...props} isPending onClose={onClose} />);
    expect(screen.getByRole("button", { name: /Starting/ })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a server error only when there is one", () => {
    const { rerender } = render(<BulkEditRecordsDialog {...props} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(
      <BulkEditRecordsDialog
        {...props}
        serverError={{ message: "Locked", code: "ENTITY_LOCKED_BY_JOB" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Locked");
  });
});
