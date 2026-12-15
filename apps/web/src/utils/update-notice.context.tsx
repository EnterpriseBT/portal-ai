import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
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

/** Where the root route reports that the current route hides the notice. */
const HiddenRegistrarContext = createContext<(hidden: boolean) => void>(NOOP);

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
 * accept) hides both kinds. Hiding acknowledges nothing, so the notice shows
 * on the first app page. The provider sits outside the router, so the root
 * route reports the current route's `staticData.hideUpdateNotice`.
 */
export const UpdateNoticeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { updateAvailable, latestRelease, dismiss } = useAppVersion();
  const [arrival, setArrival] = useState<ReleaseArrival | null>(null);
  const [hidden, setHidden] = useState(false);

  const acknowledgeArrival = useCallback(() => {
    void arrival?.acknowledge();
  }, [arrival]);

  let value: UpdateNotice;
  if (hidden) {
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
      <HiddenRegistrarContext.Provider value={setHidden}>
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
 * Report whether the current route hides the update notice (#1296). The root
 * route calls it with its matches' `staticData.hideUpdateNotice`.
 */
export function useRegisterUpdateNoticeHidden(hidden: boolean): void {
  const register = useContext(HiddenRegistrarContext);
  useEffect(() => {
    register(hidden);
  }, [register, hidden]);
  useEffect(() => () => register(false), [register]);
}
