/**
 * TurnCancelledBlockUI (#1244): the notice that ends a cancelled answer.
 */

import { screen } from "@testing-library/react";

import { expectNoAxeViolations, render } from "./test-utils";
import { TurnCancelledBlockUI } from "../components/TurnCancelledBlock.component";

describe("TurnCancelledBlockUI", () => {
  it("says the answer was cancelled and that what ran before it stays", async () => {
    const { container } = render(
      <TurnCancelledBlockUI
        content={{ cancelledAt: 1742860800000, cancelledBy: "user-1" }}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "You cancelled this answer. Anything shown above it ran before you cancelled; jobs it started keep running."
    );
    await expectNoAxeViolations(container);
  });
});
