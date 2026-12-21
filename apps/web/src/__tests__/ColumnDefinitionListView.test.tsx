import { jest } from "@jest/globals";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ColumnDefinitionListResponsePayload } from "@portalai/core/contracts";
import type { ColumnDefinition } from "@portalai/core/models";
import type { ApiError } from "../utils";

type ListQuery = UseQueryResult<ColumnDefinitionListResponsePayload, ApiError>;

let currentListQuery: Partial<ListQuery> = {};

const noopMutation = { mutate: jest.fn(), isPending: false, error: null };
const noopQuery = {
  data: undefined,
  isLoading: false,
  isError: false,
  isSuccess: false,
  error: null,
};

// #689: the caller's type-level permissions (Create is gated on them).
let currentResourcePermissions: Record<string, Record<string, boolean>> = {};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    organizations: {
      current: () => ({
        data: { resourcePermissions: currentResourcePermissions },
      }),
      usage: () => noopQuery,
    },
    columnDefinitions: {
      list: () => currentListQuery,
      create: () => noopMutation,
      delete: () => noopMutation,
      impact: () => noopQuery,
    },
  },
  queryKeys: {
    columnDefinitions: { root: ["columnDefinitions"] },
  },
  toServerError: () => null,
}));

const { render, screen, fireEvent } = await import("./test-utils");
const { ColumnDefinitionListView } =
  await import("../views/ColumnDefinitionList.view");
const { expectEmptyListHelp, expectFilteredEmptyKeepsNoResults } =
  await import("./empty-list-help.assert");

type Capabilities = { read: boolean; write: boolean; delete: boolean };

// List rows carry the caller's `capabilities` (#688).
const makeColumnDefinition = (
  overrides: Partial<ColumnDefinition> = {}
): ColumnDefinition & { capabilities: Capabilities } => ({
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

describe("ColumnDefinitionListView", () => {
  beforeEach(() => {
    currentListQuery = {};
    currentResourcePermissions = {
      column_definition: { read: true, write: true, create: true },
    };
  });

  it("should display loading state", () => {
    currentListQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("should display column definition cards with mock data", () => {
    const cd1 = makeColumnDefinition({
      id: "cd-1",
      label: "First Name",
      key: "first_name",
    });
    const cd2 = makeColumnDefinition({
      id: "cd-2",
      label: "Email",
      key: "email",
      type: "string",
    });

    currentListQuery = {
      data: { columnDefinitions: [cd1, cd2], total: 2, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByText("First Name")).toBeInTheDocument();
    expect(screen.getByText("Email")).toBeInTheDocument();
  });

  it("should display empty state when no results", async () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByText("No column definitions found")).toBeInTheDocument();
    expectEmptyListHelp("columnDefinitions");
    // #1059: a search that matches nothing keeps "No results".
    await expectFilteredEmptyKeepsNoResults("columnDefinitions");
  });

  it("should display error state", () => {
    currentListQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("Network error") as unknown as ApiError,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByText(/Network error/)).toBeInTheDocument();
  });

  it("should render filter button for type filter", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByRole("button", { name: /Filter/ })).toBeInTheDocument();
  });

  it("should render sort button", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByRole("button", { name: /Sort/ })).toBeInTheDocument();
  });

  it("should display sort options when sort button is clicked", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    fireEvent.click(screen.getByRole("button", { name: /Sort/ }));
    expect(screen.getByText("Key")).toBeInTheDocument();
    expect(screen.getByText("Label")).toBeInTheDocument();
    expect(screen.getByText("Type")).toBeInTheDocument();
    expect(screen.getByText("Created")).toBeInTheDocument();
  });

  it("should render breadcrumbs with Dashboard link", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    const breadcrumbNav = screen.getByRole("navigation", {
      name: "breadcrumb",
    });
    expect(breadcrumbNav).toBeInTheDocument();
    // "Column Definitions" appears in both breadcrumb and heading
    expect(screen.getAllByText("Column Definitions")).toHaveLength(2);
  });

  it("should render 'Create Column Definition' button", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    expect(
      screen.getByRole("button", { name: /Create Column Definition/ })
    ).toBeInTheDocument();
  });

  it("should open create dialog when button is clicked", () => {
    currentListQuery = {
      data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<ColumnDefinitionListView />);
    fireEvent.click(
      screen.getByRole("button", { name: /Create Column Definition/ })
    );
    expect(screen.getByText("New Column Definition")).toBeInTheDocument();
  });

  // #689: Create is the page's primary action.
  describe("Create gate", () => {
    beforeEach(() => {
      currentListQuery = {
        data: { columnDefinitions: [], total: 0, limit: 10, offset: 0 },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<ListQuery>;
    });

    // #708 (spec case 18): an owned-only grant makes the any-grant `write`
    // true, but the create route is owner/admin only.
    it("is disabled with a grant hint for a caller who reads but can't create", async () => {
      currentResourcePermissions = {
        column_definition: { read: true, write: true, create: false },
      };
      render(<ColumnDefinitionListView />);
      const create = screen.getByRole("button", {
        name: /Create Column Definition/,
      });
      expect(create).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(create);
      expect(screen.queryByText("New Column Definition")).toBeNull();
      fireEvent.mouseOver(create);
      expect(
        await screen.findByText("Ask for access to create column definitions")
      ).toBeInTheDocument();
    });

    it("is hidden for a caller who can't read column definitions", () => {
      currentResourcePermissions = {};
      render(<ColumnDefinitionListView />);
      expect(
        screen.queryByRole("button", { name: /Create Column Definition/ })
      ).toBeNull();
    });
  });
});
