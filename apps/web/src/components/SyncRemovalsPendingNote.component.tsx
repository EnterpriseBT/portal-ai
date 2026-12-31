/**
 * A sync or layout plan commit that wrote its records but couldn't remove
 * every record the source no longer has (#1470): those stay until the next
 * sync removes them. Shown in the live sync feedback and in Job detail. Pure
 * UI; it announces nothing itself (its host decides).
 */

import React from "react";

import { Typography } from "@portalai/core/ui";

export const SYNC_REMOVALS_PENDING_TEXT =
  "Some records the source no longer has couldn't be removed yet. They'll be removed on the next sync.";

export const SyncRemovalsPendingNoteUI: React.FC = () => (
  <Typography variant="body2" data-testid="sync-removals-pending-note">
    {SYNC_REMOVALS_PENDING_TEXT}
  </Typography>
);
