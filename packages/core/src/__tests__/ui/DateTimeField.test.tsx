import React, { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { INVALID_DATE } from "../../ui/DateField";
import { DateTimeField } from "../../ui/DateTimeField";
import { expectNoAxeViolations } from "../axe.util";

const sections = () =>
  screen.getAllByRole("spinbutton").map((s) => s.textContent);

const Controlled = ({
  initial = "",
  onChange,
}: {
  initial?: string;
  onChange: (value: string) => void;
}) => {
  const [value, setValue] = useState(initial);
  return (
    <DateTimeField
      label="Due"
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
};

describe("DateTimeField (#1398)", () => {
  const user = userEvent.setup();

  it("shows its value by day, month, year, hours and minutes, with no axe violations", async () => {
    const { container } = render(
      <DateTimeField
        label="Due"
        value="2025-02-01T14:30"
        onChange={() => {}}
        required
        helperText="When it's due"
      />
    );
    const group = screen.getByRole("group", { name: /Due/ });
    expect(sections()).toEqual(["01", "Feb", "2025", "14", "30"]);
    // The zone is shown, and isn't a section that can be edited.
    expect(group).toHaveTextContent(/14\s*:\s*30\s*UTC/);
    await expectNoAxeViolations(container);
  });

  it("reports a typed date and time as YYYY-MM-DDTHH:mm", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("15Mar20250905");
    expect(onChange).toHaveBeenLastCalledWith("2025-03-15T09:05");
  });

  it("reports an incomplete entry as invalid and keeps what was typed", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("15Mar");
    expect(onChange).toHaveBeenLastCalledWith(INVALID_DATE);
    expect(sections().slice(0, 2)).toEqual(["15", "Mar"]);
  });

  it("keeps the time when a day is picked from the calendar, with no axe violations", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-02-01T09:30" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    const calendar = await screen.findByRole("grid");
    await expectNoAxeViolations(document.body);
    await user.click(within(calendar).getByRole("gridcell", { name: "14" }));
    expect(onChange).toHaveBeenCalledWith("2025-02-14T09:30");
    // Axe over the open picker (calendar plus hour and minute lists) runs
    // under a second locally but passed 5s on a loaded CI runner: web's
    // budget, not a hang.
  }, 15_000);

  it("opens an empty field's calendar at its reference date", async () => {
    render(
      <DateTimeField
        label="Due"
        value=""
        onChange={() => {}}
        referenceDate="2025-03-10T08:00"
      />
    );
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    expect(await screen.findByText("March 2025")).toBeInTheDocument();
  });

  it("reports clearing as an empty value", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-02-01T14:30" onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("shows a stored value with an offset in UTC, and reports nothing until edited", () => {
    const onChange = jest.fn<(value: string) => void>();
    render(
      <DateTimeField
        label="Due"
        value="2025-02-01T14:30:00.000+00:00"
        onChange={onChange}
      />
    );
    expect(sections()).toEqual(["01", "Feb", "2025", "14", "30"]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("follows a value set from outside", () => {
    const { rerender } = render(
      <DateTimeField label="Due" value="2025-02-01T14:30" onChange={() => {}} />
    );
    rerender(
      <DateTimeField label="Due" value="2026-07-09T08:15" onChange={() => {}} />
    );
    expect(sections()).toEqual(["09", "Jul", "2026", "08", "15"]);
    rerender(<DateTimeField label="Due" value="" onChange={() => {}} />);
    expect(sections()).toEqual(["DD", "MMMM", "YYYY", "hh", "mm"]);
  });

  it("marks an error for assistive technology", async () => {
    const { container } = render(
      <DateTimeField
        label="Due"
        value={INVALID_DATE}
        onChange={() => {}}
        error
        helperText="Enter a date and time"
      />
    );
    expect(screen.getByRole("group", { name: /Due/ })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByText("Enter a date and time")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("can be named without a visible label, and can't open its calendar while disabled", () => {
    render(
      <DateTimeField
        aria-label="Maximum"
        value="2025-02-01T14:30"
        onChange={() => {}}
        disabled
      />
    );
    expect(screen.getByRole("group", { name: "Maximum" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Choose date/ })).toBeDisabled();
  });

  it("focuses its first section through inputRef", async () => {
    const ref = React.createRef<HTMLInputElement>();
    render(
      <DateTimeField
        label="Due"
        value="2025-02-01T14:30"
        onChange={() => {}}
        inputRef={ref}
      />
    );
    act(() => ref.current?.focus());
    await waitFor(() =>
      expect(screen.getByRole("spinbutton", { name: "Day" })).toHaveFocus()
    );
  });

  // #1398 review: a value the field can't read shows empty, and passing
  // through it mustn't report that emptiness as a clear.
  it("keeps a value it can't read when the field is only passed through", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(
      <>
        <DateTimeField
          label="Due"
          value="03/01/2025 14:30"
          onChange={onChange}
        />
        <button type="button">Next</button>
      </>
    );
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ["2025-03-01 14:30:00+00", ["01", "Mar", "2025", "14", "30"]],
    ["2025-03-01T14:30:00+0000", ["01", "Mar", "2025", "14", "30"]],
    ["2025-03-01T09:30:00-05", ["01", "Mar", "2025", "14", "30"]],
    // #1398 smoke: Date.UTC read a year before 100 as 19xx.
    ["0020-03-01T14:30", ["01", "Mar", "0020", "14", "30"]],
  ])("reads the stored form %s", (value, shown) => {
    render(<DateTimeField label="Due" value={value} onChange={() => {}} />);
    expect(sections()).toEqual(shown);
  });
});
