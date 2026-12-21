import { jest } from "@jest/globals";

import type { DisplayZone } from "@portalai/core/utils";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// ── Mocks ───────────────────────────────────────────────────────────

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    entityRecords: {
      list: jest.fn().mockReturnValue({
        data: null,
        isLoading: false,
        isError: false,
        error: null,
      }),
    },
  },
}));

jest.unstable_mockModule(
  "../components/EntityRecordCellCode.component",
  () => ({
    EntityRecordCellCode: ({
      value,
      type,
    }: {
      value: unknown;
      type: string;
    }) => (
      <code data-testid="cell-code" data-type={type}>
        {JSON.stringify(value)}
      </code>
    ),
  })
);

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { EntityRecordDataTableUI } =
  await import("../components/EntityRecordDataTable.component");

// ── Tests ───────────────────────────────────────────────────────────

describe("EntityRecordDataTableUI", () => {
  const connectorEntityId = "test-entity-id";

  const columns = [
    {
      key: "first_name",
      normalizedKey: "first_name",
      label: "First Name",
      type: "string" as const,
      required: false,
      enumValues: null,
      defaultValue: null,
      validationPattern: null,
      canonicalFormat: null,
      format: null,
    },
    {
      key: "email",
      normalizedKey: "email",
      label: "Email",
      type: "string" as const,
      required: false,
      enumValues: null,
      defaultValue: null,
      validationPattern: null,
      canonicalFormat: null,
      format: null,
    },
    {
      key: "active",
      normalizedKey: "active",
      label: "Active",
      type: "boolean" as const,
      required: false,
      enumValues: null,
      defaultValue: null,
      validationPattern: null,
      canonicalFormat: null,
      format: null,
    },
  ];

  const rows = [
    { first_name: "Jane", email: "jane@ex.com", active: true },
    { first_name: "Bob", email: "bob@ex.com", active: false },
  ];

  // #1407: an instant column says its zone once, in the header; each cell
  // is the bare time, with the full time and zone on hover or focus.
  it("reads a zoneless datetime value as UTC, as the API does", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ seen_at: "2025-07-04T18:30" }]}
        columns={[
          {
            ...columns[0],
            key: "seen_at",
            normalizedKey: "seen_at",
            label: "Seen",
            type: "datetime" as const,
          },
        ]}
      />
    );
    expect(screen.getByText("04 Jul 2025, 14:30").tagName).toBe("TIME");
  });

  it("shows a datetime column in the viewer's zone, zoned in the header", () => {
    const dateColumns = [
      {
        ...columns[0],
        key: "seen_at",
        normalizedKey: "seen_at",
        label: "Seen",
        type: "datetime" as const,
      },
      {
        ...columns[0],
        key: "born_on",
        normalizedKey: "born_on",
        label: "Born",
        type: "date" as const,
      },
    ];
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[
          { seen_at: "2025-12-15T19:30:00.000+00:00", born_on: "1990-01-01" },
        ]}
        columns={dateColumns}
      />
    );
    expect(screen.getByText("seen_at (America/New_York)")).toBeInTheDocument();
    expect(screen.getByText("15 Dec 2025, 14:30").tagName).toBe("TIME");
    expect(screen.getByText("born_on")).toBeInTheDocument();
    expect(screen.getByText("01 Jan 1990")).toBeInTheDocument();
  });

  it("renders column headers from columns prop", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    // Headers show normalizedKey (field-mapping-level identifier)
    expect(screen.getByText("first_name")).toBeInTheDocument();
    expect(screen.getByText("email")).toBeInTheDocument();
    expect(screen.getByText("active")).toBeInTheDocument();
  });

  it("renders correct number of rows", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    expect(screen.getByText("Jane")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("jane@ex.com")).toBeInTheDocument();
    expect(screen.getByText("bob@ex.com")).toBeInTheDocument();
  });

  it("renders type-aware cells for booleans", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    expect(screen.getByText("Yes")).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();
  });

  it("renders empty state when rows is empty", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[]}
        columns={[]}
        source="cache"
      />
    );
    expect(screen.getByText("No records found")).toBeInTheDocument();
  });

  it("displays source badge for cache", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    expect(screen.getByText("Cached")).toBeInTheDocument();
  });

  it("displays source badge for live", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="live"
      />
    );
    expect(screen.getByText("Live")).toBeInTheDocument();
  });

  it("calls onSort when column header is clicked", async () => {
    const onSort = jest.fn();
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
        onSort={onSort}
      />
    );
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.click(screen.getByText("first_name"));
    expect(onSort).toHaveBeenCalledWith("first_name");
  });

  it("renders json column as a <code> element", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ data: { id: 1 } }]}
        columns={[
          {
            key: "data",
            normalizedKey: "data",
            label: "Data",
            type: "json" as const,
            required: false,
            enumValues: null,
            defaultValue: null,
            validationPattern: null,
            canonicalFormat: null,
            format: null,
          },
        ]}
        source="cache"
      />
    );
    expect(screen.getByTestId("cell-code")).toBeInTheDocument();
    expect(screen.getByTestId("cell-code")).toHaveAttribute(
      "data-type",
      "json"
    );
  });

  it("renders array column as a <code> element", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ tags: ["a", "b"] }]}
        columns={[
          {
            key: "tags",
            normalizedKey: "tags",
            label: "Tags",
            type: "array" as const,
            required: false,
            enumValues: null,
            defaultValue: null,
            validationPattern: null,
            canonicalFormat: null,
            format: null,
          },
        ]}
        source="cache"
      />
    );
    expect(screen.getByTestId("cell-code")).toBeInTheDocument();
    expect(screen.getByTestId("cell-code")).toHaveAttribute(
      "data-type",
      "array"
    );
  });

  it("renders reference-array column as a <code> element", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ refs: ["id-1", "id-2"] }]}
        columns={[
          {
            key: "refs",
            normalizedKey: "refs",
            label: "Refs",
            type: "reference-array" as const,
            required: false,
            enumValues: null,
            defaultValue: null,
            validationPattern: null,
            canonicalFormat: null,
            format: null,
          },
        ]}
        source="cache"
      />
    );
    expect(screen.getByTestId("cell-code")).toBeInTheDocument();
    expect(screen.getByTestId("cell-code")).toHaveAttribute(
      "data-type",
      "reference-array"
    );
  });

  // #794: a named table whose rows link to rowHref.
  it("is named Records and links each row to rowHref", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
        rowHref={(row) => `/records/${String(row.first_name)}`}
      />
    );
    const table = screen.getByRole("table", { name: "Records" });
    expect(table).toBeInTheDocument();
    expect(screen.getAllByRole("link")[0]).toHaveAttribute(
      "href",
      `/records/${String(rows[0].first_name)}`
    );
  });

  // Code review: a record link is named even when its cell isn't text.
  it("names each record link by its first value, or its row number", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ first_name: "Jane" }, { first_name: "" }]}
        columns={columns}
        source="cache"
        rowHref={(row) => `/records/${String(row.first_name) || "x"}`}
      />
    );
    expect(
      screen.getByRole("link", { name: "Open record Jane" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open record 2" })
    ).toBeInTheDocument();
  });

  it("renders column type as caption in each header", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    // Each column type should appear as a caption below its label
    const stringCaptions = screen.getAllByText("string");
    expect(stringCaptions.length).toBe(2); // first_name and email are both string
    expect(screen.getByText("boolean")).toBeInTheDocument();
  });

  it("renders correct caption for json column type", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ data: { id: 1 } }]}
        columns={[
          {
            key: "data",
            normalizedKey: "data",
            label: "Data",
            type: "json" as const,
            required: false,
            enumValues: null,
            defaultValue: null,
            validationPattern: null,
            canonicalFormat: null,
            format: null,
          },
        ]}
        source="cache"
      />
    );
    expect(screen.getByText("json")).toBeInTheDocument();
  });

  it("renders correct caption for reference-array column type", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ refs: ["id-1"] }]}
        columns={[
          {
            key: "refs",
            normalizedKey: "refs",
            label: "Refs",
            type: "reference-array" as const,
            required: false,
            enumValues: null,
            defaultValue: null,
            validationPattern: null,
            canonicalFormat: null,
            format: null,
          },
        ]}
        source="cache"
      />
    );
    expect(screen.getByText("reference-array")).toBeInTheDocument();
  });

  it("renders null values as dash", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[{ first_name: null, email: "a@b.com", active: null }]}
        columns={columns}
        source="cache"
      />
    );
    const dashes = screen.getAllByText("—");
    expect(dashes.length).toBeGreaterThanOrEqual(2);
  });

  // ── #678: options for the curated view page ─────────────────────

  it("#678: shows the validity column by default and drops it with showValidity={false}", () => {
    const { unmount } = render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
      />
    );
    expect(
      screen.getByRole("columnheader", { name: "Valid" })
    ).toBeInTheDocument();
    // #794: each row's state is text to a screen reader, not only a colour.
    expect(screen.getAllByTitle("Valid").length).toBeGreaterThan(0);
    unmount();

    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        showValidity={false}
      />
    );
    expect(
      screen.queryByRole("columnheader", { name: "Valid" })
    ).not.toBeInTheDocument();
  });

  it("#678: renders no Cached/Live chip when source is omitted", () => {
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
      />
    );
    expect(screen.queryByText("Cached")).not.toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
  });

  it("#678: reads column config from columnConfigKey instead of the entity key", () => {
    const hideEmail = JSON.stringify([
      { key: "first_name", visible: true },
      { key: "email", visible: false },
      { key: "active", visible: true },
    ]);
    // The entity key hides email; the custom key doesn't exist, so a table
    // reading the custom key shows email.
    localStorage.setItem(
      `column-config:entity-records:${connectorEntityId}`,
      hideEmail
    );
    const { unmount } = render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        showValidity={false}
        columnConfigKey="column-config:curated-view:v-1"
      />
    );
    expect(screen.getByText("email")).toBeInTheDocument();
    unmount();

    localStorage.setItem("column-config:curated-view:v-1", hideEmail);
    render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        showValidity={false}
        columnConfigKey="column-config:curated-view:v-1"
      />
    );
    expect(screen.queryByText("email")).not.toBeInTheDocument();
    localStorage.clear();
  });

  it("has no axe violations with linked, sortable rows", async () => {
    const { container } = render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={rows}
        columns={columns}
        source="cache"
        onSort={jest.fn()}
        rowHref={(row) => `/records/${String(row.first_name)}`}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("has no axe violations in the empty state", async () => {
    const { container } = render(
      <EntityRecordDataTableUI
        zone={NY}
        connectorEntityId={connectorEntityId}
        rows={[]}
        columns={[]}
        source="cache"
      />
    );
    await expectNoAxeViolations(container);
  });
});
