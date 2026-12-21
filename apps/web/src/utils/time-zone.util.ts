import { useMemo } from "react";

import { resolveDisplayZone, type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";

/**
 * The zone a viewer-zone surface shows instants in (#1407): the browser's
 * own. A later per-user setting slots in here, ahead of the browser zone,
 * without touching a call site.
 */
export function useViewerTimeZone(): DisplayZone {
  return useMemo(
    () => resolveDisplayZone(Intl.DateTimeFormat().resolvedOptions().timeZone),
    []
  );
}

/**
 * The zone an org-zone surface shows instants in (#1407): the current
 * organization's, as a labelled UTC when it's unset or unrecognised.
 * `null` while the organization loads, so a surface shows its loading
 * state rather than a moment in the wrong zone. Changing the timezone
 * invalidates the organization query, which re-renders every caller.
 */
export function useOrgTimeZone(): DisplayZone | null {
  const { data } = sdk.organizations.current();
  const timeZone = data?.organization.timezone;
  return useMemo(
    () => (timeZone === undefined ? null : resolveDisplayZone(timeZone)),
    [timeZone]
  );
}
