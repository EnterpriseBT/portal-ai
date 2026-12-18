import { jest } from "@jest/globals";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { PeriodSetEditorDialogUI } =
  await import("../components/PeriodSetEditorDialog.component");
const {
  FEB_CONTEXT,
  FEB_FISCAL_YEAR,
  FISCAL_QUARTERS,
  GOAL_WINDOW,
  PREVIEW_DATE,
} = await import("../stories/period-sets-fixtures");

const props = {
  open: true,
  editing: null,
  fiscalYear: FEB_CONTEXT,
  previewDate: PREVIEW_DATE,
  isPending: false,
  serverError: null,
  onSubmit: jest.fn(),
  onClose: jest.fn(),
};

describe("PeriodSetEditorDialogUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("renders its fields and a preview, with no axe violations", async () => {
    render(<PeriodSetEditorDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Add period set",
    });
    expect(screen.getByRole("textbox", { name: "Name" })).toBeRequired();
    expect(screen.getByRole("textbox", { name: "Key" })).toBeRequired();
    expect(within(dialog).getByText("FY2026 Q1")).toBeInTheDocument();
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<PeriodSetEditorDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("derives the key from the name and submits on Save", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    await user.type(
      await screen.findByRole("textbox", { name: "Name" }),
      "Fiscal quarters"
    );
    expect(screen.getByRole("textbox", { name: "Key" })).toHaveValue(
      "fiscal_quarters"
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith({
      key: "fiscal_quarters",
      name: "Fiscal quarters",
      definition: {
        kind: "pattern",
        unit: "months",
        anchor: { type: "fiscal_year" },
        monthsPerPeriod: 3,
        fiscalYearLabel: "end",
        nameTemplate: "FY{fy} Q{n}",
      },
    });
  });

  it("submits on Enter in a field", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    await screen.findByRole("dialog");
    await user.type(name, "Quarters{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows field errors on an invalid submit and doesn't submit", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByText("Name is required")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("closes on Cancel without flagging an empty field", async () => {
    const onClose = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onClose={onClose} />);
    await user.click(await screen.findByRole("textbox", { name: "Name" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Name is required")).toBeNull();
  });

  it("can't be dismissed while saving", async () => {
    const onClose = jest.fn();
    render(
      <PeriodSetEditorDialogUI
        {...props}
        editing={FISCAL_QUARTERS}
        isPending
        onClose={onClose}
      />
    );
    expect(
      await screen.findByRole("button", { name: "Saving…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a server error, with no axe violations, and none without one", async () => {
    const { rerender } = render(
      <PeriodSetEditorDialogUI
        {...props}
        serverError={{
          message: "A set with this key already exists.",
          code: "PERIOD_SET_KEY_TAKEN",
        }}
      />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already exists"
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(<PeriodSetEditorDialogUI {...props} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("locks the key when editing", async () => {
    const onSubmit = jest.fn();
    render(
      <PeriodSetEditorDialogUI
        {...props}
        editing={FISCAL_QUARTERS}
        onSubmit={onSubmit}
      />
    );
    expect(await screen.findByText(/Key: quarters/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Key" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.not.objectContaining({ key: expect.anything() })
    );
  });

  it("switches kind, and previews sprints", async () => {
    render(<PeriodSetEditorDialogUI {...props} />);
    await user.click(await screen.findByRole("combobox", { name: /Kind/ }));
    await user.click(
      await screen.findByRole("option", { name: "Repeating cycle (sprints)" })
    );
    expect(screen.getByRole("textbox", { name: "Period names" })).toHaveValue(
      "Sprint {n}"
    );
    expect(screen.getByLabelText(/First period starts/)).toBeInTheDocument();
  });

  it("refuses overlapping listed periods", async () => {
    const onSubmit = jest.fn();
    render(
      <PeriodSetEditorDialogUI
        {...props}
        editing={GOAL_WINDOW}
        onSubmit={onSubmit}
      />
    );
    await user.click(await screen.findByRole("button", { name: "Add period" }));
    await user.type(
      screen.getByRole("textbox", { name: "Period 2 name" }),
      "Overlap"
    );
    await user.type(screen.getByLabelText(/Period 2 start/), "2025-09-01");
    await user.type(screen.getByLabelText(/Period 2 end/), "2025-10-01");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText('"Spring goal" and "Overlap" overlap')
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the fiscal year a set of whole years", async () => {
    const onSubmit = jest.fn();
    render(
      <PeriodSetEditorDialogUI
        {...props}
        editing={FEB_FISCAL_YEAR}
        onSubmit={onSubmit}
      />
    );
    await user.click(
      await screen.findByRole("combobox", { name: /Period length/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "3 months (quarters)" })
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText(/must stay a pattern of whole years/)
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
