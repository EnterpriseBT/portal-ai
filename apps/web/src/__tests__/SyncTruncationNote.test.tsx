import "@testing-library/jest-dom";

import type { SyncTruncation } from "@portalai/core/models";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import {
  SyncTruncationNoteUI,
  formatSyncTruncation,
} from "../components/SyncTruncationNote.component";

const pages: SyncTruncation = {
  connectorEntityId: "e1",
  limit: "maxPages",
  value: 50,
  pagesFetched: 50,
  recordsImported: 5000,
};
const records: SyncTruncation = {
  connectorEntityId: "e2",
  limit: "maxRecords",
  value: 250,
  pagesFetched: 3,
  recordsImported: 250,
};

describe("SyncTruncationNoteUI (#1164)", () => {
  it("names a page limit with the records imported, and has no axe violations", async () => {
    const { container } = render(
      <SyncTruncationNoteUI
        truncations={[pages]}
        entityLabels={{ e1: "Issues" }}
      />
    );
    expect(
      screen.getByText(
        "Issues: stopped at the 50-page limit, 5,000 records imported."
      )
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("names a record limit", () => {
    render(
      <SyncTruncationNoteUI
        truncations={[records]}
        entityLabels={{ e2: "Pull requests" }}
      />
    );
    expect(
      screen.getByText("Pull requests: stopped at the 250-record limit.")
    ).toBeInTheDocument();
  });

  it("writes one record in the singular, and an unknown endpoint generically", () => {
    expect(
      formatSyncTruncation(
        { ...pages, value: 1, pagesFetched: 1, recordsImported: 1 },
        "Issues"
      )
    ).toBe("Issues: stopped at the 1-page limit, 1 record imported.");
    render(<SyncTruncationNoteUI truncations={[pages]} entityLabels={{}} />);
    expect(screen.getByText(/^An endpoint: stopped/)).toBeInTheDocument();
  });

  it("lists every truncated endpoint, and renders nothing for none", () => {
    const { rerender, container } = render(
      <SyncTruncationNoteUI
        truncations={[pages, records]}
        entityLabels={{ e1: "Issues", e2: "Pull requests" }}
      />
    );
    expect(screen.getAllByText(/stopped at the/)).toHaveLength(2);
    rerender(<SyncTruncationNoteUI truncations={[]} entityLabels={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
