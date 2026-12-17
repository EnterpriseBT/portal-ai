import type { BulkActionResult } from "@portalai/core/models";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import { BulkActionSummaryUI } from "../components/BulkActionSummary.component";

const result: BulkActionResult = {
  recordsProcessed: 12,
  recordsSucceeded: 9,
  recordsFailed: 0,
  recordsSkipped: 3,
  recordsInvalid: 1,
  skippedByReason: [
    {
      code: "BULK_ACTION_ROW_UNCHANGED",
      message: "Already deleted",
      count: 3,
      sampleIds: ["r1", "r2"],
    },
  ],
  cursor: null,
  complete: true,
} as BulkActionResult;

describe("BulkActionSummaryUI (#1304)", () => {
  it("shows the outcome, the counts and each skip reason with sample ids", async () => {
    const { container } = render(
      <BulkActionSummaryUI actionId="entity_record.delete" result={result} />
    );
    expect(
      screen.getByText("Deleted 9 records, 1 saved invalid, skipped 3")
    ).toBeInTheDocument();
    expect(screen.getByText("Processed")).toBeInTheDocument();
    expect(screen.getByText("Saved invalid")).toBeInTheDocument();
    expect(screen.getByText("Already deleted")).toBeInTheDocument();
    expect(screen.getByText("r1, r2, …")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("says a running job's counts are so far, and hides empty rows", () => {
    render(
      <BulkActionSummaryUI
        actionId="member.remove"
        result={{
          ...result,
          recordsInvalid: 0,
          recordsSkipped: 0,
          skippedByReason: [],
          complete: false,
        }}
      />
    );
    expect(screen.getByText("So far: Removed 9 members")).toBeInTheDocument();
    expect(screen.queryByText("Saved invalid")).toBeNull();
    expect(screen.queryByText("Skipped rows")).toBeNull();
  });
});
