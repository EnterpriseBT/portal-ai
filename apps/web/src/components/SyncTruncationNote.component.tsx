/**
 * Which API connector endpoints stopped at a sync limit (#1164): one line
 * per endpoint, e.g. "Issues: stopped at the 50-page limit, 5,000 records
 * imported." Shown in the live sync feedback and on the connector page.
 * Each truncation carries its endpoint's label from the sync, so the note
 * needs no lookup. Pure UI; it announces nothing itself (its host decides).
 */

import React from "react";

import type { SyncTruncation } from "@portalai/core/models";
import { Stack, Typography } from "@portalai/core/ui";

export interface SyncTruncationNoteUIProps {
  truncations: SyncTruncation[];
}

const count = (n: number) => n.toLocaleString("en-US");

/** The sentence for one truncated endpoint. */
export function formatSyncTruncation(t: SyncTruncation): string {
  const label = t.entityLabel.trim() || "An endpoint";
  const records = `${count(t.recordsImported)} ${t.recordsImported === 1 ? "record" : "records"} imported`;
  return t.limit === "maxPages"
    ? `${label}: stopped at the ${count(t.value)}-page limit, ${records}.`
    : `${label}: stopped at the ${count(t.value)}-record limit.`;
}

export const SyncTruncationNoteUI: React.FC<SyncTruncationNoteUIProps> = ({
  truncations,
}) => {
  if (truncations.length === 0) return null;
  return (
    <Stack spacing={0.25} data-testid="sync-truncation-note">
      {truncations.map((t) => (
        <Typography key={t.connectorEntityId} variant="body2">
          {formatSyncTruncation(t)}
        </Typography>
      ))}
    </Stack>
  );
};
