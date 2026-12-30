/**
 * A connector sync's notes, for Job detail (#1308): the endpoints that
 * stopped at a limit, those whose ID field repeated, and whether some
 * removals are still to go (#1470), the same sentences the live sync
 * feedback shows. Renders nothing when there's none. Pure UI.
 */

import React from "react";

import type { RepeatedSourceIds, SyncTruncation } from "@portalai/core/models";
import { Stack } from "@portalai/core/ui";

import { SyncRemovalsPendingNoteUI } from "./SyncRemovalsPendingNote.component";
import { SyncRepeatedIdsNoteUI } from "./SyncRepeatedIdsNote.component";
import { SyncTruncationNoteUI } from "./SyncTruncationNote.component";

export interface SyncResultSummaryUIProps {
  truncations: SyncTruncation[];
  repeatedSourceIds: RepeatedSourceIds[];
  /** #1470: some records the source dropped are still to be removed. */
  removalsPending?: boolean;
}

export const SyncResultSummaryUI: React.FC<SyncResultSummaryUIProps> = ({
  truncations,
  repeatedSourceIds,
  removalsPending = false,
}) => {
  if (
    truncations.length === 0 &&
    repeatedSourceIds.length === 0 &&
    !removalsPending
  ) {
    return null;
  }
  return (
    <Stack spacing={1}>
      <SyncTruncationNoteUI truncations={truncations} />
      <SyncRepeatedIdsNoteUI repeatedSourceIds={repeatedSourceIds} />
      {removalsPending && <SyncRemovalsPendingNoteUI />}
    </Stack>
  );
};
