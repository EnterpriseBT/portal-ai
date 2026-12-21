import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DateTimeText } from "../../ui/DateTimeText";
import type { DisplayZone } from "../../utils/date-display.util";
import { expectNoAxeViolations } from "../axe.util";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };
const FALLBACK: DisplayZone = { timeZone: "UTC", fallback: true };
const VALUE = "2026-12-21T19:30:05.000Z";
const NOW = Date.parse("2026-12-21T19:35:05.000Z");

describe("DateTimeText (#1407)", () => {
  const user = userEvent.setup();

  it("shows an absolute time with its zone inline, in a <time> carrying the instant", async () => {
    const { container } = render(<DateTimeText value={VALUE} zone={NY} />);
    const time = container.querySelector("time")!;
    expect(time).toHaveTextContent("21 Dec 2026, 14:30 EST");
    expect(time).toHaveAttribute("dateTime", "2026-12-21T19:30:05.000Z");
    await expectNoAxeViolations(container);
  });

  it("shows seconds at second precision and the date alone at date precision", () => {
    const { rerender, container } = render(
      <DateTimeText value={VALUE} zone={NY} precision="second" />
    );
    expect(container).toHaveTextContent("21 Dec 2026, 14:30:05 EST");
    rerender(<DateTimeText value={VALUE} zone={NY} precision="date" />);
    expect(container).toHaveTextContent("21 Dec 2026");
    expect(container).not.toHaveTextContent("14:30");
  });

  it("labels a fallback zone UTC", () => {
    render(<DateTimeText value={VALUE} zone={FALLBACK} />);
    expect(screen.getByText("21 Dec 2026, 19:30 UTC")).toBeInTheDocument();
  });

  it("shows relative text, with the full time and zone on focus", async () => {
    const { container } = render(
      <DateTimeText value={VALUE} zone={NY} variant="relative" nowMs={NOW} />
    );
    const time = screen.getByText("5m ago");
    expect(time.tagName).toBe("TIME");
    await user.tab();
    expect(time).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "21 Dec 2026, 14:30:05 EST"
    );
    await expectNoAxeViolations(container);
  });

  it("closes the focused tooltip on Escape, keeping focus (WCAG 1.4.13)", async () => {
    render(
      <DateTimeText value={VALUE} zone={NY} variant="relative" nowMs={NOW} />
    );
    await user.tab();
    await screen.findByRole("tooltip");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect(screen.getByText("5m ago")).toHaveFocus();
  });

  it("shows a bare absolute time with the zone in its tooltip", async () => {
    render(<DateTimeText value={VALUE} zone={NY} variant="absolute-bare" />);
    const time = screen.getByText("21 Dec 2026, 14:30");
    await user.hover(time);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "21 Dec 2026, 14:30:05 EST"
    );
  });

  it("shows an unreadable value as it came, with no <time>", () => {
    const { container } = render(
      <DateTimeText value="2026-12-21T14:30" zone={NY} />
    );
    expect(container).toHaveTextContent("2026-12-21T14:30");
    expect(container.querySelector("time")).toBeNull();
  });
});
