import "@testing-library/jest-dom";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import {
  SyncRemovalsPendingNoteUI,
  SYNC_REMOVALS_PENDING_TEXT,
} from "../components/SyncRemovalsPendingNote.component";

describe("SyncRemovalsPendingNoteUI (#1470)", () => {
  it("says some removed records are still to go and when they will, with no axe violations", async () => {
    const { container } = render(<SyncRemovalsPendingNoteUI />);
    expect(SYNC_REMOVALS_PENDING_TEXT).toBe(
      "Some records the source no longer has couldn't be removed yet. They'll be removed on the next sync."
    );
    expect(screen.getByText(SYNC_REMOVALS_PENDING_TEXT)).toBeInTheDocument();
    expect(
      screen.getByTestId("sync-removals-pending-note")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
