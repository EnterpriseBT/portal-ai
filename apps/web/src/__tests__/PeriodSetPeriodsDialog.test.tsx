import { jest } from "@jest/globals";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { PeriodSetPeriodsDialogUI } =
  await import("../components/PeriodSetPeriodsDialog.component");

const props = {
  open: true,
  setName: "Quarters",
  description: "3-month periods, following the fiscal year",
  year: 2025,
  minYear: 1950,
  maxYear: 2149,
  periods: [
    { name: "FY2026 Q1", start: "2025-02-01", end: "2025-04-30" },
    { name: "FY2026 Q2", start: "2025-05-01", end: "2025-07-31" },
  ],
  isLoading: false,
  error: null,
  onYearChange: jest.fn(),
  onClose: jest.fn(),
};

describe("PeriodSetPeriodsDialogUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("lists the year's periods, with no axe violations", async () => {
    render(<PeriodSetPeriodsDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Quarters periods",
    });
    const table = within(dialog).getByRole("table", {
      name: "Quarters periods in 2025",
    });
    expect(within(table).getByText("FY2026 Q1")).toBeInTheDocument();
    expect(within(table).getByText("1 Feb 2025")).toBeInTheDocument();
    expect(within(table).getByText("30 Apr 2025")).toBeInTheDocument();
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<PeriodSetPeriodsDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("steps between years and closes", async () => {
    render(<PeriodSetPeriodsDialogUI {...props} />);
    await user.click(
      await screen.findByRole("button", { name: "Previous year" })
    );
    await user.click(screen.getByRole("button", { name: "Next year" }));
    expect(props.onYearChange).toHaveBeenNthCalledWith(1, 2024);
    expect(props.onYearChange).toHaveBeenNthCalledWith(2, 2026);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("stops at the years the set has periods in", async () => {
    render(
      <PeriodSetPeriodsDialogUI {...props} minYear={2025} maxYear={2025} />
    );
    const previous = await screen.findByRole("button", {
      name: "Previous year",
    });
    expect(previous).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Next year" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await user.click(previous);
    expect(props.onYearChange).not.toHaveBeenCalled();
  });

  it("says when a year has no periods", async () => {
    render(<PeriodSetPeriodsDialogUI {...props} periods={[]} />);
    expect(await screen.findByText("No periods in 2025.")).toBeInTheDocument();
  });

  it("shows loading and an error, with no axe violations", async () => {
    const { rerender } = render(
      <PeriodSetPeriodsDialogUI {...props} isLoading periods={[]} />
    );
    expect(await screen.findByLabelText("Loading periods")).toBeInTheDocument();
    rerender(
      <PeriodSetPeriodsDialogUI
        {...props}
        error="The periods couldn't be loaded."
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("couldn't be loaded");
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });
});
