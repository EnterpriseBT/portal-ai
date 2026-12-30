import "@testing-library/jest-dom";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import { SyncResultSummaryUI } from "../components/SyncResultSummary.component";

const truncation = {
  connectorEntityId: "e1",
  entityLabel: "Issues",
  limit: "maxPages" as const,
  value: 50,
  pagesFetched: 50,
  recordsImported: 5000,
};
const repeated = {
  connectorEntityId: "e2",
  entityLabel: "Items",
  idField: "id",
  repeated: 1,
  fetched: 3,
};

describe("SyncResultSummaryUI (#1308)", () => {
  it("renders the limit and repeated-ID notes, with no axe violations", async () => {
    const { container } = render(
      <SyncResultSummaryUI
        truncations={[truncation]}
        repeatedSourceIds={[repeated]}
      />
    );
    expect(
      screen.getByText(
        "Issues: stopped at the 50-page limit, 5,000 records fetched."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText("Rows with repeated IDs were merged")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders only the note it has", () => {
    render(
      <SyncResultSummaryUI truncations={[]} repeatedSourceIds={[repeated]} />
    );
    expect(
      screen.queryByTestId("sync-truncation-note")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("sync-repeated-ids-note")).toBeInTheDocument();
  });

  it("says when some removed records are still to go (#1470), with no axe violations", async () => {
    const { container } = render(
      <SyncResultSummaryUI
        truncations={[]}
        repeatedSourceIds={[]}
        removalsPending
      />
    );
    expect(
      screen.getByTestId("sync-removals-pending-note")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders nothing when there's nothing to say", () => {
    const { container } = render(
      <SyncResultSummaryUI truncations={[]} repeatedSourceIds={[]} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
