import { jest } from "@jest/globals";
import type { UseQueryResult } from "@tanstack/react-query";
import type { PortalResultsListPayload } from "../api/portal-results.api";
import type { ApiError } from "../utils";
import type { ToastApi } from "../utils/toast.context";

type ListQuery = UseQueryResult<PortalResultsListPayload, ApiError>;
type PortalResult = PortalResultsListPayload["portalResults"][number];

let currentListQuery: Partial<ListQuery> = {};
const mockRemove = jest.fn<(vars: { id: string }) => Promise<unknown>>();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    // #1070: the list's Tags filter.
    entityTags: {
      search: () => ({ onSearch: async () => [], labelMap: {} }),
    },
    // #1072: the favorite star renders in this view's header or rows.
    favorites: {
      set: () => ({ mutate: () => undefined, isPending: false }),
      unset: () => ({ mutate: () => undefined, isPending: false }),
    },
    tagAssignments: {
      list: () => ({ data: { tags: [] }, isLoading: false, isError: false }),
      assign: () => ({ mutate: () => undefined }),
      unassign: () => ({ mutate: () => undefined }),
    },
    portalResults: {
      list: () => currentListQuery,
      // #312 (closes the UNPIN_SDK_BYPASS remainder): unpin routes through
      // the SDK here too.
      remove: () => ({ mutateAsync: mockRemove, isPending: false }),
    },
  },
  queryKeys: {
    portalResults: {
      root: ["portalResults"],
      list: () => ["portalResults", "list"],
    },
  },
}));

const { render, screen, fireEvent, waitFor } = await import("./test-utils");
const { QueryClient } = await import("@tanstack/react-query");
const { ToastContext } = await import("../utils/toast.context");
const { PinnedResultsListView } =
  await import("../views/PinnedResultsListView.view");
const { expectEmptyListHelp, expectFilteredEmptyKeepsNoResults } =
  await import("./empty-list-help.assert");

const mockToast = {
  success: jest.fn<ToastApi["success"]>(),
  info: jest.fn<ToastApi["info"]>(),
  warning: jest.fn<ToastApi["warning"]>(),
  error: jest.fn<ToastApi["error"]>(),
  show: jest.fn<ToastApi["show"]>(),
  dismiss: jest.fn<ToastApi["dismiss"]>(),
  dismissAll: jest.fn<ToastApi["dismissAll"]>(),
};

const makePinnedResult = (
  overrides: Partial<PortalResult> = {}
): PortalResult => ({
  id: "result-1",
  organizationId: "org-1",
  stationId: "station-1",
  curatedViewId: null,
  connectorEntityId: null,
  portalId: "portal-1",
  messageId: null,
  blockIndex: null,
  name: "Revenue Summary",
  type: "text",
  content: { text: "Total revenue: $1.2M" },
  created: Date.now() - 3600000,
  createdBy: "user-1",
  definerPrincipalType: "user",
  definerPrincipalId: "user-1",
  definer: { id: "user-1", displayName: "Test User" },
  mode: "user",
  viewerIsDefiner: true,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: {
    read: true,
    write: true,
    delete: true,
    share: true,
    publish: true,
  },
  ...overrides,
});

describe("PinnedResultsListView", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentListQuery = {};
    mockRemove.mockReset().mockResolvedValue(undefined);
  });

  // ── #312: unpin through the SDK ────────────────────────────────────

  const renderWithResult = () => {
    currentListQuery = {
      data: {
        portalResults: [makePinnedResult({ id: "r-1", name: "Revenue" })],
        total: 1,
        limit: 20,
        offset: 0,
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;
    const queryClient = new QueryClient();
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    render(
      <ToastContext.Provider value={mockToast}>
        <PinnedResultsListView />
      </ToastContext.Provider>,
      { queryClient }
    );
    return { invalidateSpy };
  };

  it("routes unpin through the SDK mutation and invalidates the root", async () => {
    const { invalidateSpy } = renderWithResult();

    fireEvent.click(screen.getByRole("button", { name: "Unpin" }));

    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "r-1" }));
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["portalResults"],
      })
    );
  });

  it("raises an error toast when the unpin fails", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    const { invalidateSpy } = renderWithResult();

    fireEvent.click(screen.getByRole("button", { name: "Unpin" }));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockToast.error.mock.calls[0][0]).toMatch(/could not remove/i);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("should display the Pinned Results heading", () => {
    currentListQuery = {
      data: { portalResults: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(
      screen.getByRole("heading", { name: "Pinned Results" })
    ).toBeInTheDocument();
  });

  it("should display empty results when no pinned results exist", async () => {
    currentListQuery = {
      data: { portalResults: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(screen.getByText("No pinned results")).toBeInTheDocument();
    expectEmptyListHelp("pinnedResults");
    // #1059: a search that matches nothing keeps "No results".
    await expectFilteredEmptyKeepsNoResults("pinnedResults");
  });

  it("should display pinned result cards when results exist", () => {
    const result1 = makePinnedResult({ id: "r-1", name: "Revenue Summary" });
    const result2 = makePinnedResult({
      id: "r-2",
      name: "Sales Table",
      type: "data-table",
    });

    currentListQuery = {
      data: {
        portalResults: [result1, result2],
        total: 2,
        limit: 20,
        offset: 0,
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(screen.getByText("Revenue Summary")).toBeInTheDocument();
    expect(screen.getByText("Sales Table")).toBeInTheDocument();
  });

  it("should show loading state", () => {
    currentListQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("should render breadcrumbs with Dashboard link", () => {
    currentListQuery = {
      data: { portalResults: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    // "Pinned Results" appears in both breadcrumb and heading
    expect(screen.getAllByText("Pinned Results").length).toBeGreaterThanOrEqual(
      2
    );
  });
});

describe("PinnedResultsListView favorites (#1072)", () => {
  it("stars each pin and offers the Favorites toggle", () => {
    currentListQuery = {
      data: {
        portalResults: [
          {
            ...makePinnedResult({ id: "r-1", name: "Revenue" }),
            isFavorite: true,
          },
          makePinnedResult({ id: "r-2", name: "Churn" }),
        ],
        total: 2,
        limit: 20,
        offset: 0,
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    expect(
      screen.getByRole("button", { name: "Favorite Revenue" })
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Favorite Churn" })
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Favorites" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("explains favorites when the Favorites toggle finds nothing", async () => {
    currentListQuery = {
      data: { portalResults: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<PinnedResultsListView />);
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    await waitFor(() =>
      expect(screen.getByText("No favorites yet")).toBeInTheDocument()
    );
    expect(
      screen.getByText(
        "Star a pinned result to keep it here. Only you see your favorites."
      )
    ).toBeInTheDocument();
  });
});
