/**
 * The `useAuth()` seam + Auth0 bridge (#607, slice 2).
 *
 * Mocks the vendor `@auth0/auth0-react` and asserts the bridge maps it onto the
 * normalized `NormalizedAuth` the whole app consumes. The OIDC bridge lands in
 * slice 3; here only the Auth0 (SaaS) path exists.
 */
import { jest } from "@jest/globals";
import React from "react";

const mockGetAccessTokenSilently = jest
  .fn<(opts?: unknown) => Promise<string>>()
  .mockResolvedValue("mock-access-token");
const mockLoginWithRedirect = jest.fn();
const mockLogout = jest.fn();

let mockUseAuth0Value: Record<string, unknown>;

// The props the app passed to Auth0Provider, so a test can drive its
// redirect callback the way auth0-react does after a login round trip.
let mockAuth0Props: {
  onRedirectCallback?: (appState?: { returnTo?: string }) => void;
} = {};

jest.unstable_mockModule("@auth0/auth0-react", () => ({
  Auth0Provider: ({
    children,
    ...props
  }: {
    children: React.ReactNode;
    onRedirectCallback?: (appState?: { returnTo?: string }) => void;
  }) => {
    mockAuth0Props = props;
    return <>{children}</>;
  },
  useAuth0: () => mockUseAuth0Value,
}));

const mockSigninRedirect = jest.fn();
const mockSignoutRedirect = jest.fn();
const mockSigninSilent = jest
  .fn<() => Promise<{ access_token?: string } | null>>()
  .mockResolvedValue(null);

let mockOidcValue: Record<string, unknown>;

jest.unstable_mockModule("react-oidc-context", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useAuth: () => mockOidcValue,
}));

const RESIDENCY_CONFIG = {
  AUTH_PROVIDER: "oidc",
  DEPLOY_MODE: "residency",
  OIDC_ISSUER: "https://id.customer.example",
  OIDC_CLIENT_ID: "portalai-web",
  OIDC_AUDIENCE: "https://api.customer.example",
};

const setRuntimeConfig = (cfg: Record<string, string>) => {
  (
    window as unknown as { __RUNTIME_CONFIG__: Record<string, string> }
  ).__RUNTIME_CONFIG__ = cfg;
};

const { render, screen, fireEvent, waitFor, act } =
  await import("@testing-library/react");
const { AuthProvider, useAuth, qaAuthorizationParams } =
  await import("../providers/Auth.provider");

const Probe: React.FC = () => {
  const auth = useAuth();
  const [token, setToken] = React.useState("");
  return (
    <div>
      <span data-testid="authed">{String(auth.session.isAuthenticated)}</span>
      <span data-testid="loading">{String(auth.session.isLoading)}</span>
      <span data-testid="user">
        {(auth.session.user as { name?: string })?.name ?? ""}
      </span>
      <span data-testid="token">{token}</span>
      <button
        onClick={async () => {
          setToken(await auth.getToken());
        }}
      >
        token
      </button>
      <button onClick={() => auth.login.withGoogle()}>google</button>
      <button onClick={() => auth.login.withUniversal()}>universal</button>
      <button onClick={() => auth.login.withQaConnection()}>qa</button>
      <button onClick={() => auth.logout()}>logout</button>
    </div>
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  mockGetAccessTokenSilently.mockResolvedValue("mock-access-token");
  mockSigninSilent.mockResolvedValue(null);
  mockUseAuth0Value = {
    user: { name: "Ada" },
    isAuthenticated: true,
    isLoading: false,
    error: undefined,
    getAccessTokenSilently: mockGetAccessTokenSilently,
    loginWithRedirect: mockLoginWithRedirect,
    logout: mockLogout,
  };
  mockOidcValue = {
    user: { access_token: "oidc-token", profile: { name: "Rey" } },
    isAuthenticated: true,
    isLoading: false,
    error: undefined,
    signinRedirect: mockSigninRedirect,
    signoutRedirect: mockSignoutRedirect,
    signinSilent: mockSigninSilent,
  };
});

afterEach(() => {
  delete (window as { __RUNTIME_CONFIG__?: unknown }).__RUNTIME_CONFIG__;
});

describe("useAuth() seam — Auth0 bridge (#607)", () => {
  // #1131: neither SDK is in the initial load. The provider renders nothing
  // until the selected session provider's chunk arrives, then its children.
  // First in the file: React.lazy caches a loaded module, so only the first
  // render of the Auth0 session is genuinely pending.
  it("#1131 — children wait for the lazily loaded session provider", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    expect(screen.queryByTestId("authed")).not.toBeInTheDocument();
    expect(await screen.findByTestId("authed")).toHaveTextContent("true");
  });

  it("case 7 — session reflects the mocked useAuth0 values", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    expect(screen.getByTestId("authed")).toHaveTextContent("true");
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("user")).toHaveTextContent("Ada");
  });

  it("case 8 — getToken returns the vendor token with an audience", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    fireEvent.click(screen.getByText("token"));
    await waitFor(() =>
      expect(screen.getByTestId("token")).toHaveTextContent("mock-access-token")
    );
    expect(mockGetAccessTokenSilently).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizationParams: expect.objectContaining({
          audience: expect.any(String),
        }),
      })
    );
  });

  it("case 9 — withGoogle pins the google connection; withUniversal does not", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");

    fireEvent.click(screen.getByText("google"));
    expect(mockLoginWithRedirect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        authorizationParams: expect.objectContaining({
          connection: "google-oauth2",
        }),
      })
    );

    fireEvent.click(screen.getByText("universal"));
    const calls = mockLoginWithRedirect.mock.calls;
    const lastCall = calls[calls.length - 1]?.[0] as {
      authorizationParams?: { connection?: string };
    };
    expect(lastCall.authorizationParams?.connection).toBeUndefined();
  });

  it("#489 — withQaConnection is a no-op when the build names no QA connection", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    fireEvent.click(screen.getByText("qa"));
    expect(mockLoginWithRedirect).not.toHaveBeenCalled();
  });

  it("#489 — the QA login pins the configured connection", () => {
    expect(
      qaAuthorizationParams("qa-users", "https://app.example.test")
    ).toEqual({
      connection: "qa-users",
      redirect_uri: "https://app.example.test",
    });
    expect(qaAuthorizationParams("", "https://app.example.test")).toBeNull();
  });

  // #884: the callback returns the user to where they were headed *before*
  // auth settles, so the page Auth0 landed on (the dashboard) never mounts.
  it("#884 — the redirect callback hands the stashed returnTo to onLoginReturn", async () => {
    const onLoginReturn = jest.fn((_href: string) => {});
    render(
      <AuthProvider onLoginReturn={onLoginReturn}>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    mockAuth0Props.onRedirectCallback?.({
      returnTo: "/invitations/accept?token=t#top",
    });
    expect(onLoginReturn).toHaveBeenCalledWith(
      "/invitations/accept?token=t#top"
    );
  });

  // Code-split routes make the navigation async; until it lands, no route may
  // render signed-in content (the dashboard would self-provision an org).
  it("#884 — the session stays loading until the return navigation lands", async () => {
    let land!: () => void;
    const onLoginReturn = jest.fn(
      (_href: string) => new Promise<void>((resolve) => (land = resolve))
    );
    render(
      <AuthProvider onLoginReturn={onLoginReturn}>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    expect(screen.getByTestId("loading")).toHaveTextContent("false");

    await act(async () => {
      mockAuth0Props.onRedirectCallback?.({ returnTo: "/stations" });
    });
    expect(screen.getByTestId("loading")).toHaveTextContent("true");

    await act(async () => land());
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });

  it("#884 — with no returnTo it still returns to / (dropping ?code=&state=)", async () => {
    const onLoginReturn = jest.fn((_href: string) => {});
    render(
      <AuthProvider onLoginReturn={onLoginReturn}>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    mockAuth0Props.onRedirectCallback?.(undefined);
    mockAuth0Props.onRedirectCallback?.({ returnTo: "//evil.test/x" });
    expect(onLoginReturn.mock.calls).toEqual([["/"], ["/"]]);
  });

  it("case 10 — logout calls the vendor logout with returnTo origin", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");
    fireEvent.click(screen.getByText("logout"));
    expect(mockLogout).toHaveBeenCalledWith(
      expect.objectContaining({
        logoutParams: expect.objectContaining({
          returnTo: window.location.origin,
        }),
      })
    );
  });

  it("case 13 — useAuth outside an AuthProvider throws", () => {
    // Silence React's expected error log for the thrown render.
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(
      "useAuth must be used within an AuthProvider"
    );
    spy.mockRestore();
  });
});

describe("useAuth() seam — OIDC bridge (#607)", () => {
  it("case 11 — session/token map from react-oidc-context; login/logout redirect", async () => {
    setRuntimeConfig(RESIDENCY_CONFIG);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    // #1131: the session provider loads lazily.
    await screen.findByTestId("authed");

    // case 21 — a protected view renders under the OIDC provider without crashing.
    expect(screen.getByTestId("authed")).toHaveTextContent("true");
    expect(screen.getByTestId("user")).toHaveTextContent("Rey");

    fireEvent.click(screen.getByText("token"));
    await waitFor(() =>
      expect(screen.getByTestId("token")).toHaveTextContent("oidc-token")
    );

    fireEvent.click(screen.getByText("google"));
    fireEvent.click(screen.getByText("universal"));
    expect(mockSigninRedirect).toHaveBeenCalledTimes(2);
    // #489: residency never offers the Auth0 QA connection.
    fireEvent.click(screen.getByText("qa"));
    expect(mockSigninRedirect).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText("logout"));
    expect(mockSignoutRedirect).toHaveBeenCalledTimes(1);
  });

  it("case 12 — a blank OIDC field under oidc fails closed (no silent Auth0 fallback)", () => {
    setRuntimeConfig({ ...RESIDENCY_CONFIG, OIDC_ISSUER: "" });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(
        <AuthProvider>
          <Probe />
        </AuthProvider>
      )
    ).toThrow(/OIDC config incomplete/);
    spy.mockRestore();
    // The Auth0 bridge was never mounted.
    expect(mockGetAccessTokenSilently).not.toHaveBeenCalled();
  });
});
