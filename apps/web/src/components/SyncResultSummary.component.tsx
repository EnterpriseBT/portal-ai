/**
 * A connector sync's notes, for Job detail (#1308): the endpoints that
 * stopped at a limit and those whose ID field repeated, the same sentences
 * the live sync feedback shows. Renders nothing when there's neither. Pure
 * UI.
 */

import React from "react";

import type { RepeatedSourceIds, SyncTruncation } from "@portalai/core/models";
import { Stack } from "@portalai/core/ui";

import { SyncRepeatedIdsNoteUI } from "./SyncRepeatedIdsNote.component";
import { SyncTruncationNoteUI } from "./SyncTruncationNote.component";

export interface SyncResultSummaryUIProps {
  truncations: SyncTruncation[];
  repeatedSourceIds: RepeatedSourceIds[];
}

export const SyncResultSummaryUI: React.FC<SyncResultSummaryUIProps> = ({
  truncations,
  repeatedSourceIds,
}) => {
  if (truncations.length === 0 && repeatedSourceIds.length === 0) return null;
  return (
    <Stack spacing={1}>
      <SyncTruncationNoteUI truncations={truncations} />
      <SyncRepeatedIdsNoteUI repeatedSourceIds={repeatedSourceIds} />
    </Stack>
  );
};
