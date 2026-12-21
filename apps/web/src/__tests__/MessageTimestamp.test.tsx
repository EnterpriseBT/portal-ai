import userEvent from "@testing-library/user-event";

import type { DisplayZone } from "@portalai/core/utils";

import { expectNoAxeViolations, render, screen } from "./test-utils";
import { MessageTimestampUI } from "../components/MessageTimestamp.component";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };
const created = new Date("2026-07-08T20:34:00Z").getTime();

describe("MessageTimestampUI", () => {
  // #1407: the shared format, in the viewer's zone, the zone in the tooltip.
  it("shows the date and time in the viewer's zone", () => {
    render(<MessageTimestampUI created={created} zone={NY} />);
    expect(screen.getByText("08 Jul 2026, 16:34")).toBeInTheDocument();
  });

  it("names the full time and zone on focus", async () => {
    render(<MessageTimestampUI created={created} zone={NY} />);
    await userEvent.tab();
    expect(
      await screen.findByText("08 Jul 2026, 16:34:00 EDT")
    ).toBeInTheDocument();
  });

  it("renders from `created` only, with no relative 'ago' wording", () => {
    render(<MessageTimestampUI created={created} zone={NY} />);
    expect(screen.queryByText(/ago/i)).not.toBeInTheDocument();
  });
});

describe("MessageTimestampUI accessibility", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <MessageTimestampUI created={created} zone={NY} />
    );
    await expectNoAxeViolations(container);
  });
});
