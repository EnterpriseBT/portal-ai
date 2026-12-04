import "@testing-library/jest-dom";

import type { SyncTruncation } from "@portalai/core/models";

import { render, screen, expectNoAxeViolations } from "./test-utils";
import {
  SyncTruncationNoteUI,
  formatSyncTruncation,
} from "../components/SyncTruncationNote.component";

const pages: SyncTruncation = {
  connectorEntityId: "e1",
  entityLabel: "Issues",
  limit: "maxPages",
  value: 50,
  pagesFetched: 50,
  recordsImported: 5000,
};
const records: SyncTruncation = {
  connectorEntityId: "e2",
  entityLabel: "Pull requests",
  limit: "maxRecords",
  value: 250,
  pagesFetched: 3,
  recordsImported: 250,
};

describe("SyncTruncationNoteUI (#1164)", () => {
  it("names a page limit with the records imported, and has no axe violations", async () => {
    const { container } = render(
      <SyncTruncationNoteUI truncations={[pages]} />
    );
    expect(
      screen.getByText(
        "Issues: stopped at the 50-page limit, 5,000 records imported."
      )
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("names a record limit", () => {
    render(<SyncTruncationNoteUI truncations={[records]} />);
    expect(
      screen.getByText("Pull requests: stopped at the 250-record limit.")
    ).toBeInTheDocument();
  });

  it("writes one record in the singular, and a blank label generically", () => {
    expect(
      formatSyncTruncation({
        ...pages,
        value: 1,
        pagesFetched: 1,
        recordsImported: 1,
      })
    ).toBe("Issues: stopped at the 1-page limit, 1 record imported.");
    expect(formatSyncTruncation({ ...pages, entityLabel: " " })).toMatch(
      /^An endpoint: stopped/
    );
  });

  it("lists every truncated endpoint, and renders nothing for none", () => {
    const { rerender, container } = render(
      <SyncTruncationNoteUI truncations={[pages, records]} />
    );
    expect(screen.getAllByText(/stopped at the/)).toHaveLength(2);
    rerender(<SyncTruncationNoteUI truncations={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
