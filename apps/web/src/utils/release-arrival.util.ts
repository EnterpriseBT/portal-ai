import { useCallback, useState } from "react";

import {
  compareReleaseVersions,
  LATEST_RELEASE_NOTE,
  parseReleaseVersion,
  type ReleaseNoteSummary,
} from "@portalai/core/content";

import { sdk, queryKeys } from "../api/sdk";

export interface ReleaseArrivalInput {
  /** The newest release this build has notes for. */
  latest: ReleaseNoteSummary | undefined;
  /** The user's mark: the newest release whose notes they've seen. */
  seenVersion: string | null;
  /** When the user's row was created (ms); stands in for a missing mark. */
  userCreatedMs: number | null;
}

/**
 * Which release to announce as "Version X has new release notes" (#1128), or null.
 *
 * With a mark, announce the newest release when it's newer than the mark.
 * With none, announce it when it was released on or after the day the user
 * joined, so a new user isn't shown older releases while an existing user
 * still sees the first release that ships notes. A mark newer than this build
 * (a residency rollback) announces nothing. A mark that isn't a version (only
 * a direct DB edit writes one) counts as unset, as the API treats it.
 */
export function computeReleaseArrival({
  latest,
  seenVersion,
  userCreatedMs,
}: ReleaseArrivalInput): string | null {
  if (!latest) return null;
  if (seenVersion !== null && parseReleaseVersion(seenVersion)) {
    return compareReleaseVersions(latest.version, seenVersion) > 0
      ? latest.version
      : null;
  }
  if (userCreatedMs === null) return null;
  const joined = new Date(userCreatedMs).toISOString().slice(0, 10);
  return latest.date >= joined ? latest.version : null;
}

export interface ReleaseArrival {
  /** The release to announce, or null. */
  version: string | null;
  /** Record it as seen. Hides the notice at once; never throws. */
  acknowledge: () => Promise<void>;
}

/**
 * The signed-in user's pending release notice (#1128). Mounted once, in the
 * root route, so it survives navigation. Reads the release-notes state only while signed
 * in. A failed acknowledgement fails quiet: the notice is hidden for this
 * page load and shows again on the next, rather than being lost.
 */
export function useReleaseArrival(): ReleaseArrival {
  const { isAuthenticated } = sdk.auth.session();
  // Not the profile: that one calls Auth0's rate-limited /userinfo on every
  // request, and this query is mounted on every page.
  const { data: state } = sdk.auth.releaseNotes({ enabled: isAuthenticated });
  const { mutateAsync: acknowledgeReleaseNotes } =
    sdk.auth.acknowledgeReleaseNotes();
  const [acknowledged, setAcknowledged] = useState<string | null>(null);

  const pending =
    isAuthenticated && state
      ? computeReleaseArrival({
          latest: LATEST_RELEASE_NOTE,
          seenVersion: state.releaseNotesSeenVersion,
          userCreatedMs: state.created,
        })
      : null;
  const version = pending !== null && pending !== acknowledged ? pending : null;

  const acknowledge = useCallback(async () => {
    if (version === null) return;
    setAcknowledged(version);
    // Other tabs read the new mark when their state refetches. A failure
    // fails quiet: the next load reads the mark again and re-announces.
    await acknowledgeReleaseNotes(
      { version },
      { invalidate: [queryKeys.auth.releaseNotes()] }
    ).catch(() => undefined);
  }, [version, acknowledgeReleaseNotes, setAcknowledged]);

  return { version, acknowledge };
}
