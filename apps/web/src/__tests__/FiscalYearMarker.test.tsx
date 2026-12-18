import { jest } from "@jest/globals";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { FiscalYearMarkerUI } =
  await import("../components/FiscalYearMarker.component");

const props = {
  value: "calendar_year",
  options: [
    { key: "calendar_year", name: "Calendar year" },
    { key: "fiscal_feb", name: "Fiscal year (Feb 1)" },
  ],
  gate: { kind: "allow" } as const,
  pending: false,
  onChange: jest.fn(),
};

describe("FiscalYearMarkerUI (#1350)", () => {
  const user = userEvent.setup();

  it("offers the eligible sets and reports a choice", async () => {
    const onChange = jest.fn();
    const { container } = render(
      <FiscalYearMarkerUI {...props} onChange={onChange} />
    );
    await user.click(screen.getByRole("combobox", { name: /Fiscal year/ }));
    await expectNoAxeViolations(document.body);
    await user.click(
      await screen.findByRole("option", { name: "Fiscal year (Feb 1)" })
    );
    expect(onChange).toHaveBeenCalledWith("fiscal_feb");
    await expectNoAxeViolations(container);
  });

  it("is read-only without permission to change it", async () => {
    const { container } = render(
      <FiscalYearMarkerUI
        {...props}
        value="fiscal_feb"
        gate={{ kind: "hide" }}
      />
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Fiscal year (Feb 1)")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("says when a change is saving", () => {
    render(<FiscalYearMarkerUI {...props} pending />);
    expect(screen.getByText("Saving…")).toBeInTheDocument();
  });
});
