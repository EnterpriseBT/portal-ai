import React from "react";
/**
 * #649: the container's wiring when a view goes away under the open page.
 * The records query 404s while the view's own query is still cached; the
 * container must refetch the view so the page reads "View not found", not
 * the view's header over an empty table.
 */
import { jest } from "@jest/globals";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

const { ApiError } = await import("../utils/api.util");

const view = {
  id: "cv-1",
  organizationId: "org-1",
  connectorEntityId: "ent-1",
  key: "ne_accounts",
  label: "NE Accounts",
  description: null,
  filter: null,
  fieldMappingIds: ["fm-1"],
  filtered: false,
  capabilities: { read: true, write: true, delete: true, share: true },
  projected: true,
  created: Date.now(),
  createdBy: "u1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

const notFound = () =>
  new ApiError("Curated view not found", "CURATED_VIEW_NOT_FOUND", 404);

// The view's fetch: succeeds first, then 404s once the view is deleted.
const fetchView = jest.fn<() => Promise<unknown>>();
const fetchRecords = jest.fn<() => Promise<unknown>>();

const idle = { data: undefined, isLoading: false, isError: false, error: null };
// #1389: pinning the view, and the page it navigates to.
const navigate = jest.fn();
const pinMutate = jest.fn();
let orgData: unknown = undefined;
const mutation = { mutate: jest.fn(), isPending: false, error: null };

// The SDK's query hooks, over real react-query so invalidation refetches.
const useViewQuery = (id: string) =>
  useQuery({
    queryKey: ["curatedViews", "get", id],
    queryFn: fetchView,
    retry: false,
  });
const useRecordsQuery = (id: string, params: unknown) =>
  useQuery({
    queryKey: ["curatedViews", "records", id, params],
    queryFn: fetchRecords,
    retry: false,
  });

jest.unstable_mockModule("@tanstack/react-router", () => ({
  useParams: () => ({ viewId: "cv-1" }),
  useNavigate: () => navigate,
  // #794: the records table's row links render through RouterLink.
  Link: ({ to, children }: { to: string; children?: React.ReactNode }) =>
    React.createElement("a", { href: to }, children),
}));
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    // #1115: the Tags dialog's picker.
    organizations: {
      current: () => ({ data: orgData }),
      // The create gate reads the plan (useActionGate).
      usage: () => ({ data: undefined }),
    },
    portalResults: {
      pinSource: () => ({ mutate: pinMutate, isPending: false, error: null }),
    },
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
    curatedViews: {
      get: useViewQuery,
      records: useRecordsQuery,
      delete: () => mutation,
      create: () => mutation,
      update: () => mutation,
    },
    connectorEntities: { list: () => idle },
    fieldMappings: { list: () => idle },
    entityRecords: { list: () => idle },
  },
}));

const { render, screen, fireEvent } = await import("@testing-library/react");
const { ThemeProvider } = await import("@portalai/core/ui");
const { CuratedViewDetail } = await import("../views/CuratedViewDetail.view");

const renderPage = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  return render(
    <ThemeProvider defaultTheme="brand">
      <QueryClientProvider client={queryClient}>
        <CuratedViewDetail />
      </QueryClientProvider>
    </ThemeProvider>
  );
};

describe("CuratedViewDetail (container)", () => {
  beforeEach(() => {
    fetchView.mockReset();
    fetchRecords.mockReset();
    navigate.mockReset();
    pinMutate.mockReset();
    orgData = undefined;
  });

  // #1389: Pin creates a pin of the view and opens it.
  it("pins the view, then opens the new pin", async () => {
    orgData = {
      capabilities: {},
      pagePermissions: {},
      resourcePermissions: { pin: { read: true, create: true } },
    };
    fetchView.mockResolvedValue({ curatedView: view });
    fetchRecords.mockReturnValue(new Promise(() => {}));
    renderPage();
    await screen.findAllByText("NE Accounts");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(pinMutate).toHaveBeenCalledTimes(1);
    const [vars, opts] = pinMutate.mock.calls[0] as [
      unknown,
      {
        invalidate: unknown[];
        toast: { error: string };
        onSuccess: (p: { portalResult: { id: string } }) => void;
      },
    ];
    expect(vars).toEqual({ curatedViewId: "cv-1" });
    expect(opts.invalidate).toEqual([["portalResults"]]);
    expect(opts.toast.error).toBe("Couldn't pin this view.");
    opts.onSuccess({ portalResult: { id: "pin-9" } });
    expect(navigate).toHaveBeenCalledWith({
      to: "/portal-results/$portalResultId",
      params: { portalResultId: "pin-9" },
    });
  });

  it("#649: refetches the view when its records 404, and shows View not found", async () => {
    fetchView
      .mockResolvedValueOnce({ curatedView: view })
      .mockRejectedValue(notFound());
    fetchRecords.mockRejectedValue(notFound());

    renderPage();

    expect(await screen.findByText("View not found")).toBeInTheDocument();
    expect(fetchView).toHaveBeenCalledTimes(2);
    expect(screen.queryAllByText("NE Accounts")).toHaveLength(0);
  });

  // #982: the page keeps its one h1 before the view arrives and once it's
  // gone, so a screen reader lands on it and the tab is titled from it.
  it("keeps exactly one h1, View, on View not found", async () => {
    fetchView.mockRejectedValue(notFound());
    fetchRecords.mockRejectedValue(notFound());

    renderPage();

    expect(await screen.findByText("View not found")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { level: 1, name: "View" })
    ).toBeInTheDocument();
  });

  it("keeps exactly one h1, View, while the view loads", () => {
    fetchView.mockReturnValue(new Promise(() => {}));
    fetchRecords.mockReturnValue(new Promise(() => {}));

    renderPage();

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { level: 1, name: "View" })
    ).toBeInTheDocument();
  });

  it("doesn't refetch the view for a records error that isn't a 404", async () => {
    fetchView.mockResolvedValue({ curatedView: view });
    fetchRecords.mockRejectedValue(
      new ApiError("Internal server error", "CURATED_VIEW_FETCH_FAILED", 500)
    );

    renderPage();

    expect((await screen.findAllByText("NE Accounts")).length).toBeGreaterThan(
      0
    );
    // Let the records error land and its effect run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchRecords).toHaveBeenCalled();
    expect(fetchView).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("View not found")).not.toBeInTheDocument();
  });
});
