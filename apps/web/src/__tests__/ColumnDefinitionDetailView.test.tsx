import { jest } from "@jest/globals";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  ColumnDefinitionGetResponsePayload,
  FieldMappingListResponsePayload,
} from "@portalai/core/contracts";
import type { ColumnDefinition, FieldMapping } from "@portalai/core/models";
import type { ApiError } from "../utils";

type GetQuery = UseQueryResult<ColumnDefinitionGetResponsePayload, ApiError>;
type ListQuery = UseQueryResult<FieldMappingListResponsePayload, ApiError>;

let currentGetQuery: Partial<GetQuery> = {};
let currentWritableEntities = 1;
let currentFieldMappingListQuery: Partial<ListQuery> = {};
// #769: jobs running on entities that map the column definition.
let currentRunningJobs: unknown[] = [];
const noopMutation = { mutate: jest.fn(), isPending: false, error: null };

const noopSearch = () => ({
  onSearch: jest.fn(() => Promise.resolve([])),
  onSearchPending: false,
  onSearchError: null,
  getById: jest.fn(() => Promise.resolve(null)),
  getByIdPending: false,
  getByIdError: null,
  labelMap: {},
});

// #829: the options each connector-entity picker asks the search hook for.
const connectorEntitySearchOptions: unknown[] = [];

// #689: the caller's type-level permissions (field-mapping create).
let currentResourcePermissions: Record<string, Record<string, boolean>> = {};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    organizations: {
      current: () => ({
        data: { resourcePermissions: currentResourcePermissions },
      }),
    },
    units: {
      list: () => ({
        data: { units: [], total: 0 },
        isLoading: false,
        isError: false,
        isSuccess: true,
        error: null,
      }),
    },
    columnDefinitions: {
      get: () => currentGetQuery,
      update: () => noopMutation,
      delete: () => noopMutation,
      impact: () => ({ data: null, isLoading: false }),
      runningJobs: () => ({
        data: { runningJobs: currentRunningJobs },
        isLoading: false,
      }),
      search: noopSearch,
    },
    connectorEntities: {
      // #829: how many entities the caller can write (Create's gate).
      list: () => ({
        data: { total: currentWritableEntities },
        isLoading: false,
      }),
      search: (options?: unknown) => {
        connectorEntitySearchOptions.push(options);
        return noopSearch();
      },
    },
    fieldMappings: {
      list: () => currentFieldMappingListQuery,
      create: () => noopMutation,
      update: () => noopMutation,
      delete: () => noopMutation,
      impact: () => ({ data: null, isLoading: false }),
      searchWithEntity: noopSearch,
    },
  },
  queryKeys: {
    columnDefinitions: {
      root: ["columnDefinitions"],
      runningJobs: (id: string) => ["columnDefinitions", "runningJobs", id],
    },
    fieldMappings: { root: ["fieldMappings"] },
  },
}));

const { render, screen, fireEvent } = await import("./test-utils");
const { ColumnDefinitionDetailView } =
  await import("../views/ColumnDefinitionDetail.view");

// GET rows carry the caller's `capabilities` (#688).
const makeColumnDefinition = (
  overrides: Partial<ColumnDefinition> & {
    capabilities?: { read: boolean; write: boolean; delete: boolean };
  } = {}
): ColumnDefinition & {
  capabilities: { read: boolean; write: boolean; delete: boolean };
} => ({
  capabilities: { read: true, write: true, delete: true },
  id: "cd-1",
  organizationId: "org-1",
  key: "first_name",
  label: "First Name",
  type: "string",
  description: null,
  validationPattern: null,
  validationMessage: null,
  canonicalFormat: null,
  system: false,
  geoRole: null,
  scale: null,
  unitCurrency: null,
  unitBuiltin: null,
  unitOrgUnitId: null,
  created: 1735689600000,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

// List rows carry the caller's `capabilities` (#688).
const makeFieldMapping = (
  overrides: Partial<FieldMapping> = {}
): FieldMapping & {
  capabilities: { read: boolean; write: boolean; delete: boolean };
} => ({
  capabilities: { read: true, write: true, delete: true },
  id: "fm-1",
  organizationId: "org-1",
  connectorEntityId: "ce-1",
  columnDefinitionId: "cd-1",
  sourceField: "email",
  normalizedKey: "email",
  required: false,
  defaultValue: null,
  format: null,
  enumValues: null,
  isPrimaryKey: false,
  refNormalizedKey: null,
  refEntityKey: null,
  sourcePortalId: null,
  created: 1735689600000,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

describe("ColumnDefinitionDetailView", () => {
  beforeEach(() => {
    currentGetQuery = {};
    currentFieldMappingListQuery = {};
    currentRunningJobs = [];
    currentResourcePermissions = {
      field_mapping: { write: true, create: true },
    };
  });

  it("should display loading state when query is loading", () => {
    currentGetQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
    } as Partial<GetQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("should display metadata section with all column definition fields", () => {
    const cd = makeColumnDefinition({
      label: "Email Address",
      key: "email_address",
      type: "string",
      description: "Primary email",
      validationPattern: "^.+@.+$",
      canonicalFormat: "RFC5322",
    });
    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    expect(
      screen.getByRole("heading", { name: "Email Address" })
    ).toBeInTheDocument();
    expect(screen.getByText("email_address")).toBeInTheDocument();
    expect(screen.getByText("string")).toBeInTheDocument();
    expect(screen.getByText(/Primary email/)).toBeInTheDocument();
    expect(screen.getByText("RFC5322")).toBeInTheDocument();
    expect(screen.getByText("^.+@.+$")).toBeInTheDocument();
  });

  // #414: this view carried its own byte-identical copy of TYPE_COLOR, also
  // missing `geometry`. Both now import the one exhaustive map.
  it("should render a geometry type chip with a mapped colour", () => {
    const cd = makeColumnDefinition({
      label: "Boundary",
      key: "boundary",
      type: "geometry",
    });
    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

    const chip = screen.getByText("geometry").closest(".MuiChip-root");
    expect(chip).toBeInTheDocument();
    expect(chip?.className).not.toContain("colorDefault");
    expect(chip?.className).toContain("colorSuccess");
  });

  it("should display field mappings table with mock data", () => {
    const cd = makeColumnDefinition();
    const fm1 = makeFieldMapping({
      id: "fm-1",
      sourceField: "user_email",
      connectorEntityId: "ce-100",
      isPrimaryKey: false,
    });
    const fm2 = makeFieldMapping({
      id: "fm-2",
      sourceField: "user_id",
      connectorEntityId: "ce-200",
      isPrimaryKey: true,
    });

    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [fm1, fm2], total: 2, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    expect(screen.getByText("user_email")).toBeInTheDocument();
    expect(screen.getByText("ce-100")).toBeInTheDocument();
    expect(screen.getByText("user_id")).toBeInTheDocument();
    expect(screen.getByText("ce-200")).toBeInTheDocument();
    // Primary key check icon should be present (at least one CheckIcon via testId)
    expect(screen.getByText("Field Mappings")).toBeInTheDocument();
  });

  it("should display new field mapping columns: normalizedKey, required, defaultValue, format, enumValues", () => {
    const cd = makeColumnDefinition();
    const fm1 = makeFieldMapping({
      id: "fm-1",
      sourceField: "raw_status",
      normalizedKey: "status",
      required: true,
      defaultValue: "active",
      format: "lowercase",
      enumValues: ["active", "inactive"],
      connectorEntityId: "ce-100",
    });

    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [fm1], total: 1, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    // Column headers
    expect(screen.getByText("Normalized Key")).toBeInTheDocument();
    expect(screen.getByText("Default Value")).toBeInTheDocument();
    // Cell values
    expect(screen.getByText("status")).toBeInTheDocument();
    expect(screen.getByText("active")).toBeInTheDocument();
    expect(screen.getByText("lowercase")).toBeInTheDocument();
    expect(screen.getByText("active, inactive")).toBeInTheDocument();
  });

  it("should display empty state when no field mappings exist", () => {
    const cd = makeColumnDefinition();
    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    expect(screen.getByText(/No field mappings found/)).toBeInTheDocument();
  });

  it("should display error state for invalid column definition ID", () => {
    currentGetQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("Not found") as unknown as ApiError,
    } as Partial<GetQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="invalid-id" />);
    expect(screen.getByText(/Not found/)).toBeInTheDocument();
  });

  it("should display breadcrumbs with correct label", () => {
    const cd = makeColumnDefinition({ label: "My Column" });
    currentGetQuery = {
      data: { columnDefinition: cd },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
    const breadcrumbNav = screen.getByRole("navigation", {
      name: "breadcrumb",
    });
    expect(breadcrumbNav).toBeInTheDocument();
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    // "Column Definitions" appears as a breadcrumb link
    const breadcrumbLinks = breadcrumbNav.querySelectorAll("a");
    expect(breadcrumbLinks).toHaveLength(2);
    // "My Column" appears in both breadcrumb and heading
    expect(screen.getAllByText("My Column")).toHaveLength(2);
  });

  describe("System vs. Custom column definition", () => {
    beforeEach(() => {
      currentFieldMappingListQuery = {
        data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<ListQuery>;
    });

    it("disables Edit and hides Delete when the column definition is system", async () => {
      const cd = makeColumnDefinition({ system: true });
      currentGetQuery = {
        data: { columnDefinition: cd },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;

      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      // #689: disabled with a reason the tooltip can show (a native
      // `disabled` button never fires hover, so `title` was never seen).
      const edit = screen.getByRole("button", { name: /edit/i });
      expect(edit).toHaveAttribute("aria-disabled", "true");
      fireEvent.mouseOver(edit);
      expect(
        await screen.findByText("System column definitions are read-only")
      ).toBeInTheDocument();

      // Secondary actions menu (which hosts Delete) is absent when empty.
      expect(
        screen.queryByRole("button", { name: /more actions/i })
      ).not.toBeInTheDocument();
    });

    it("renders no Edit or Delete for a caller who can only read it (#689)", () => {
      const cd = makeColumnDefinition({
        capabilities: { read: true, write: false, delete: false },
      });
      currentGetQuery = {
        data: { columnDefinition: cd },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;

      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(screen.queryByRole("button", { name: /^edit$/i })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /more actions/i })
      ).not.toBeInTheDocument();
    });

    it("keeps Edit enabled and renders the Delete menu for custom column definitions", () => {
      const cd = makeColumnDefinition({ system: false });
      currentGetQuery = {
        data: { columnDefinition: cd },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;

      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      const edit = screen.getByRole("button", { name: /edit/i });
      expect(edit).not.toBeDisabled();

      const moreActions = screen.getByRole("button", { name: /more actions/i });
      expect(moreActions).toBeInTheDocument();
    });
  });

  describe("Create Field Mapping", () => {
    beforeEach(() => {
      const cd = makeColumnDefinition({ label: "First Name" });
      currentGetQuery = {
        data: { columnDefinition: cd },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;
      currentFieldMappingListQuery = {
        data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<ListQuery>;
    });

    it("should display Create button in the Field Mappings section", () => {
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
      expect(
        screen.getByRole("button", { name: /Create/ })
      ).toBeInTheDocument();
    });

    it("should open create dialog when Create button is clicked", () => {
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
      fireEvent.click(screen.getByRole("button", { name: /Create/ }));
      expect(screen.getByText("New Field Mapping")).toBeInTheDocument();
    });

    it("should show locked column definition label in create dialog", () => {
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
      fireEvent.click(screen.getByRole("button", { name: /Create/ }));
      const cdField = screen.getByDisplayValue("First Name");
      expect(cdField).toBeDisabled();
    });
  });

  describe("Write capability gating for field mappings", () => {
    const setupWithCapability = (
      enabledCapabilityFlags: { write?: boolean } | null,
      capabilities = { read: true, write: true, delete: true }
    ) => {
      const cd = makeColumnDefinition();
      const fm = {
        ...makeFieldMapping({
          id: "fm-1",
          sourceField: "email",
          connectorEntityId: "ce-1",
        }),
        capabilities,
        connectorEntity: {
          id: "ce-1",
          organizationId: "org-1",
          connectorInstanceId: "inst-1",
          key: "contacts",
          label: "Contacts",
          created: Date.now(),
          createdBy: "system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
          connectorInstance: { id: "inst-1", enabledCapabilityFlags },
        },
      };

      currentGetQuery = {
        data: { columnDefinition: cd },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;

      currentFieldMappingListQuery = {
        data: { fieldMappings: [fm], total: 1, limit: 10, offset: 0 },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<ListQuery>;
    };

    it("disables field mapping edit/delete, naming why, when the connector's writes are off", () => {
      setupWithCapability({ write: false });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      for (const label of [/^Edit mapping /, /^Delete mapping /]) {
        expect(screen.getByLabelText(label)).toHaveAttribute(
          "aria-disabled",
          "true"
        );
      }
    });

    const runningJob = (lockScopes: string[]) => ({
      id: "job-1",
      type: "revalidation",
      status: "active",
      startedAt: Date.now(),
      created: Date.now(),
      lockScopes,
    });

    it("#769: a job on an entity that maps it disables the page's and the rows' actions, naming it", () => {
      setupWithCapability({ write: true });
      // Summaries here carry no scopes: a reader learns no other entity ids.
      currentRunningJobs = [runningJob([])];
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      for (const label of [/^Edit mapping /, /^Delete mapping /]) {
        expect(screen.getByLabelText(label)).toHaveAttribute(
          "aria-disabled",
          "true"
        );
      }
      expect(screen.getByText("Revalidation is running")).toBeInTheDocument();
    });

    // #794: the mapping's entity opens through a link, in a named table.
    it("names the field mappings table and links each mapping's entity", () => {
      setupWithCapability({ write: true });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
      screen.getByRole("table", { name: "Field mappings" });
      expect(screen.getByRole("link", { name: "Contacts" })).toHaveAttribute(
        "href",
        "/entities/ce-1"
      );
    });

    // #794: each row action names the mapping it acts on.
    it("names each mapping action by its source field and entity", () => {
      setupWithCapability({ write: true });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);
      expect(
        screen.getByRole("button", { name: "Edit mapping email in Contacts" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Delete mapping email in Contacts" })
      ).toBeInTheDocument();
    });

    it("shows field mapping edit/delete buttons when write is enabled", () => {
      setupWithCapability({ write: true });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(screen.getByLabelText(/^Edit mapping /)).not.toHaveAttribute(
        "aria-disabled"
      );
      expect(screen.getByLabelText(/^Delete mapping /)).toBeInTheDocument();
    });

    it("hides field mapping edit/delete the caller can't perform on the row (#689)", () => {
      setupWithCapability(
        { write: true },
        { read: true, write: false, delete: false }
      );
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(screen.queryByLabelText(/^Edit mapping /)).not.toBeInTheDocument();
      expect(
        screen.queryByLabelText(/^Delete mapping /)
      ).not.toBeInTheDocument();
    });

    // #829: Create needs some entity the caller can write; with none it's
    // disabled with a grant hint rather than opening an empty picker.
    it("offers the field mapping Create when the caller can write an entity", () => {
      currentResourcePermissions = {};
      currentWritableEntities = 1;
      setupWithCapability({ write: true });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(
        screen.getByRole("button", { name: /^Create$/ })
      ).not.toHaveAttribute("aria-disabled", "true");
    });

    it("disables Create with a grant hint when the caller can write no entity", () => {
      currentWritableEntities = 0;
      setupWithCapability({ write: true });
      render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

      expect(screen.getByRole("button", { name: /^Create$/ })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      currentWritableEntities = 1;
    });
  });

  // #829: a mapping is part of its entity, so the create dialog's entity
  // picker asks the server for writable entities only. The ref-key picker
  // only references an entity, so it lists every readable one.
  it("asks the server for writable entities in the mapping dialog's picker", () => {
    connectorEntitySearchOptions.length = 0;
    currentGetQuery = {
      data: { columnDefinition: makeColumnDefinition() },
      isLoading: false,
      isError: false,
      isSuccess: true,
      error: null,
    } as unknown as Partial<GetQuery>;
    currentFieldMappingListQuery = {
      data: { fieldMappings: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;
    render(<ColumnDefinitionDetailView columnDefinitionId="cd-1" />);

    type Opts = {
      mapItem?: unknown;
      defaultParams?: Record<string, string>;
    };
    const opts = connectorEntitySearchOptions as Array<Opts | undefined>;
    const picker = opts.find((o) => o?.defaultParams);
    expect(picker?.defaultParams).toEqual({ capability: "write" });
    const refKey = opts.find((o) => o?.mapItem);
    expect(refKey?.defaultParams).toBeUndefined();
  });
});
