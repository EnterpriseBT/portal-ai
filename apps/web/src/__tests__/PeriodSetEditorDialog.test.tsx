import { jest } from "@jest/globals";

const { render, screen, within, fireEvent, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { PeriodSetEditorDialogUI } =
  await import("../components/PeriodSetEditorDialog.component");
const { itKeepsTheKeyFollowingTheLabel } =
  await import("./key-follows-label.util");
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

  /** Type a date into a DateField by day, month and year: "01Sep2025". */
  const typeDate = async (name: RegExp, date: string) => {
    const field = screen.getByRole("group", { name });
    await user.click(within(field).getByRole("spinbutton", { name: "Day" }));
    await user.keyboard(date);
  };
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
    expect(
      screen.getByRole("group", { name: /First period starts/ })
    ).toBeInTheDocument();
  });

  it("picks dates from a calendar, and asks for one when it's missing", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    await user.click(
      await screen.findByRole("combobox", { name: /Start from/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "Two-week sprints" })
    );
    const ends = screen.getByRole("group", { name: /Ends \(optional\)/ });
    await user.click(within(ends).getByRole("button", { name: /Choose date/ }));
    let calendar = await screen.findByRole("grid");
    await expectNoAxeViolations(document.body);
    // Escape closes the calendar, not the editor around it.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Add period set" })
    ).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    await user.click(within(ends).getByRole("button", { name: /Choose date/ }));
    calendar = await screen.findByRole("grid");
    await user.click(within(calendar).getByRole("gridcell", { name: "20" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        definition: expect.objectContaining({
          startDate: PREVIEW_DATE,
          endDate: "2025-06-20",
        }),
      })
    );

    onSubmit.mockClear();
    const starts = screen.getByRole("group", { name: /First period starts/ });
    await user.click(within(starts).getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a date")).toBeInTheDocument();
    expect(starts).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();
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
    await typeDate(/Period 2 start/, "01Sep2025");
    await typeDate(/Period 2 end/, "01Oct2025");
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
      await screen.findByText(/Your fiscal year must be whole years/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "This is our fiscal year" })
    ).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("creates the fiscal year from its preset, marked", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    await user.click(
      await screen.findByRole("combobox", { name: /Start from/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "Fiscal year" })
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Fiscal year"
    );
    expect(
      screen.getByRole("checkbox", { name: "This is our fiscal year" })
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ key: "fiscal_year_set", isFiscalYear: true })
    );
  });

  it("offers the fiscal-year mark only to whole years of their own", async () => {
    render(<PeriodSetEditorDialogUI {...props} />);
    const box = await screen.findByRole("checkbox", {
      name: "This is our fiscal year",
    });
    expect(box).toBeDisabled();
    expect(
      screen.getByText(/Only whole years with a start of their own/)
    ).toBeInTheDocument();
  });

  it("hides the year naming for a set that follows the fiscal year", async () => {
    render(<PeriodSetEditorDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(
      screen.queryByRole("combobox", { name: /Name each fiscal year by/ })
    ).toBeNull();
    render(<PeriodSetEditorDialogUI {...props} editing={FEB_FISCAL_YEAR} />);
    expect(
      await screen.findByRole("combobox", { name: /Name each fiscal year by/ })
    ).toBeInTheDocument();
  });

  it("picks a week pattern, or types a custom one", async () => {
    const onSubmit = jest.fn();
    render(<PeriodSetEditorDialogUI {...props} onSubmit={onSubmit} />);
    await user.click(
      await screen.findByRole("combobox", { name: /Start from/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "Retail 4-4-5 calendar" })
    );
    expect(
      screen.queryByRole("textbox", { name: /Custom weeks per period/ })
    ).toBeNull();
    await user.click(
      screen.getByRole("combobox", { name: /Weeks per period/ })
    );
    await user.click(await screen.findByRole("option", { name: "Custom…" }));
    const custom = screen.getByRole("textbox", {
      name: /Custom weeks per period/,
    });
    await user.clear(custom);
    await user.type(custom, "4,4,5,4,4,5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        definition: expect.objectContaining({
          periodWeeks: [4, 4, 5, 4, 4, 5],
        }),
      })
    );
  });
});

describe("PeriodSetEditorDialogUI — key follows name (#1481)", () => {
  itKeepsTheKeyFollowingTheLabel({
    renderOpen: () => {
      const { rerender } = render(<PeriodSetEditorDialogUI {...props} />);
      return (open) =>
        rerender(<PeriodSetEditorDialogUI {...props} open={open} />);
    },
    label: () => screen.getByRole("textbox", { name: /^Name/ }),
    key: () => screen.getByRole("textbox", { name: /^Key/ }),
  });

  it("keeps a typed key when a preset is chosen", async () => {
    const user = userEvent.setup();
    render(<PeriodSetEditorDialogUI {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: /^Key/ }), {
      target: { value: "my_years" },
    });
    await user.click(
      await screen.findByRole("combobox", { name: /Start from/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "Fiscal year" })
    );
    expect(screen.getByRole("textbox", { name: /^Key/ })).toHaveValue(
      "my_years"
    );
  });
});
