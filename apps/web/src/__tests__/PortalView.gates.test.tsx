/**
 * #690: the portal page renders Rename and Delete from the portal's own
 * `capabilities`, and records `lastOpened` only when the caller may write it.
 */
import { jest } from "@jest/globals";

const mockPortalsGet = jest.fn();
const mockTouchMutateAsync =
  jest.fn<(vars: { lastOpened: number }) => Promise<unknown>>();
const mutation = () => ({ mutate: jest.fn(), isPending: false, error: null });
const loading = () => ({
  data: undefined,
  isLoading: true,
  isError: false,
  isSuccess: false,
  error: null,
});

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    portals: {
      get: mockPortalsGet,
      rename: mutation,
      remove: mutation,
      touch: () => ({
        mutate: jest.fn(),
        mutateAsync: mockTouchMutateAsync,
        isPending: false,
      }),
    },
    stations: { get: loading },
    organizations: { usage: loading },
    toolpacks: { list: loading },
  },
  queryKeys: {
    portals: { root: ["portals"] },
    portalResults: { root: ["pr"] },
    stations: { root: ["stations"] },
  },
}));

jest.unstable_mockModule("../components/PortalSession.component", () => ({
  PortalSession: () => <div data-testid="portal-session" />,
}));

const { render, screen, waitFor } = await import("./test-utils");
const { QueryClient } = await import("@tanstack/react-query");
const { PortalView } = await import("../views/Portal.view");
const { ApiError } = await import("../utils/api.util");

const portalResult = (capabilities: {
  read: boolean;
  write: boolean;
  delete: boolean;
}) => ({
  data: {
    portal: {
      id: "portal-1",
      organizationId: "org-1",
      stationId: "station-1",
      name: "Sales Analysis",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      lastOpened: null,
      capabilities,
    },
    messages: [],
  },
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
});

beforeEach(() => {
  mockPortalsGet.mockReset();
  mockTouchMutateAsync.mockReset();
  mockTouchMutateAsync.mockResolvedValue({ portal: { id: "portal-1" } });
});

describe("PortalView gates (#690)", () => {
  it("shows Rename and Delete, and records lastOpened, with write and delete", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    render(<PortalView portalId="portal-1" />);
    expect(
      await screen.findByRole("button", { name: /Rename/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "More actions" })
    ).toBeInTheDocument();
    expect(mockTouchMutateAsync).toHaveBeenCalledTimes(1);
  });

  // #783: the effect reads the touch's promise, so the portals list is
  // refreshed even when a StrictMode double run joins the first call.
  it("refreshes the portals list once the touch resolves", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    render(<PortalView portalId="portal-1" />, { queryClient });
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["portals"] })
    );
  });

  // #1080: the dashboard's favorite station cards read the caller's last
  // portal, so opening one refreshes the station lists too.
  it("refreshes the station lists once the touch resolves", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    render(<PortalView portalId="portal-1" />, { queryClient });
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["stations", "list"] })
      )
    );
    // Only lists that carry the last portal: the Stations page and the
    // launcher's favorites show nothing the visit changed.
    const call = invalidate.mock.calls.find(
      ([arg]) => JSON.stringify(arg?.queryKey) === '["stations","list"]'
    )!;
    const { predicate } = call[0] as unknown as {
      predicate: (q: { queryKey: unknown[] }) => boolean;
    };
    const matches = (params: unknown) =>
      predicate({ queryKey: ["stations", "list", params] });
    expect(matches({ favorite: "true", include: "lastPortal" })).toBe(true);
    expect(matches({ include: "tags,lastPortal" })).toBe(true);
    expect(matches({ favorite: "true", limit: 20 })).toBe(false);
    expect(matches({ include: "tags" })).toBe(false);
    expect(matches(undefined)).toBe(false);
  });

  // #783: StrictMode re-runs the effect with its refs intact; so does a
  // dependency flip. Re-running it later (clock moved on) must reuse the
  // visit's timestamp, so the single-flight guard can join the calls
  // (emulated by a shared promise), and refresh the list once per request.
  it("re-running the touch effect reuses the visit's timestamp and refreshes once", async () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    const shared = Promise.resolve({ portal: { id: "portal-1" } });
    mockTouchMutateAsync.mockReturnValue(shared);
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const { rerender } = render(<PortalView portalId="portal-1" />, {
      queryClient,
    });
    await waitFor(() => expect(mockTouchMutateAsync).toHaveBeenCalledTimes(1));

    now.mockReturnValue(2_000);
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: false, delete: true })
    );
    rerender(<PortalView portalId="portal-1" />);
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    rerender(<PortalView portalId="portal-1" />);
    await waitFor(() => expect(mockTouchMutateAsync).toHaveBeenCalledTimes(2));
    await shared;
    await new Promise((r) => setTimeout(r, 0));

    expect(
      mockTouchMutateAsync.mock.calls.map(([vars]) => vars.lastOpened)
    ).toEqual([1_000, 1_000]);
    expect(
      invalidate.mock.calls.filter(
        ([arg]) =>
          JSON.stringify(arg) === JSON.stringify({ queryKey: ["portals"] })
      )
    ).toHaveLength(1);
    now.mockRestore();
  });

  it("a read-only caller sees no Rename or Delete, and nothing is written", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: false, delete: false })
    );
    render(<PortalView portalId="portal-1" />);
    expect(await screen.findByText("Sales Analysis")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Rename/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(mockTouchMutateAsync).not.toHaveBeenCalled();
  });

  it("doesn't record lastOpened before the capabilities are known", () => {
    mockPortalsGet.mockReturnValue(loading());
    render(<PortalView portalId="portal-1" />);
    expect(mockTouchMutateAsync).not.toHaveBeenCalled();
  });
});

// #971: the chat mounts only for a portal that exists and is readable. A
// deleted or unreadable portal (404) shows its not-found state and no composer,
// while a transient refetch error keeps the cached portal's live chat.
const notFound = () =>
  new ApiError("Portal not found", "PORTAL_NOT_FOUND", 404);

describe("PortalView session mount (#971)", () => {
  it("renders no session when the portal isn't found", async () => {
    mockPortalsGet.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: notFound(),
    });
    render(<PortalView portalId="portal-1" />);
    expect(await screen.findByText(/Portal not found/)).toBeInTheDocument();
    expect(screen.queryByTestId("portal-session")).toBeNull();
    // The page is full-screen, so the not-found state carries its own exit.
    expect(screen.getByRole("button", { name: "Go Home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go Back" })).toBeInTheDocument();
  });

  it("gives a portal that failed to load a way out too", async () => {
    mockPortalsGet.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new ApiError("Internal server error", "PORTAL_FETCH_FAILED", 500),
    });
    render(<PortalView portalId="portal-1" />);
    expect(
      await screen.findByText("Couldn't load this portal")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go Home" })).toBeInTheDocument();
    expect(screen.queryByTestId("portal-session")).toBeNull();
  });

  it("renders no session while the portal is loading", () => {
    mockPortalsGet.mockReturnValue(loading());
    render(<PortalView portalId="portal-1" />);
    expect(screen.queryByTestId("portal-session")).toBeNull();
  });

  it("renders the session once the portal loads", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    render(<PortalView portalId="portal-1" />);
    expect(await screen.findByTestId("portal-session")).toBeInTheDocument();
  });

  it("keeps the session through a refetch that fails transiently", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    const { rerender } = render(<PortalView portalId="portal-1" />);
    expect(await screen.findByTestId("portal-session")).toBeInTheDocument();

    mockPortalsGet.mockReturnValue({
      ...portalResult({ read: true, write: true, delete: true }),
      isError: true,
      isSuccess: false,
      error: new ApiError("Too many requests", "API_RATE_LIMITED", 429),
    });
    rerender(<PortalView portalId="portal-1" />);
    expect(screen.getByTestId("portal-session")).toBeInTheDocument();
    // The header keeps the cached portal rather than an error page.
    expect(screen.getByText("Sales Analysis")).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load this portal")).toBeNull();
  });

  it("removes the session when a refetch finds the portal gone", async () => {
    mockPortalsGet.mockReturnValue(
      portalResult({ read: true, write: true, delete: true })
    );
    const { rerender } = render(<PortalView portalId="portal-1" />);
    expect(await screen.findByTestId("portal-session")).toBeInTheDocument();

    mockPortalsGet.mockReturnValue({
      ...portalResult({ read: true, write: true, delete: true }),
      isError: true,
      isSuccess: false,
      error: notFound(),
    });
    rerender(<PortalView portalId="portal-1" />);
    expect(screen.queryByTestId("portal-session")).toBeNull();
  });
});

describe("PortalView page title (#797 smoke)", () => {
  it("keeps an h1 while the portal loads", () => {
    mockPortalsGet.mockReturnValue(loading());
    render(<PortalView portalId="portal-1" />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Portal" })
    ).toBeInTheDocument();
  });
});
