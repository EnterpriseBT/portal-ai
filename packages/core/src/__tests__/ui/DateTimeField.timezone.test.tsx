/**
 * @jest-environment ./src/__tests__/environments/new-york-jsdom.environment.cjs
 */
/**
 * DateTimeField in a browser zone with daylight saving (#1398). The field
 * shows and takes UTC, so a time that doesn't exist on the browser's local
 * clock (02:30 on the US spring-forward day) still shows, edits and saves as
 * itself.
 */
import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { DateTimeField } from "../../ui/DateTimeField";
import type { DisplayZone } from "../../utils/date-display.util";

const UTC: DisplayZone = { timeZone: "UTC", fallback: false };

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
      timeZone={UTC}
      label="Due"
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
};

describe("DateTimeField across a local daylight-saving gap (#1398)", () => {
  const user = userEvent.setup();

  it("runs in a zone where 02:30 on 9 Mar 2025 doesn't exist", () => {
    expect(new Date(2025, 2, 9, 2, 30).getHours()).toBe(3);
  });

  it.each(["2025-03-09T02:30:00.000+00:00", "2025-03-09T02:30"])(
    "shows %s at 02:30",
    (value) => {
      render(
        <DateTimeField
          label="Due"
          value={value}
          timeZone={UTC}
          onChange={() => {}}
        />
      );
      expect(sections()).toEqual(["09", "Mar", "2025", "02", "30"]);
    }
  );

  it("keeps 02:30 when another day is picked", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(
      <Controlled initial="2025-03-09T02:30:00.000+00:00" onChange={onChange} />
    );
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    const calendar = await screen.findByRole("grid");
    await user.click(within(calendar).getByRole("gridcell", { name: "14" }));
    expect(onChange).toHaveBeenCalledWith("2025-03-14T02:30:00+00:00");
  }, 15_000);

  it("takes 02:30 typed on that day", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("09Mar20250230");
    expect(onChange).toHaveBeenLastCalledWith("2025-03-09T02:30:00+00:00");
  });

  it("keeps 02:30 when the gap's own day is picked", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-03-14T02:30" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    const calendar = await screen.findByRole("grid");
    await user.click(within(calendar).getByRole("gridcell", { name: "9" }));
    expect(onChange).toHaveBeenCalledWith("2025-03-09T02:30:00+00:00");
  }, 15_000);

  it("steps the hour into the gap with the arrow key", async () => {
    const onChange = jest.fn<(value: string) => void>();
    render(<Controlled initial="2025-03-09T01:30" onChange={onChange} />);
    await user.click(screen.getByRole("spinbutton", { name: "Hours" }));
    await user.keyboard("{ArrowUp}");
    expect(onChange).toHaveBeenLastCalledWith("2025-03-09T02:30:00+00:00");
  });
});
