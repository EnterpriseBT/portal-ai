import { jest } from "@jest/globals";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { ColumnNumberChangeConfirmUI } =
  await import("../components/ColumnNumberChangeConfirm.component");

describe("ColumnNumberChangeConfirmUI (#1349)", () => {
  const user = userEvent.setup();

  it("names what the column reaches and that a unit change converts nothing", async () => {
    const { container } = render(
      <ColumnNumberChangeConfirmUI
        unitChange={{ from: "USD", to: "EUR" }}
        usage={{ entities: 3, records: 12480 }}
        onConfirm={jest.fn()}
      />
    );
    expect(
      screen.getByText(/used by 3 entities with 12,480 records/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Unit: USD → EUR/)).toHaveTextContent(
      "100 USD becomes 100 EUR"
    );
    expect(screen.queryByText(/Decimal places/)).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("shows a bare number where a side has no unit", () => {
    render(
      <ColumnNumberChangeConfirmUI
        unitChange={{ from: null, to: "GBP" }}
        usage={{ entities: 1, records: 4 }}
        onConfirm={jest.fn()}
      />
    );
    expect(screen.getByText(/Unit: no unit → GBP/)).toHaveTextContent(
      "none is converted: 100 becomes 100 GBP."
    );
  });

  it("says a change of places re-checks stored values", () => {
    render(
      <ColumnNumberChangeConfirmUI
        scaleChange={{ from: null, to: 1 }}
        usage={{ entities: 1, records: 1 }}
        onConfirm={jest.fn()}
      />
    );
    expect(
      screen.getByText(/used by 1 entity with 1 record\./)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Decimal places: exact → 1 place\./)
    ).toHaveTextContent("re-checked from their source");
  });

  it("shows the count loading, and confirms on its button", async () => {
    const onConfirm = jest.fn();
    render(
      <ColumnNumberChangeConfirmUI
        unitChange={{ from: null, to: "sq ft" }}
        usage={null}
        onConfirm={onConfirm}
      />
    );
    expect(
      screen.getByText("Counting what uses this column…")
    ).toBeInTheDocument();
    expect(screen.getByText(/Unit: no unit → sq ft/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("doesn't confirm twice while saving", async () => {
    const onConfirm = jest.fn();
    render(
      <ColumnNumberChangeConfirmUI
        scaleChange={{ from: 2, to: 0 }}
        usage={{ entities: 0, records: 0 }}
        onConfirm={onConfirm}
        pending
      />
    );
    expect(
      screen.getByText("Nothing uses this column yet.")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
