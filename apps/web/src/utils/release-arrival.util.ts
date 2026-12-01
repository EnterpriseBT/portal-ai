import { useCallback, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";
import {
  compareReleaseVersions,
  latestReleaseNote,
  type ReleaseNoteRecord,
} from "@portalai/core/content";

import { sdk, queryKeys } from "../api/sdk";

export interface ReleaseArrivalInput {
  /** The newest release this build has notes for. */
  latest: ReleaseNoteRecord | undefined;
  /** The user's mark: the newest release whose notes they've seen. */
  seenVersion: string | null;
  /** When the user's row was created (ms); stands in for a missing mark. */
  userCreatedMs: number | null;
}

/**
 * Which release to announce as "You're on version X" (#1128), or null.
 *
 * With a mark, announce the newest release when it's newer than the mark.
 * With none, announce it when it was released on or after the day the user
 * joined, so a new user isn't shown older releases while an existing user
 * still sees the first release that ships notes. A mark newer than this build
 * (a residency rollback) or a malformed one announces nothing.
 */
export function computeReleaseArrival({
  latest,
  seenVersion,
  userCreatedMs,
}: ReleaseArrivalInput): string | null {
  if (!latest) return null;
  if (seenVersion !== null) {
    try {
      return compareReleaseVersions(latest.version, seenVersion) > 0
        ? latest.version
        : null;
    } catch {
      return null;
    }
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
 * root route, so it survives navigation. Reads the profile only while signed
 * in. A failed acknowledgement fails quiet: the notice is hidden for this
 * page load and shows again on the next, rather than being lost.
 */
export function useReleaseArrival(): ReleaseArrival {
  const { isAuthenticated } = sdk.auth.session();
  const { data: profile } = sdk.auth.profile({ enabled: isAuthenticated });
  const { mutateAsync: acknowledgeReleaseNotes } =
    sdk.auth.acknowledgeReleaseNotes();
  const queryClient = useQueryClient();
  const [acknowledged, setAcknowledged] = useState<string | null>(null);

  const pending =
    isAuthenticated && profile
      ? computeReleaseArrival({
          latest: latestReleaseNote(),
          seenVersion: profile.releaseNotesSeenVersion,
          userCreatedMs: profile.created,
        })
      : null;
  const version = pending !== null && pending !== acknowledged ? pending : null;

  const acknowledge = useCallback(async () => {
    if (version === null) return;
    setAcknowledged(version);
    // Fail quiet: on a failure the next load reads the mark again and
    // re-announces the release.
    const saved = await acknowledgeReleaseNotes({ version }).then(
      () => true,
      () => false
    );
    // Other tabs read the new mark when their profile refetches.
    if (saved) {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.auth.profile(),
      });
    }
  }, [version, acknowledgeReleaseNotes, queryClient, setAcknowledged]);

  return { version, acknowledge };
}
