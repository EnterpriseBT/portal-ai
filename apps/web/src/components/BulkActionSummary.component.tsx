/**
 * A bulk action's outcome, for Job detail (#1304): the counts the result
 * toast summarises, and each reason rows were skipped, with how many and
 * some of their ids. Pure UI.
 */

import React from "react";

import type { BulkActionId, BulkActionResult } from "@portalai/core/models";
import { MetadataList, Stack, Typography } from "@portalai/core/ui";

import { bulkActionResultMessage } from "../utils/bulk-action-messages.util";

export interface BulkActionSummaryUIProps {
  actionId: BulkActionId;
  result: BulkActionResult;
}

export const BulkActionSummaryUI: React.FC<BulkActionSummaryUIProps> = ({
  actionId,
  result,
}) => {
  const headline = bulkActionResultMessage(actionId, result).message;
  return (
    <Stack spacing={2}>
      <Typography variant="body1">
        {result.complete ? headline : `So far: ${headline}`}
      </Typography>
      <MetadataList
        direction="vertical"
        layout="responsive"
        items={[
          {
            label: "Processed",
            value: result.recordsProcessed.toLocaleString(),
          },
          {
            label: "Changed",
            value: (result.recordsSucceeded ?? 0).toLocaleString(),
          },
          {
            label: "Saved invalid",
            value: result.recordsInvalid.toLocaleString(),
            hidden: result.recordsInvalid === 0,
          },
          {
            label: "Skipped",
            value: result.recordsSkipped.toLocaleString(),
          },
        ]}
      />
      {result.skippedByReason.length > 0 && (
        <Stack spacing={1}>
          <Typography variant="subtitle2" component="h3">
            Skipped rows
          </Typography>
          <MetadataList
            direction="vertical"
            layout="responsive"
            items={result.skippedByReason.flatMap((reason) => [
              {
                label: reason.message,
                value: reason.count.toLocaleString(),
              },
              {
                label: "Some of their ids",
                value:
                  reason.sampleIds.join(", ") +
                  (reason.count > reason.sampleIds.length ? ", …" : ""),
                variant: "mono" as const,
                hidden: reason.sampleIds.length === 0,
              },
            ])}
          />
        </Stack>
      )}
    </Stack>
  );
};
