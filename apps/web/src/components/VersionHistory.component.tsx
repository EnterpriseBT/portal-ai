import React from "react";

import { Box, Stack, Typography } from "@portalai/core/ui";
import {
  releaseVersionSlug,
  type ReleaseNoteRecord,
} from "@portalai/core/content";

export interface VersionHistoryUIProps {
  /** Newest first, as `RELEASE_NOTES` holds them. */
  records: readonly ReleaseNoteRecord[];
  /** Registers each version's section for `#version-history-entry-<slug>`. */
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}

const GROUPS = [
  { key: "features", label: "New features" },
  { key: "updates", label: "Updates" },
  { key: "fixes", label: "Bug fixes" },
] as const;

/** "2026-12-10" → "December 10, 2026", read as the UTC date it names. */
function formatReleaseDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(undefined, {
        dateStyle: "long",
        timeZone: "UTC",
      });
}

/**
 * Help → Version history (#1128): every release's notes, newest first. Sits
 * under the tab's `h2`, so a version is an `h3` and each group an `h4`.
 */
export const VersionHistoryUI: React.FC<VersionHistoryUIProps> = ({
  records,
  registerEntryRef,
}) => {
  if (records.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        No release notes yet.
      </Typography>
    );
  }

  return (
    <Stack spacing={4}>
      {records.map((record) => {
        const slug = releaseVersionSlug(record.version);
        const headingId = `version-history-${slug}-heading`;
        return (
          <Box
            key={record.version}
            component="section"
            id={`version-history-entry-${slug}`}
            aria-labelledby={headingId}
            ref={(el: HTMLElement | null) => registerEntryRef?.(slug, el)}
          >
            <Stack spacing={1}>
              <Typography variant="h3" component="h3" id={headingId}>
                Version {record.version}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                <time dateTime={record.date}>
                  {formatReleaseDate(record.date)}
                </time>
              </Typography>
              {GROUPS.filter((group) => record[group.key].length > 0).map(
                (group) => (
                  <Box key={group.key}>
                    <Typography variant="h4" component="h4">
                      {group.label}
                    </Typography>
                    <Box component="ul">
                      {record[group.key].map((note) => (
                        <Typography key={note} component="li" variant="body1">
                          {note}
                        </Typography>
                      ))}
                    </Box>
                  </Box>
                )
              )}
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
};
