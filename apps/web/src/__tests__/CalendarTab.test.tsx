import { jest } from "@jest/globals";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { CalendarTabUI } = await import("../components/CalendarTab.component");
const { BUILTIN_SETS, FEB_FISCAL_YEAR, FISCAL_QUARTERS, SPRINTS } =
  await import("../stories/period-sets-fixtures");

const props = {
  builtins: BUILTIN_SETS,
  periodSets: [FEB_FISCAL_YEAR, FISCAL_QUARTERS, SPRINTS],
  fiscalYearKey: FEB_FISCAL_YEAR.key,
  editGate: { kind: "allow" } as const,
  fiscalYearChange: { proposedKey: null, pending: false, serverError: null },
  onProposeFiscalYear: jest.fn(),
  onMarkFiscalYear: jest.fn(),
  onAdd: jest.fn(),
  onEdit: jest.fn(),
  onDelete: jest.fn(),
  onViewPeriods: jest.fn(),
  zone: { timeZone: "America/New_York", fallback: false },
  today: "2026-12-21",
};

describe("CalendarTabUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  // #1407: the calendar runs on the organization's zone, and says so.
  it("says which day it is in the organization's zone", () => {
    render(<CalendarTabUI {...props} />);
    const line = screen.getByText(/^Today in America\/New_York/);
    expect(line).toHaveTextContent("Today in America/New_York: 21 Dec 2026");
    expect(within(line).getByText("21 Dec 2026").tagName).toBe("TIME");
  });

  it("names the UTC fallback when the saved zone isn't recognised", () => {
    render(
      <CalendarTabUI {...props} zone={{ timeZone: "UTC", fallback: true }} />
    );
    expect(screen.getByText(/^Today in UTC/)).toBeInTheDocument();
  });

  it("lists built-in and stored sets with no axe violations", async () => {
    const { container } = render(<CalendarTabUI {...props} />);
    const table = screen.getByRole("table", { name: "Period sets" });
    expect(within(table).getByText("Calendar quarter")).toBeInTheDocument();
    const fyRow = within(table).getByText("fiscal_feb").closest("tr")!;
    expect(
      within(fyRow).getByText("Fiscal year", { selector: ".MuiChip-label" })
    ).toBeInTheDocument();
    expect(
      within(table).getAllByText("Built-in", { selector: ".MuiChip-label" })
    ).toHaveLength(3);
    expect(
      within(table).getAllByText("Fiscal year", { selector: ".MuiChip-label" })
    ).toHaveLength(1);
    expect(within(table).getByText("quarters").tagName).toBe("CODE");
    expect(
      within(table).getByText("2,400 periods · 1950 – 2149")
    ).toBeInTheDocument();
    expect(
      within(table).getByText("Every 2 weeks from 08 Jan 2025")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("offers only whole-year sets as the fiscal year", async () => {
    render(<CalendarTabUI {...props} />);
    await user.click(screen.getByRole("combobox", { name: /Fiscal year/ }));
    const options = (await screen.findAllByRole("option")).map(
      (o) => o.textContent
    );
    expect(options).toEqual(["Calendar year", "Fiscal year"]);
  });

  it("adds, edits and deletes through its callbacks, naming each row", async () => {
    render(<CalendarTabUI {...props} />);
    await user.click(screen.getByRole("button", { name: "Add period set" }));
    await user.click(screen.getByRole("button", { name: "Edit Sprints" }));
    await user.click(screen.getByRole("button", { name: "Delete Quarters" }));
    expect(props.onAdd).toHaveBeenCalled();
    expect(props.onEdit).toHaveBeenCalledWith(SPRINTS);
    expect(props.onDelete).toHaveBeenCalledWith(FISCAL_QUARTERS);
  });

  it("views any set's periods, built-ins included", async () => {
    render(<CalendarTabUI {...props} />);
    await user.click(
      screen.getByRole("button", { name: "View periods of Sprints" })
    );
    await user.click(
      screen.getByRole("button", { name: "View periods of Calendar quarter" })
    );
    expect(props.onViewPeriods).toHaveBeenNthCalledWith(1, {
      id: SPRINTS.id,
      key: "sprints",
      name: "Sprints",
    });
    expect(props.onViewPeriods).toHaveBeenNthCalledWith(2, {
      id: null,
      key: "calendar_quarter",
      name: "Calendar quarter",
    });
  });

  it("is read-only without permission to change the calendar", () => {
    render(<CalendarTabUI {...props} editGate={{ kind: "hide" }} />);
    expect(screen.queryByRole("button", { name: "Add period set" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    // Viewing a set's periods needs no permission.
    expect(
      screen.getByRole("button", { name: "View periods of Sprints" })
    ).toBeInTheDocument();
  });

  it("explains the built-ins when there are no sets of its own", async () => {
    const { container } = render(
      <CalendarTabUI {...props} periodSets={[]} fiscalYearKey="calendar_year" />
    );
    expect(
      screen.getByText(/You haven't added any period sets/)
    ).toBeInTheDocument();
    // With none marked, the calendar year is the fiscal year, and says so.
    const table = screen.getByRole("table", { name: "Period sets" });
    const yearRow = within(table).getByText("calendar_year").closest("tr")!;
    expect(
      within(yearRow).getByText("Fiscal year", { selector: ".MuiChip-label" })
    ).toBeInTheDocument();
    expect(
      within(table).getAllByText("Fiscal year", { selector: ".MuiChip-label" })
    ).toHaveLength(1);
    await expectNoAxeViolations(container);
  });
});
