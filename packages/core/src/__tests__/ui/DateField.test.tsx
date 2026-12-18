import React, { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { DateField, INVALID_DATE } from "../../ui/DateField";
import { expectNoAxeViolations } from "../axe.util";

const Controlled = ({
  initial = "",
  onChange,
}: {
  initial?: string;
  onChange: (value: string) => void;
}) => {
  const [value, setValue] = useState(initial);
  return (
    <DateField
      label="Starts"
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
};

describe("DateField (#1350)", () => {
  const user = userEvent.setup();

  it("shows its date by day, month and year, with no axe violations", async () => {
    const { container } = render(
      <DateField
        label="Starts"
        value="2025-02-01"
        onChange={() => {}}
        required
        helperText="When the first sprint starts"
      />
    );
    const field = screen.getByRole("group", { name: /Starts/ });
    expect(
      within(field)
        .getAllByRole("spinbutton")
        .map((s) => s.textContent)
    ).toEqual(["01", "Feb", "2025"]);
    expect(
      screen.getByText("When the first sprint starts")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("reports a typed date as YYYY-MM-DD", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("15Mar2025");
    expect(onChange).toHaveBeenLastCalledWith("2025-03-15");
  });

  it("reports a date picked from the calendar, with no axe violations", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-02-01" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    const calendar = await screen.findByRole("grid");
    await expectNoAxeViolations(document.body);
    await user.click(within(calendar).getByRole("gridcell", { name: "14" }));
    expect(onChange).toHaveBeenLastCalledWith("2025-02-14");
  });

  it("opens an empty field's calendar at its reference date", async () => {
    render(
      <DateField
        label="Ends"
        value=""
        onChange={() => {}}
        referenceDate="2025-03-10"
      />
    );
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    expect(await screen.findByText("March 2025")).toBeInTheDocument();
  });

  it("reports clearing as an empty value", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-02-01" onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("follows a value set from outside", () => {
    const { rerender } = render(
      <DateField label="Starts" value="2025-02-01" onChange={() => {}} />
    );
    rerender(
      <DateField label="Starts" value="2026-07-09" onChange={() => {}} />
    );
    expect(screen.getAllByRole("spinbutton").map((s) => s.textContent)).toEqual(
      ["09", "Jul", "2026"]
    );
    rerender(<DateField label="Starts" value="" onChange={() => {}} />);
    expect(screen.getAllByRole("spinbutton").map((s) => s.textContent)).toEqual(
      ["DD", "MMMM", "YYYY"]
    );
  });

  it("marks an error for assistive technology", async () => {
    const { container } = render(
      <DateField
        label="Starts"
        value={INVALID_DATE}
        onChange={() => {}}
        error
        helperText="Enter a date"
      />
    );
    expect(screen.getByRole("group", { name: /Starts/ })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
