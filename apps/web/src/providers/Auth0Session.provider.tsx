import React, { useCallback, useMemo } from "react";
import { Auth0Provider, useAuth0 } from "@auth0/auth0-react";

import { resolveAuth0Settings } from "../utils/runtime-config.util";
import {
  PRE_LOGIN_RETURN_TO_KEY,
  takeReturnTo,
} from "../utils/post-login-return-to.util";
import { AuthContext, qaAuthorizationParams } from "./Auth.provider";

import type { NormalizedAuth } from "./Auth.provider";

/**
 * The Auth0 session (SaaS, #607). `AuthProvider` loads this module lazily
 * (#1131), so `@auth0/auth0-react` stays out of the initial load and out of a
 * residency session entirely. The post-login `returnTo` bridge (#585) is
 * Auth0-only.
 */

const openUrl = (url: string): void => window.location.replace(url);

const auth0ReturnToAppState = (): { returnTo?: string } => {
  const returnTo = takeReturnTo(PRE_LOGIN_RETURN_TO_KEY);
  return returnTo ? { returnTo } : {};
};

/** Bridges `@auth0/auth0-react` into the normalized `AuthContext` (SaaS). */
const Auth0AuthBridge: React.FC<{
  children: React.ReactNode;
  /** #884: a post-login navigation is still in flight. */
  returning: boolean;
}> = ({ children, returning }) => {
  const {
    user,
    isAuthenticated,
    isLoading,
    error,
    getAccessTokenSilently,
    loginWithRedirect,
    logout,
  } = useAuth0();

  const getToken = useCallback(
    () =>
      getAccessTokenSilently({
        authorizationParams: { audience: resolveAuth0Settings().audience },
      }),
    [getAccessTokenSilently]
  );

  const value = useMemo<NormalizedAuth>(
    () => ({
      session: {
        user,
        isAuthenticated,
        isLoading: isLoading || returning,
        error,
      },
      getToken,
      login: {
        withGoogle: () =>
          loginWithRedirect({
            openUrl,
            appState: auth0ReturnToAppState(),
            authorizationParams: {
              connection: "google-oauth2",
              redirect_uri: window.location.origin,
            },
          }),
        withUniversal: () =>
          loginWithRedirect({
            openUrl,
            appState: auth0ReturnToAppState(),
            authorizationParams: { redirect_uri: window.location.origin },
          }),
        withQaConnection: () => {
          const authorizationParams = qaAuthorizationParams(
            resolveAuth0Settings().qaConnection,
            window.location.origin
          );
          if (!authorizationParams) return;
          void loginWithRedirect({
            openUrl,
            appState: auth0ReturnToAppState(),
            authorizationParams,
          });
        },
        withEnterpriseConnection: (connection, loginHint) =>
          void loginWithRedirect({
            openUrl,
            appState: auth0ReturnToAppState(),
            authorizationParams: {
              connection,
              login_hint: loginHint,
              redirect_uri: window.location.origin,
            },
          }),
      },
      logout: () =>
        logout({
          logoutParams: { returnTo: window.location.origin },
          openUrl,
        }),
    }),
    [
      user,
      isAuthenticated,
      isLoading,
      returning,
      error,
      getToken,
      loginWithRedirect,
      logout,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export interface Auth0SessionProps {
  children: React.ReactNode;
  /** #884: a post-login navigation is still in flight. */
  returning: boolean;
  onRedirectCallback: (appState?: { returnTo?: string }) => void;
}

const Auth0Session: React.FC<Auth0SessionProps> = ({
  children,
  returning,
  onRedirectCallback,
}) => {
  const settings = resolveAuth0Settings();
  return (
    <Auth0Provider
      domain={settings.domain}
      clientId={settings.clientId}
      authorizationParams={{
        redirect_uri: window.location.origin,
        audience: settings.audience,
      }}
      onRedirectCallback={onRedirectCallback}
      cacheLocation="localstorage"
      useRefreshTokens={true}
    >
      <Auth0AuthBridge returning={returning}>{children}</Auth0AuthBridge>
    </Auth0Provider>
  );
};

export default Auth0Session;
