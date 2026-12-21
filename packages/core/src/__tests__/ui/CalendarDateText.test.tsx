import React from "react";
import { render } from "@testing-library/react";

import { CalendarDateText } from "../../ui/CalendarDateText";
import { expectNoAxeViolations } from "../axe.util";

describe("CalendarDateText (#1407)", () => {
  it("shows the day as written, in a <time> naming that day", async () => {
    const { container } = render(<CalendarDateText value="2026-01-01" />);
    const time = container.querySelector("time")!;
    expect(time).toHaveTextContent("01 Jan 2026");
    expect(time).toHaveAttribute("dateTime", "2026-01-01");
    await expectNoAxeViolations(container);
  });

  it("shows an unreadable value as it came, with no <time>", () => {
    const { container } = render(<CalendarDateText value="next Tuesday" />);
    expect(container).toHaveTextContent("next Tuesday");
    expect(container.querySelector("time")).toBeNull();
  });
});
