import React, { useCallback, useMemo } from "react";
import {
  AuthProvider as OidcProvider,
  useAuth as useOidcAuth,
} from "react-oidc-context";

import { AuthContext } from "./Auth.provider";

import type { AuthUser, NormalizedAuth } from "./Auth.provider";
import type { resolveOidcSettings } from "../utils/runtime-config.util";

/**
 * The OIDC session (residency, #566/#607). `AuthProvider` loads this module
 * lazily (#1131), so `react-oidc-context` and `oidc-client-ts` stay out of
 * the initial load and out of a SaaS session entirely. `AuthProvider` resolves
 * the settings before loading it, so incomplete config still fails closed.
 */

/** Bridges `react-oidc-context` into the normalized `AuthContext` (residency). */
const OidcAuthBridge: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const oidc = useOidcAuth();

  const getToken = useCallback(async (): Promise<string> => {
    if (oidc.user?.access_token) {
      return oidc.user.access_token;
    }
    // Expired / not yet loaded — renew silently. A failure propagates so the
    // caller routes it through the 401→logout path, matching Auth0.
    const renewed = await oidc.signinSilent();
    if (renewed?.access_token) {
      return renewed.access_token;
    }
    throw new Error("Unable to acquire an access token");
  }, [oidc]);

  const value = useMemo<NormalizedAuth>(
    () => ({
      session: {
        user: oidc.user?.profile as AuthUser | undefined,
        isAuthenticated: oidc.isAuthenticated,
        isLoading: oidc.isLoading,
        error: oidc.error,
      },
      getToken,
      // Residency login is IdP-hosted: both entry points redirect to the
      // customer's issuer (no Google pin, no Auth0 Universal Login).
      login: {
        withGoogle: () => void oidc.signinRedirect(),
        withUniversal: () => void oidc.signinRedirect(),
        withQaConnection: () => {},
        withEnterpriseConnection: () => {},
      },
      logout: () => void oidc.signoutRedirect(),
    }),
    [oidc, getToken]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export interface OidcSessionProps {
  children: React.ReactNode;
  settings: ReturnType<typeof resolveOidcSettings>;
}

// A config-driven generic OIDC client: a PKCE public client (no secret).
const OidcSession: React.FC<OidcSessionProps> = ({ children, settings }) => (
  <OidcProvider
    authority={settings.issuer}
    client_id={settings.clientId}
    redirect_uri={window.location.origin}
    scope="openid profile email offline_access"
    extraQueryParams={{ audience: settings.audience }}
    automaticSilentRenew={true}
    onSigninCallback={() => {
      // Strip ?code=&state= from the URL after the code exchange so the
      // router doesn't see them; parity with Auth0's implicit callback.
      window.history.replaceState({}, document.title, window.location.pathname);
    }}
  >
    <OidcAuthBridge>{children}</OidcAuthBridge>
  </OidcProvider>
);

export default OidcSession;
