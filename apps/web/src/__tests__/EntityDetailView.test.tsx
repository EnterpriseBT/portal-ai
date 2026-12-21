import { jest } from "@jest/globals";

import type { DisplayZone } from "@portalai/core/utils";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// ── Mocks ───────────────────────────────────────────────────────────

const mockEntityGet = jest.fn();
const mockRecordsList = jest.fn();
const mockRecordsCount = jest.fn();
const mockRecordsSync = jest.fn();
const mockFieldMappingsValidate = jest.fn();

const emptyQueryResult = {
  data: undefined,
  isLoading: false,
  isError: false,
  error: null,
  isPending: false,
};

const emptyRecordsList = {
  data: {
    records: [],
    columns: [],
    source: "cache",
    total: 0,
    limit: 20,
    offset: 0,
  },
  isLoading: false,
  isError: false,
  error: null,
};

const stubRecordsList = {
  data: {
    records: [
      {
        id: "rec-1",
        connectorEntityId: "ent-1",
        sourceId: "src-1",
        normalizedData: { first_name: "Jane", email: "jane@ex.com" },
        checksum: "abc",
        syncedAt: null,
        created: Date.now(),
        createdBy: "system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ],
    columns: [
      {
        key: "first_name",
        normalizedKey: "first_name",
        label: "First Name",
        type: "string" as const,
        required: false,
        enumValues: null,
        defaultValue: null,
        canonicalFormat: null,
      },
      {
        key: "email",
        normalizedKey: "email",
        label: "Email",
        type: "string" as const,
        required: false,
        enumValues: null,
        defaultValue: null,
        canonicalFormat: null,
      },
    ],
    source: "cache" as const,
    total: 1,
    limit: 20,
    offset: 0,
  },
  isLoading: false,
  isError: false,
  error: null,
};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    connectorEntities: {
      get: mockEntityGet,
    },
    entityRecords: {
      list: mockRecordsList,
      count: mockRecordsCount,
      sync: mockRecordsSync,
    },
    fieldMappings: {
      validateBidirectional: mockFieldMappingsValidate,
    },
  },
  queryKeys: {
    tagAssignments: {
      root: ["tagAssignments"],
      listByTarget: (type: string, id: string) => ["tagAssignments", type, id],
    },
  },
}));

const { render, screen, within, waitFor } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { EntityDetailViewUI } = await import("../views/EntityDetail.view");
const { BidirectionalConsistencyBannerUI } =
  await import("../components/BidirectionalConsistencyBanner.component");

// ── Fixtures ────────────────────────────────────────────────────────

const stubEntity = {
  id: "ent-1",
  connectorInstanceId: "inst-1",
  organizationId: "org-1",
  key: "contacts",
  label: "Contacts",
  sourcePortalId: null,
  created: Date.now(),
  createdBy: "system",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: { read: true, write: true, delete: true },
};

// ── Tests ───────────────────────────────────────────────────────────

describe("EntityDetailViewUI", () => {
  beforeEach(() => {
    mockRecordsList.mockReturnValue(emptyRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockRecordsSync.mockReturnValue({ mutate: jest.fn(), isPending: false });
    mockEntityGet.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue({ data: undefined });
  });

  it("renders breadcrumbs with Dashboard, Entities, and entity label", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.getByText("Entities")).toBeInTheDocument();
  });

  it("renders entity label as heading", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(
      screen.getByRole("heading", { name: "Contacts" })
    ).toBeInTheDocument();
  });

  // #988: the records search matches text columns only (#821), and its
  // name says so.
  it('names the records search "Search text columns"', () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(
      screen.getByRole("textbox", { name: "Search text columns" })
    ).toBeInTheDocument();
  });

  it("renders entity key chip", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(screen.getByText("contacts")).toBeInTheDocument();
  });

  it("renders entity metadata when provided", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        connectorInstanceName="My CSV"
        recordCount={150}
        lastSyncAt={Date.now()}
      />
    );
    expect(screen.getByText("My CSV")).toBeInTheDocument();
    expect(screen.getByText("150")).toBeInTheDocument();
    expect(screen.getByText("Last sync")).toBeInTheDocument();
  });

  // #641: provenance badge.
  it("badges an entity an agent session created", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={{ ...stubEntity, sourcePortalId: "portal-1" }}
      />
    );
    expect(screen.getByText("Created in a portal session")).toBeInTheDocument();
  });

  it("doesn't badge an entity made by hand", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(
      screen.queryByText("Created in a portal session")
    ).not.toBeInTheDocument();
  });

  it("never renders a Sync button (entity-level sync was removed; sync now happens at the connector instance level)", () => {
    render(
      <EntityDetailViewUI zone={NY} entity={stubEntity} isWriteEnabled={true} />
    );
    expect(
      screen.queryByRole("button", { name: /^sync/i })
    ).not.toBeInTheDocument();
  });

  // #794: opening a record is navigation, so it's a link a keyboard reaches.
  it("links each record row to its record page", () => {
    mockRecordsList.mockReturnValue(stubRecordsList);
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    const table = screen.getByRole("table", { name: "Records" });
    const hrefs = within(table)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(`/entities/${stubEntity.id}/records/rec-1`);
  });

  it("does not render any warning banners when no bidirectionalFieldMappings are provided", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders a warning banner when isConsistent is false for a bidirectional field mapping", () => {
    mockFieldMappingsValidate.mockReturnValue({
      data: {
        isConsistent: false,
        inconsistentRecordIds: ["rec-1"],
        totalChecked: 5,
      },
    });
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        bidirectionalFieldMappings={[
          { id: "fm-1", sourceField: "related_contacts" },
        ]}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/related_contacts/)).toBeInTheDocument();
  });

  it("does not render warning banners when isConsistent is true", () => {
    mockFieldMappingsValidate.mockReturnValue({
      data: { isConsistent: true, inconsistentRecordIds: [], totalChecked: 5 },
    });
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        bidirectionalFieldMappings={[{ id: "fm-1", sourceField: "tags" }]}
      />
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // #1115: the container builds the Tags row; the UI appends it last.
  it("appends the tags row it's given to its metadata list", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        tagsItem={{ label: "Tags", value: <span>Important</span> }}
      />
    );
    expect(screen.getByText("Tags")).toBeInTheDocument();
    expect(screen.getByText("Important")).toBeInTheDocument();
  });

  it("renders no tags row when none is given", () => {
    render(<EntityDetailViewUI zone={NY} entity={stubEntity} />);
    expect(screen.queryByText("Tags")).not.toBeInTheDocument();
  });

  // ── #689: per-object gates ──────────────────────────────────────────
  const readOnlyEntity = {
    ...stubEntity,
    capabilities: { read: true, write: false, delete: false },
  };

  it("shows a read-only entity without Edit or Delete", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={readOnlyEntity}
        isWriteEnabled={true}
      />
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("keeps entity Delete when the connector's writes are off (the route doesn't check the flag)", async () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={false}
      />
    );
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(
      await screen.findByRole("menuitem", { name: /delete/i })
    ).toBeInTheDocument();
  });

  it("does not block record display when a warning banner is shown", () => {
    mockFieldMappingsValidate.mockReturnValue({
      data: {
        isConsistent: false,
        inconsistentRecordIds: ["rec-1"],
        totalChecked: 5,
      },
    });
    mockRecordsList.mockReturnValue(stubRecordsList);
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        bidirectionalFieldMappings={[{ id: "fm-1", sourceField: "tags" }]}
      />
    );
    // Warning is shown
    expect(screen.getByRole("alert")).toBeInTheDocument();
    // Records are still displayed
    expect(screen.getByText("Jane")).toBeInTheDocument();
  });
});

// ── Create Record Dialog ───────────────────────────────────────────

describe("EntityDetailViewUI — New Record button", () => {
  beforeEach(() => {
    mockRecordsList.mockReturnValue(stubRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockRecordsSync.mockReturnValue({ mutate: jest.fn(), isPending: false });
    mockEntityGet.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue({ data: undefined });
  });

  it("shows New Record button when isWriteEnabled and columns exist", async () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={true}
        onOpenCreateRecordDialog={jest.fn()}
        createRecordDialogOpen={false}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    expect(
      await screen.findByRole("button", { name: "Create" })
    ).toBeInTheDocument();
  });

  it("disables New Record, naming the reason, when the connector's writes are off", async () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={false}
        onOpenCreateRecordDialog={jest.fn()}
        createRecordDialogOpen={false}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    const create = await screen.findByRole("button", { name: "Create" });
    expect(create).toHaveAttribute("aria-disabled", "true");
    // #793: the reason is its description, and its tooltip on hover.
    expect(create).toHaveAccessibleDescription(
      "Writes are disabled on this connector"
    );
    await userEvent.hover(create);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Writes are disabled on this connector"
    );
  });

  it("hides New Record without write on the entity (#829)", async () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={{
          ...stubEntity,
          capabilities: { read: true, write: false, delete: false },
        }}
        isWriteEnabled={true}
        onOpenCreateRecordDialog={jest.fn()}
        createRecordDialogOpen={false}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    // Wait for the columns to land, so absence isn't just "not yet".
    await screen.findAllByRole("row");
    expect(
      screen.queryByRole("button", { name: "Create" })
    ).not.toBeInTheDocument();
  });

  it("hides New Record button when no columns defined", () => {
    mockRecordsList.mockReturnValue(emptyRecordsList);
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={true}
        onOpenCreateRecordDialog={jest.fn()}
        createRecordDialogOpen={false}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Create" })
    ).not.toBeInTheDocument();
  });

  it("opens CreateEntityRecordDialog on New Record click", async () => {
    const onOpen = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={true}
        onOpenCreateRecordDialog={onOpen}
        createRecordDialogOpen={false}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Create" })
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("renders CreateEntityRecordDialog when createRecordDialogOpen is true", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        isWriteEnabled={true}
        onOpenCreateRecordDialog={jest.fn()}
        createRecordDialogOpen={true}
        onCloseCreateRecordDialog={jest.fn()}
        onCreateRecord={jest.fn()}
      />
    );
    expect(
      screen.getByText("New Record", {
        selector: "h2, h6, [class*='MuiTypography']",
      })
    ).toBeInTheDocument();
  });
});

describe("BidirectionalConsistencyBannerUI (in EntityDetailView context)", () => {
  it("renders directly as a standalone component", () => {
    render(
      <BidirectionalConsistencyBannerUI
        sourceField="friends"
        inconsistentRecordCount={2}
        totalChecked={10}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/friends/)).toBeInTheDocument();
    expect(screen.getByText(/2 of 10/)).toBeInTheDocument();
  });
});

// ── Delete records action (#453) ─────────────────────────────────────

describe("EntityDetailViewUI — Delete records (#453)", () => {
  beforeEach(() => {
    mockRecordsList.mockReturnValue(emptyRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockRecordsSync.mockReturnValue({ mutate: jest.fn(), isPending: false });
    mockEntityGet.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue({ data: undefined });
  });

  const clearProps = {
    isWriteEnabled: true,
    recordCount: 42,
    runningJobs: [] as Array<{
      id: string;
      type: string;
      status: string;
      startedAt: number | null;
      created: number;
      lockScopes: string[];
    }>,
    clearRecordsDialogOpen: false,
    onOpenClearRecordsDialog: jest.fn(),
    onCloseClearRecordsDialog: jest.fn(),
    onClearRecords: jest.fn(),
    isClearingRecords: false,
    clearRecordsServerError: null,
  };

  const clearButton = () =>
    screen.getByTestId("open-clear-entity-records") as HTMLButtonElement;

  it("renders the action enabled when writable and idle, and opens the dialog", async () => {
    const onOpen = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        onOpenClearRecordsDialog={onOpen}
      />
    );
    expect(clearButton()).not.toHaveAttribute("aria-disabled");
    await userEvent.click(clearButton());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("disables the action while a job locks the entity (case 28)", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        runningJobs={[
          {
            id: "job-1",
            type: "connector_sync",
            status: "active",
            startedAt: Date.now(),
            created: Date.now(),
            lockScopes: ["instance:ci-1"],
          },
        ]}
      />
    );
    expect(clearButton()).toHaveAttribute("aria-disabled", "true");
    // The lock alert names the running work — the "why" behind the disable.
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("#769: a revalidation on the entity disables it, saying it runs on this entity", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        runningJobs={[
          {
            id: "job-2",
            type: "revalidation",
            status: "active",
            startedAt: Date.now(),
            created: Date.now(),
            lockScopes: [`entity:${stubEntity.id}`],
          },
        ]}
      />
    );
    expect(clearButton()).toHaveAttribute("aria-disabled", "true");
    expect(clearButton()).toHaveAttribute(
      "title",
      "Revalidation is running on this entity — try again when it finishes."
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Editing this entity, changing its records, and re-validating are paused"
    );
  });

  it("disables the action when the instance lacks write capability (case 29)", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        isWriteEnabled={false}
      />
    );
    expect(clearButton()).toHaveAttribute("aria-disabled", "true");
  });

  it("wires the dialog: typed confirm fires onClearRecords (case 30)", async () => {
    const onClear = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        clearRecordsDialogOpen={true}
        onClearRecords={onClear}
      />
    );
    const field = screen.getByLabelText(/Type "Contacts" to confirm/);
    await userEvent.type(field, "Contacts");
    await userEvent.click(screen.getByTestId("confirm-clear-entity-records"));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog open with FormAlert on a server error (case 31)", () => {
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        {...clearProps}
        clearRecordsDialogOpen={true}
        clearRecordsServerError={{
          message: "Connector instance is locked by an in-flight job",
          code: "ENTITY_LOCKED_BY_JOB",
        }}
      />
    );
    expect(screen.getByText("Delete All Records")).toBeInTheDocument();
    expect(screen.getByText(/locked by an in-flight job/)).toBeInTheDocument();
  });
});

describe("EntityDetailViewUI — Create view (#1368)", () => {
  beforeEach(() => {
    mockRecordsList.mockReturnValue(emptyRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue(emptyQueryResult);
  });

  // The header's gate states are EntityDetailHeader.test's; this holds the
  // page passing the action through.
  it("offers Create view in the page's actions and opens it", async () => {
    const onOpenCreateView = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        createViewGate={{ kind: "allow" }}
        onOpenCreateView={onOpenCreateView}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /create view/i })
    );
    expect(onOpenCreateView).toHaveBeenCalledTimes(1);
  });
});

describe("EntityDetailViewUI — Pin (#1389)", () => {
  beforeEach(() => {
    mockRecordsList.mockReturnValue(emptyRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue(emptyQueryResult);
  });

  it("offers Pin in the page's actions and pins the entity", async () => {
    const onPin = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        pinGate={{ kind: "allow" }}
        onPin={onPin}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /^pin$/i })
    );
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  it("reads as pinning while the pin is created", async () => {
    const onPin = jest.fn();
    render(
      <EntityDetailViewUI
        zone={NY}
        entity={stubEntity}
        pinGate={{ kind: "allow" }}
        onPin={onPin}
        isPinning
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    const item = await screen.findByRole("menuitem", { name: /^pin/i });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription(/pinning/i);
  });
});

describe("EntityDetailViewUI — bulk actions (#1304)", () => {
  const manyRecords = {
    ...stubRecordsList,
    data: { ...stubRecordsList.data, total: 30 },
  };
  beforeEach(() => {
    mockRecordsList.mockReturnValue(stubRecordsList);
    mockRecordsCount.mockReturnValue(emptyQueryResult);
    mockRecordsSync.mockReturnValue({ mutate: jest.fn(), isPending: false });
    mockEntityGet.mockReturnValue(emptyQueryResult);
    mockFieldMappingsValidate.mockReturnValue({ data: undefined });
  });

  const bulkProps = (over: Record<string, unknown> = {}) => ({
    entity: stubEntity,
    isWriteEnabled: true,
    runningJobs: [],
    onBulkRecordAction: jest.fn(async () => ({ jobId: "j1", expectedRows: 1 })),
    isBulkStarting: false,
    bulkServerError: null,
    onBulkDialogChange: jest.fn(),
    ...over,
  });
  const rowBox = () =>
    screen.getByRole("checkbox", { name: /Select record Jane/ });

  it("offers no selection without the bulk handler, or without write on the entity", () => {
    const { unmount } = render(
      <EntityDetailViewUI zone={NY} entity={stubEntity} />
    );
    expect(
      screen.queryByRole("checkbox", { name: /Select record/ })
    ).toBeNull();
    unmount();
    render(
      <EntityDetailViewUI
        zone={NY}
        {...bulkProps()}
        entity={{
          ...stubEntity,
          capabilities: { read: true, write: false, delete: false },
        }}
      />
    );
    expect(
      screen.queryByRole("checkbox", { name: /Select record/ })
    ).toBeNull();
  });

  it("deletes the selected records: confirm with the count, send the ids, clear the selection", async () => {
    const props = bulkProps();
    render(<EntityDetailViewUI zone={NY} {...props} />);
    await userEvent.click(rowBox());
    expect(screen.getAllByText("1 selected").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(props.onBulkDialogChange).toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/Delete 1 record from Contacts/)
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /it stops between batches, so some records may still be deleted/
      )
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete 1 record" })
    );
    expect(props.onBulkRecordAction).toHaveBeenCalledWith({
      actionId: "entity_record.delete",
      selection: { kind: "ids", ids: ["rec-1"] },
      input: {},
    });
    await waitFor(() => expect(rowBox()).not.toBeChecked());
  });

  it("all matching sends the list's filter and asks for the entity's name", async () => {
    mockRecordsList.mockReturnValue(manyRecords);
    const props = bulkProps();
    render(<EntityDetailViewUI zone={NY} {...props} />);
    await userEvent.click(rowBox());
    await userEvent.click(
      screen.getByRole("button", { name: "Select all 30 matching" })
    );
    expect(screen.getAllByText("All 30 selected").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      within(dialog).getByLabelText(/Type "Contacts" to confirm/),
      "Contacts"
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete 30 records" })
    );
    expect(props.onBulkRecordAction).toHaveBeenCalledWith({
      actionId: "entity_record.delete",
      selection: { kind: "filter" },
      input: {},
    });
  });

  it("edit sends the fields set", async () => {
    const props = bulkProps();
    render(<EntityDetailViewUI zone={NY} {...props} />);
    await userEvent.click(rowBox());
    await userEvent.click(screen.getByRole("button", { name: "Edit fields" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("checkbox", { name: "Set First Name" })
    );
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: /First Name/ }),
      "Ann"
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Update 1" })
    );
    expect(props.onBulkRecordAction).toHaveBeenCalledWith({
      actionId: "entity_record.edit",
      selection: { kind: "ids", ids: ["rec-1"] },
      input: { data: { first_name: "Ann" } },
    });
  });

  it("disables the actions, naming the reason, when the connector's writes are off or a job runs", async () => {
    const { unmount } = render(
      <EntityDetailViewUI zone={NY} {...bulkProps({ isWriteEnabled: false })} />
    );
    await userEvent.click(rowBox());
    expect(screen.getByRole("button", { name: "Delete" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    unmount();
    render(
      <EntityDetailViewUI
        zone={NY}
        {...bulkProps({
          runningJobs: [
            {
              id: "job-1",
              type: "revalidation",
              status: "active",
              startedAt: Date.now(),
              created: Date.now(),
              lockScopes: ["entity:ent-1"],
            },
          ],
        })}
      />
    );
    await userEvent.click(rowBox());
    expect(screen.getByRole("button", { name: "Edit fields" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("keeps the dialog open with the refusal when the start fails", async () => {
    const props = bulkProps({
      onBulkRecordAction: jest.fn(async () => {
        throw new Error("refused");
      }),
    });
    const { rerender } = render(<EntityDetailViewUI zone={NY} {...props} />);
    await userEvent.click(rowBox());
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete 1 record",
      })
    );
    rerender(
      <EntityDetailViewUI
        zone={NY}
        {...props}
        bulkServerError={{
          message: "A job is running",
          code: "ENTITY_LOCKED_BY_JOB",
        }}
      />
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "A job is running"
    );
    // The page sits behind the open dialog, hidden from the role query.
    expect(
      screen.getByRole("checkbox", { name: /Select record Jane/, hidden: true })
    ).toBeChecked();
  });
});
