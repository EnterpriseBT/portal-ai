import React, { Suspense, useContext, useState } from "react";

import {
  getRuntimeConfig,
  resolveOidcSettings,
} from "../utils/runtime-config.util";

// #1131: each vendor SDK lives in its own session provider, loaded only when
// the runtime config selects it, so the initial load carries neither and a
// session downloads only its own. lint:web-bundle and auth-consumers' grep
// guard hold it.
const Auth0Session = React.lazy(() => import("./Auth0Session.provider"));
const OidcSession = React.lazy(() => import("./OidcSession.provider"));

/**
 * Post-login `returnTo` bridge (#585), Auth0 path. On login we seed Auth0
 * `appState.returnTo` from the PRE key `Authorized` stashed; on the redirect
 * back, the callback hands it to `onLoginReturn`, which the app wires to the
 * router (#884). The session reports loading until that navigation lands:
 * routes are code-split, so it is async, and until it completes the page
 * Auth0 landed on (the dashboard at "/") must not mount and fire its
 * self-provisioning requests. Replacing the location also drops the
 * callback's `?code=&state=`. Auth0-only, as #585 always was; residency OIDC
 * login is IdP-hosted and out of #585's scope.
 */
const safeReturnTo = (returnTo?: string): string =>
  // Only an in-app path; never a protocol-relative //host.
  returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")
    ? returnTo
    : "/";

/** Outside the app (tests, a provider rendered alone): replace the URL. */
const replaceLocation = (href: string): void =>
  window.history.replaceState({}, document.title, href);

/** Where a completed login goes; a promise keeps the session loading until it
 *  settles. */
export type LoginReturn = (href: string) => void | Promise<unknown>;

/**
 * Config-driven web auth (#607).
 *
 * One `useAuth()` seam normalizes whichever identity provider the runtime
 * config selects — Auth0 for SaaS, a generic OIDC client for residency (slice
 * 3) — so no consumer imports a vendor auth SDK. Each provider gets a *bridge*
 * that calls its own vendor hook and publishes a normalized value into
 * `AuthContext`; only one bridge mounts per deploy, so rules-of-hooks hold.
 */

/** The subset of an IdP profile the app reads. Both Auth0's `User` and an
 *  OIDC `user.profile` are structurally assignable to this. */
export interface AuthUser {
  name?: string;
  email?: string;
  picture?: string;
  sub?: string;
  [key: string]: unknown;
}

export interface AuthSession {
  user?: AuthUser;
  isAuthenticated: boolean;
  isLoading: boolean;
  error?: Error;
}

export interface AuthLogin {
  /** SaaS: Google-pinned. Residency: the customer IdP's own login. */
  withGoogle: () => void;
  /** The guarded dev/E2E sign-in affordance (#304); Auth0 Universal Login. */
  withUniversal: () => void;
  /** #489: Auth0 login pinned to the build's QA connection. No-op when the
   *  build names none, and under residency OIDC. */
  withQaConnection: () => void;
  /** #916: "Sign in with SSO". Auth0 login pinned to an enterprise
   *  connection, with the work email as `login_hint`. No-op under residency
   *  OIDC, which shows no SSO entry. */
  withEnterpriseConnection: (connection: string, loginHint: string) => void;
}

export interface NormalizedAuth {
  session: AuthSession;
  /** Access token for the API, audience baked in; renews as needed. */
  getToken: () => Promise<string>;
  login: AuthLogin;
  logout: () => void;
}

export const AuthContext = React.createContext<NormalizedAuth | null>(null);

/** Read the normalized auth; throws if used outside an `AuthProvider`. */
export const useAuth = (): NormalizedAuth => {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return value;
};

/** The QA login's authorization params, or null when no connection is set (#489). */
export const qaAuthorizationParams = (
  connection: string,
  origin: string
): { connection: string; redirect_uri: string } | null =>
  connection ? { connection, redirect_uri: origin } : null;

/**
 * Selects the auth provider at runtime from `window.__RUNTIME_CONFIG__` (#566):
 * Auth0 (SaaS) or a generic OIDC client (residency). A residency build with
 * incomplete OIDC config **fails closed** (`resolveOidcSettings` throws) rather
 * than silently running against our Auth0 tenant or anonymous.
 */
export interface AuthProviderProps {
  children: React.ReactNode;
  /** #884: where a completed Auth0 login goes; the app passes the router's
   *  navigate, and the session stays loading until it lands. */
  onLoginReturn?: LoginReturn;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({
  children,
  onLoginReturn = replaceLocation,
}) => {
  const cfg = getRuntimeConfig();
  const [returning, setReturning] = useState(false);
  const onRedirectCallback = (appState?: { returnTo?: string }): void => {
    setReturning(true);
    void Promise.resolve(onLoginReturn(safeReturnTo(appState?.returnTo)))
      .catch(() => undefined)
      .finally(() => setReturning(false));
  };

  // Nothing renders until the session provider arrives, as during Auth0's
  // own loading phase.
  if (cfg.authProvider === "auth0") {
    return (
      <Suspense fallback={null}>
        <Auth0Session
          returning={returning}
          onRedirectCallback={onRedirectCallback}
        >
          {children}
        </Auth0Session>
      </Suspense>
    );
  }

  // Residency: a config-driven generic OIDC client. `resolveOidcSettings`
  // throws on a blank field (fail-closed) before anything loads.
  const settings = resolveOidcSettings(cfg);
  return (
    <Suspense fallback={null}>
      <OidcSession settings={settings}>{children}</OidcSession>
    </Suspense>
  );
};
