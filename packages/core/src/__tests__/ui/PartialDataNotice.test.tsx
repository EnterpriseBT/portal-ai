import React from "react";
import { render, screen } from "@testing-library/react";

import { PartialDataNotice } from "../../ui/PartialDataNotice";
import { expectNoAxeViolations } from "../axe.util";

const MESSAGE = "Showing the first 100,000 of 1,234,567 rows.";

describe("PartialDataNotice (#1267)", () => {
  it("shows the message", () => {
    const { container } = render(<PartialDataNotice message={MESSAGE} />);
    expect(container.querySelector("p")).toHaveTextContent(MESSAGE);
  });

  it("keeps its line, empty, when there is no message", () => {
    const { container } = render(<PartialDataNotice data-testid="notice" />);
    const notice = screen.getByTestId("notice");
    expect(notice).toHaveAttribute("data-partial-data-notice");
    expect(container.querySelector("p")).toBeEmptyDOMElement();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("announces the message once, through one status region", () => {
    render(<PartialDataNotice message={MESSAGE} />);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveTextContent(MESSAGE);
    // The visible caption is the same text, hidden from assistive tech.
    expect(screen.getByText(MESSAGE, { selector: "p" })).toHaveAttribute(
      "aria-hidden",
      "true"
    );
  });

  it("keeps the same status region mounted when the message arrives", () => {
    const { rerender } = render(<PartialDataNotice />);
    const region = screen.getByRole("status");
    rerender(<PartialDataNotice message={MESSAGE} />);
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent(MESSAGE);
  });

  it("has no axe violations", async () => {
    const { container } = render(<PartialDataNotice message={MESSAGE} />);
    await expectNoAxeViolations(container);
  });
});
