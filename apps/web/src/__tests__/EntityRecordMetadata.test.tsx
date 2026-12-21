import { expectNoAxeViolations, render, screen } from "./test-utils";
import { EntityRecordMetadata } from "../components/EntityRecordMetadata.component";
import type { EntityRecord } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const stubRecord: EntityRecord = {
  id: "rec-abc-123",
  organizationId: "org-1",
  connectorEntityId: "ent-xyz-456",
  data: {},
  normalizedData: {},
  sourceId: "SRC-001",
  checksum: "deadbeef1234",
  syncedAt: 1718438400000,
  origin: "sync",
  sourcePortalId: null,
  validationErrors: null,
  isValid: true,
  created: 1700000000000,
  createdBy: "system",
  updated: 1710000000000,
  updatedBy: "user-1",
  deleted: null,
  deletedBy: null,
};

describe("EntityRecordMetadata", () => {
  it("renders the record id", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(screen.getByText("rec-abc-123")).toBeInTheDocument();
  });

  it("renders the sourceId", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(screen.getByText("SRC-001")).toBeInTheDocument();
  });

  it("renders the checksum", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(screen.getByText("deadbeef1234")).toBeInTheDocument();
  });

  it("renders the connectorEntityId", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(screen.getByText("ent-xyz-456")).toBeInTheDocument();
  });

  it("renders the origin", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(screen.getByText("sync")).toBeInTheDocument();
  });

  it("renders syncedAt as formatted datetime", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    // syncedAt = 1718438400000 → 15 Jun 2024, 08:00 UTC
    const cells = screen.getAllByText("15 Jun 2024, 04:00 EDT");
    expect(cells.length).toBeGreaterThan(0);
  });

  it("renders created as formatted datetime", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    // created = 1700000000000 → 14 Nov 2023, 22:13 UTC
    const cells = screen.getAllByText("14 Nov 2023, 17:13 EST");
    expect(cells.length).toBeGreaterThan(0);
  });

  it("renders updated as formatted datetime when present", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    // updated = 1710000000000 → 09 Mar 2024, 16:00 UTC
    const cells = screen.getAllByText("09 Mar 2024, 11:00 EST");
    expect(cells.length).toBeGreaterThan(0);
  });

  it("formats times the API sends as epoch-ms strings", () => {
    // bigint columns arrive as numeric strings at runtime
    const record = {
      ...stubRecord,
      syncedAt: "1718438400000",
      created: "1700000000000",
    } as unknown as EntityRecord;
    render(<EntityRecordMetadata zone={NY} record={record} />);
    expect(
      screen.getAllByText("15 Jun 2024, 04:00 EDT").length
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("14 Nov 2023, 17:13 EST").length
    ).toBeGreaterThan(0);
    expect(screen.queryByText("1718438400000")).toBeNull();
  });

  it("renders — when updated is null", () => {
    const record = { ...stubRecord, updated: null, updatedBy: null };
    render(<EntityRecordMetadata zone={NY} record={record} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("renders — when syncedAt is null", () => {
    const record = { ...stubRecord, syncedAt: null as unknown as number };
    render(<EntityRecordMetadata zone={NY} record={record} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  // #641: provenance badge.
  it("badges a record an agent session created", () => {
    render(
      <EntityRecordMetadata
        zone={NY}
        record={{ ...stubRecord, origin: "portal", sourcePortalId: "portal-1" }}
      />
    );
    expect(screen.getByText("Created in a portal session")).toBeInTheDocument();
  });

  it("badges a record the agent created before #641 (origin portal, no id)", () => {
    render(
      <EntityRecordMetadata
        zone={NY}
        record={{ ...stubRecord, origin: "portal" }}
      />
    );
    expect(screen.getByText("Created in a portal session")).toBeInTheDocument();
  });

  it("doesn't badge a synced record", () => {
    render(<EntityRecordMetadata zone={NY} record={stubRecord} />);
    expect(
      screen.queryByText("Created in a portal session")
    ).not.toBeInTheDocument();
  });
});

describe("EntityRecordMetadata accessibility", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <EntityRecordMetadata zone={NY} record={stubRecord} />
    );
    await expectNoAxeViolations(container);
  });
});
