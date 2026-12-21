import React, { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { TimeZoneField } from "../../ui/TimeZoneField";
import { expectNoAxeViolations } from "../axe.util";

const Controlled = ({
  initial,
  onChange,
}: {
  initial: string;
  onChange: (value: string | null) => void;
}) => {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <TimeZoneField
      label="Time zone"
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
      required
    />
  );
};

describe("TimeZoneField (#1407)", () => {
  const user = userEvent.setup();

  it("shows the current zone with its offset, with no axe violations", async () => {
    const { container } = render(
      <Controlled initial="UTC" onChange={() => {}} />
    );
    expect(screen.getByRole("combobox", { name: /time zone/i })).toHaveValue(
      "UTC (GMT+00:00)"
    );
    await expectNoAxeViolations(container);
  });

  it("filters by typing and emits the IANA name of the pick", async () => {
    const onChange = jest.fn();
    render(<Controlled initial="UTC" onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: /time zone/i });
    await user.clear(input);
    await user.type(input, "New_York");
    const option = await screen.findByRole("option", {
      name: /^America\/New_York \(GMT-0[45]:00\)$/,
    });
    await user.click(option);
    expect(onChange).toHaveBeenLastCalledWith("America/New_York");
  });

  it("keeps a current value the runtime doesn't list, so it can still be saved", () => {
    const intl = Intl as unknown as Record<string, unknown>;
    const original = intl.supportedValuesOf;
    delete intl.supportedValuesOf;
    try {
      render(<Controlled initial="Asia/Kolkata" onChange={() => {}} />);
      expect(screen.getByRole("combobox", { name: /time zone/i })).toHaveValue(
        "Asia/Kolkata (GMT+05:30)"
      );
    } finally {
      intl.supportedValuesOf = original;
    }
  });

  it("shows a saved zone the runtime doesn't recognise without crashing", () => {
    render(<Controlled initial="Mars/Olympus" onChange={() => {}} />);
    expect(screen.getByRole("combobox", { name: /time zone/i })).toHaveValue(
      "Mars/Olympus (not recognised)"
    );
  });

  it("marks the field required and shows its error", () => {
    render(
      <TimeZoneField
        label="Time zone"
        value={null}
        onChange={() => {}}
        required
        error
        helperText="Choose a time zone from the list"
      />
    );
    expect(screen.getByRole("combobox", { name: /time zone/i })).toBeRequired();
    expect(
      screen.getByText("Choose a time zone from the list")
    ).toBeInTheDocument();
  });
});
