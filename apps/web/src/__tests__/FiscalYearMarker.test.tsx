import { jest } from "@jest/globals";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { FiscalYearMarkerUI } =
  await import("../components/FiscalYearMarker.component");

const props = {
  value: "fiscal_feb",
  options: [
    { key: "calendar_year", name: "Calendar year" },
    { key: "fiscal_feb", name: "Fiscal year (Feb 1)" },
    {
      key: "retail_year",
      name: "Retail year",
      disabledReason:
        "2 sets of months follow the fiscal year, and a year of weeks can't place them",
    },
  ],
  followerCount: 2,
  gate: { kind: "allow" } as const,
  proposedKey: null,
  pending: false,
  serverError: null,
  onPropose: jest.fn(),
  onConfirm: jest.fn(),
};

describe("FiscalYearMarkerUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("asks to change the fiscal year rather than changing it", async () => {
    const { container } = render(<FiscalYearMarkerUI {...props} />);
    await user.click(screen.getByRole("combobox", { name: /Fiscal year/ }));
    await expectNoAxeViolations(document.body);
    await user.click(
      await screen.findByRole("option", { name: "Calendar year" })
    );
    expect(props.onPropose).toHaveBeenCalledWith("calendar_year");
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(
      screen.getByText("Sets that follow it move when it changes.")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("doesn't ask when the current fiscal year is chosen again", async () => {
    render(<FiscalYearMarkerUI {...props} />);
    await user.click(screen.getByRole("combobox", { name: /Fiscal year/ }));
    await user.click(
      await screen.findByRole("option", { name: "Fiscal year (Feb 1)" })
    );
    expect(props.onPropose).not.toHaveBeenCalled();
  });

  it("holds back a choice the following sets can't take, saying why", async () => {
    render(<FiscalYearMarkerUI {...props} />);
    await user.click(screen.getByRole("combobox", { name: /Fiscal year/ }));
    const retail = await screen.findByRole("option", { name: /Retail year/ });
    expect(retail).toHaveAttribute("aria-disabled", "true");
    expect(
      within(retail).getByText(/a year of weeks can't place them/)
    ).toBeInTheDocument();
    // It can't be clicked; reached by keyboard, Enter doesn't pick it.
    await user.keyboard("{ArrowDown}");
    expect(retail).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(props.onPropose).not.toHaveBeenCalled();
  });

  it("confirms the proposed set, or cancels", async () => {
    render(<FiscalYearMarkerUI {...props} proposedKey="calendar_year" />);
    const dialog = await screen.findByRole("dialog", {
      name: "Make Calendar year your fiscal year?",
    });
    expect(dialog).toHaveTextContent("2 sets follow the fiscal year");
    await user.click(
      within(dialog).getByRole("button", { name: "Change fiscal year" })
    );
    expect(props.onConfirm).toHaveBeenCalledWith("calendar_year");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(props.onPropose).toHaveBeenCalledWith(null);
  });

  it("stays focusable while a change saves", async () => {
    render(<FiscalYearMarkerUI {...props} pending />);
    const select = screen.getByRole("combobox", { name: /Fiscal year/ });
    expect(select).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    await user.click(select);
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("is read-only without permission to change it", async () => {
    const { container } = render(
      <FiscalYearMarkerUI {...props} gate={{ kind: "hide" }} />
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Fiscal year (Feb 1)")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
