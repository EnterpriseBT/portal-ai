/**
 * Which API connector endpoints repeated an ID within one sync (#1308): rows
 * sharing an ID were merged into one record, the last row winning, so fewer
 * records were kept than were fetched. One line per endpoint, naming its ID
 * field and the fix. Shown in the live sync feedback and in Job detail. Pure
 * UI; it announces nothing itself (its host decides).
 */

import React from "react";

import type { RepeatedSourceIds } from "@portalai/core/models";
import { Stack, Typography } from "@portalai/core/ui";

export interface SyncRepeatedIdsNoteUIProps {
  repeatedSourceIds: RepeatedSourceIds[];
}

const count = (n: number) => n.toLocaleString("en-US");

/** The sentence for one endpoint whose ID field repeated. */
export function formatRepeatedSourceIds(r: RepeatedSourceIds): string {
  const label = r.entityLabel.trim() || "An endpoint";
  const kept = r.fetched - r.repeated;
  const rows = `${count(r.repeated)} of ${count(r.fetched)} ${r.fetched === 1 ? "row" : "rows"} fetched`;
  const records = `${count(kept)} ${kept === 1 ? "record was" : "records were"} kept`;
  return `${label}: ${rows} shared an ID (${r.idField}) with another row in this sync, so ${records}, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform.`;
}

export const SyncRepeatedIdsNoteUI: React.FC<SyncRepeatedIdsNoteUIProps> = ({
  repeatedSourceIds,
}) => {
  if (repeatedSourceIds.length === 0) return null;
  return (
    <Stack spacing={0.25} data-testid="sync-repeated-ids-note">
      <Typography variant="subtitle2" component="p">
        Rows with repeated IDs were merged
      </Typography>
      {repeatedSourceIds.map((r) => (
        <Typography key={r.connectorEntityId} variant="body2">
          {formatRepeatedSourceIds(r)}
        </Typography>
      ))}
    </Stack>
  );
};
