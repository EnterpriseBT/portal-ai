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
  markerPending: false,
  onMarkFiscalYear: jest.fn(),
  onAdd: jest.fn(),
  onEdit: jest.fn(),
  onDelete: jest.fn(),
};

describe("CalendarTabUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("lists built-in and stored sets with no axe violations", async () => {
    const { container } = render(<CalendarTabUI {...props} />);
    const table = screen.getByRole("table", { name: "Period sets" });
    expect(within(table).getByText("Calendar quarter")).toBeInTheDocument();
    expect(
      within(table).getByText("Fiscal year (fiscal year)")
    ).toBeInTheDocument();
    expect(
      within(table).getByText("Every 2 weeks from 8 Jan 2025")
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

  it("is read-only without permission to change the calendar", () => {
    render(<CalendarTabUI {...props} editGate={{ kind: "hide" }} />);
    expect(screen.queryByRole("button", { name: "Add period set" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("explains the built-ins when there are no sets of its own", async () => {
    const { container } = render(
      <CalendarTabUI {...props} periodSets={[]} fiscalYearKey="calendar_year" />
    );
    expect(
      screen.getByText(/You haven't added any period sets/)
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
