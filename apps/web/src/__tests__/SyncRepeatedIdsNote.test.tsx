import "@testing-library/jest-dom";

import type { RepeatedSourceIds } from "@portalai/core/models";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import {
  SyncRepeatedIdsNoteUI,
  formatRepeatedSourceIds,
} from "../components/SyncRepeatedIdsNote.component";

const asteroids: RepeatedSourceIds = {
  connectorEntityId: "e1",
  entityLabel: "Asteroids",
  idField: "id",
  repeated: 16341,
  fetched: 25000,
};

describe("formatRepeatedSourceIds (#1308)", () => {
  it("names the endpoint, its ID field, what was kept and the fix", () => {
    expect(formatRepeatedSourceIds(asteroids)).toBe(
      "Asteroids: 16,341 of 25,000 rows fetched shared an ID (id) with another row in this sync, so 8,659 records were kept, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform."
    );
  });

  it("uses the singular for one row and one record", () => {
    expect(
      formatRepeatedSourceIds({ ...asteroids, repeated: 1, fetched: 2 })
    ).toBe(
      "Asteroids: 1 of 2 rows fetched shared an ID (id) with another row in this sync, so 1 record was kept, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform."
    );
  });

  it("falls back to a generic label when the endpoint's is blank", () => {
    expect(
      formatRepeatedSourceIds({ ...asteroids, entityLabel: "  " })
    ).toMatch(/^An endpoint: /);
  });
});

describe("SyncRepeatedIdsNoteUI (#1308)", () => {
  it("renders a heading and one line per endpoint, with no axe violations", async () => {
    const { container } = render(
      <SyncRepeatedIdsNoteUI
        repeatedSourceIds={[
          asteroids,
          { ...asteroids, connectorEntityId: "e2", entityLabel: "Orders" },
        ]}
      />
    );
    expect(
      screen.getByText("Rows with repeated IDs were merged")
    ).toBeInTheDocument();
    expect(screen.getByText(/^Asteroids: /)).toBeInTheDocument();
    expect(screen.getByText(/^Orders: /)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(
      <SyncRepeatedIdsNoteUI repeatedSourceIds={[]} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
