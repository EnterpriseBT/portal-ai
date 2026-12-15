import { jest } from "@jest/globals";

// #1296: while auth loads (or fails), `Authorized` shows a PublicLayout
// spinner on any authorized route. The update banner stays off it, as it
// does on the sign-in page.

const mockSession =
  jest.fn<
    () => { isLoading: boolean; isAuthenticated: boolean; error?: Error }
  >();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { auth: { session: mockSession } },
}));

jest.unstable_mockModule("../utils/app-version.util", () => ({
  useAppVersion: () => ({
    updateAvailable: true,
    latestRelease: "9.9.9",
    dismiss: () => {},
  }),
}));

const { render, screen } = await import("@testing-library/react");
const {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} = await import("@tanstack/react-router");
const { ThemeProvider } = await import("@portalai/core/ui");
const { Authorized } = await import("../components/Authorized.component");
const { UpdateNoticeProvider, useUpdateNotice } =
  await import("../utils/update-notice.context");

const OpenProbe = () => (
  <span data-testid="open">{String(useUpdateNotice().open)}</span>
);

function renderAuthorizedPage() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/entities",
    component: () => (
      <Authorized>
        <div>entities page</div>
      </Authorized>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/entities"] }),
  });
  return render(
    <ThemeProvider defaultTheme="brand">
      <UpdateNoticeProvider>
        <RouterProvider router={router} />
        <OpenProbe />
      </UpdateNoticeProvider>
    </ThemeProvider>
  );
}

describe("Authorized — update notice (#1296)", () => {
  it("holds the notice back while auth is loading", async () => {
    mockSession.mockReturnValue({ isLoading: true, isAuthenticated: false });
    renderAuthorizedPage();

    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByTestId("open")).toHaveTextContent("false");
  });

  it("shows the notice once the user is in the app", async () => {
    mockSession.mockReturnValue({ isLoading: false, isAuthenticated: true });
    renderAuthorizedPage();

    expect(await screen.findByText("entities page")).toBeInTheDocument();
    expect(screen.getByTestId("open")).toHaveTextContent("true");
  });
});
