import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import { releaseVersionSlug } from "@portalai/core/content";

import { useAppVersion } from "./app-version.util";
import { HelpTab, helpAnchorHash } from "./routes.util";
import type { ReleaseArrival } from "./release-arrival.util";

/**
 * What the update banner says (#1128).
 * - `update-available`: a newer build is deployed; `release` names it when
 *   it's a release ("1.4.0").
 * - `release-arrival`: the signed-in user is on a release whose notes they
 *   haven't seen; `notesHref` is that release in Help → Version history.
 */
export type UpdateBannerNotice =
  | { kind: "update-available"; release: string | null }
  | { kind: "release-arrival"; release: string; notesHref: string };

export interface UpdateNotice {
  /** The banner is showing: a notice exists and hasn't been dismissed. */
  open: boolean;
  notice: UpdateBannerNotice | null;
  /** Hide the notice; for an arrival, that records the release as seen. */
  dismiss: () => void;
  /** The user opened the release's notes; records it as seen. */
  openNotes: () => void;
}

const NOOP = () => {};

const CLOSED: UpdateNotice = {
  open: false,
  notice: null,
  dismiss: NOOP,
  openNotes: NOOP,
};

export const UpdateNoticeContext = createContext<UpdateNotice>(CLOSED);

/** Where the root route reports the signed-in user's arrival. */
const ArrivalRegistrarContext =
  createContext<(arrival: ReleaseArrival | null) => void>(NOOP);

/**
 * Where a screen before the app holds the notice back. Holds are counted, not
 * a flag: the root route (for the current route) and `Authorized` (for its
 * loading screen) both report, and one releasing mustn't reveal the other's.
 */
interface HideRegistrar {
  hold: () => void;
  release: () => void;
}
const HiddenRegistrarContext = createContext<HideRegistrar>({
  hold: NOOP,
  release: NOOP,
});

/** `/help?tab=version-history#version-history-entry-<slug>` for a release. */
export function releaseNotesHref(version: string): string {
  const hash = helpAnchorHash({
    surface: HelpTab.VersionHistory,
    slug: releaseVersionSlug(version),
  });
  return `/help?tab=${HelpTab.VersionHistory}#${hash}`;
}

/**
 * Owns the app-version poll once (#797), so the update banner and the skip
 * links ("Skip to notifications" while the notice is up) read one state.
 *
 * #1128: it also holds the signed-in user's release arrival, which the root
 * route registers (it needs the profile, so it can't live up here outside
 * the auth boundary). An available update outranks an arrival: after the
 * reload, the arrival names the newer release anyway.
 *
 * #1296: a route without the app's chrome (sign-in, not-invited, invitation
 * accept), and `Authorized`'s loading screen, hide both kinds. Hiding
 * acknowledges nothing, so the notice shows on the first app page. The
 * provider sits outside the router, so the root route reports the current
 * route's `staticData.hideUpdateNotice`.
 */
export const UpdateNoticeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { updateAvailable, latestRelease, dismiss } = useAppVersion();
  const [arrival, setArrival] = useState<ReleaseArrival | null>(null);
  const [holds, setHolds] = useState(0);
  const hideRegistrar = useMemo<HideRegistrar>(
    () => ({
      hold: () => setHolds((n) => n + 1),
      release: () => setHolds((n) => n - 1),
    }),
    []
  );

  const acknowledgeArrival = useCallback(() => {
    void arrival?.acknowledge();
  }, [arrival]);

  let value: UpdateNotice;
  if (holds > 0) {
    value = { ...CLOSED, openNotes: acknowledgeArrival };
  } else if (updateAvailable) {
    value = {
      open: true,
      notice: { kind: "update-available", release: latestRelease },
      dismiss,
      openNotes: acknowledgeArrival,
    };
  } else if (arrival?.version) {
    value = {
      open: true,
      notice: {
        kind: "release-arrival",
        release: arrival.version,
        notesHref: releaseNotesHref(arrival.version),
      },
      dismiss: acknowledgeArrival,
      openNotes: acknowledgeArrival,
    };
  } else {
    value = { ...CLOSED, openNotes: acknowledgeArrival };
  }

  return (
    <ArrivalRegistrarContext.Provider value={setArrival}>
      <HiddenRegistrarContext.Provider value={hideRegistrar}>
        <UpdateNoticeContext.Provider value={value}>
          {children}
        </UpdateNoticeContext.Provider>
      </HiddenRegistrarContext.Provider>
    </ArrivalRegistrarContext.Provider>
  );
};

/** The update notice's state; closed when no provider is mounted. */
export function useUpdateNotice(): UpdateNotice {
  return useContext(UpdateNoticeContext);
}

/**
 * Report the signed-in user's release arrival to the provider (#1128). The
 * root route calls it with `useReleaseArrival()`'s result.
 */
export function useRegisterReleaseArrival({
  version,
  acknowledge,
}: ReleaseArrival): void {
  const register = useContext(ArrivalRegistrarContext);
  useEffect(() => {
    register(version ? { version, acknowledge } : null);
  }, [register, version, acknowledge]);
  useEffect(() => () => register(null), [register]);
}

/**
 * Hold the update notice back while `hidden` (#1296): the root route for a
 * route with `staticData.hideUpdateNotice`, `Authorized` while auth loads.
 */
export function useRegisterUpdateNoticeHidden(hidden: boolean): void {
  const { hold, release } = useContext(HiddenRegistrarContext);
  useEffect(() => {
    if (!hidden) return;
    hold();
    return release;
  }, [hidden, hold, release]);
}
