import React, { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { INVALID_DATE } from "../ui/DateField";
import { DateTimeField } from "../ui/DateTimeField";
import {
  isOffsetInstantString,
  type DisplayZone,
} from "../utils/date-display.util";

/**
 * The offset guard (#1407): whatever zone it runs in and however it's
 * edited, the field never reports a time without an offset, so a stored
 * instant never depends on how a zoneless value is read.
 */
const ZONES: DisplayZone[] = [
  { timeZone: "UTC", fallback: true },
  { timeZone: "America/New_York", fallback: false },
  { timeZone: "Asia/Kolkata", fallback: false },
];

const Recorder = ({
  zone,
  initial,
  seen,
}: {
  zone: DisplayZone;
  initial: string;
  seen: string[];
}) => {
  const [value, setValue] = useState(initial);
  return (
    <DateTimeField
      label="Due"
      value={value}
      timeZone={zone}
      onChange={(next) => {
        seen.push(next);
        setValue(next);
      }}
    />
  );
};

const expectOffsets = (seen: string[]) => {
  expect(seen.length).toBeGreaterThan(0);
  for (const value of seen) {
    if (value === "" || value === INVALID_DATE) continue;
    expect(isOffsetInstantString(value)).toBe(true);
  }
};

describe("DateTimeField offset emission (#1407)", () => {
  const user = userEvent.setup();

  it.each(ZONES.map((z) => [z.timeZone, z]))(
    "reports typed times with an offset in %s",
    async (_name, zone) => {
      const seen: string[] = [];
      render(<Recorder zone={zone as DisplayZone} initial="" seen={seen} />);
      await user.click(screen.getByRole("spinbutton", { name: "Day" }));
      await user.keyboard("15Mar20250905");
      expectOffsets(seen);
    }
  );

  it("reports an edited legacy value with an offset", async () => {
    const seen: string[] = [];
    render(<Recorder zone={ZONES[1]} initial="2025-02-01T14:30" seen={seen} />);
    await user.click(screen.getByRole("spinbutton", { name: "Minutes" }));
    await user.keyboard("45");
    expectOffsets(seen);
  });

  it("reports a stored instant's edit with an offset", async () => {
    const seen: string[] = [];
    render(
      <Recorder
        zone={ZONES[2]}
        initial="2025-02-01T14:30:00.000+00:00"
        seen={seen}
      />
    );
    await user.click(screen.getByRole("spinbutton", { name: "Hours" }));
    await user.keyboard("10");
    expectOffsets(seen);
  });
});
