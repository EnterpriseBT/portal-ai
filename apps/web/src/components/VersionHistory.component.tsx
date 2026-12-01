import React from "react";

import { Stack, Typography } from "@portalai/core/ui";
import {
  releaseVersionSlug,
  type ReleaseNoteRecord,
} from "@portalai/core/content";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Chip from "@mui/material/Chip";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemText from "@mui/material/ListItemText";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import UpdateOutlinedIcon from "@mui/icons-material/UpdateOutlined";

export interface VersionHistoryUIProps {
  /** Newest first, as `RELEASE_NOTES` holds them. */
  records: readonly ReleaseNoteRecord[];
  /** Version slugs ("1-4-0") whose section is open. Controlled (#365). */
  expandedSlugs: ReadonlySet<string>;
  onToggleEntry: (slug: string) => void;
  /** Registers each version for `#version-history-entry-<slug>`. */
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}

const GROUPS = [
  { key: "features", label: "New features", Icon: AutoAwesomeOutlinedIcon },
  { key: "updates", label: "Updates", Icon: UpdateOutlinedIcon },
  { key: "fixes", label: "Bug fixes", Icon: BuildOutlinedIcon },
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
 * Help → Version history (#1128): every release's notes, newest first, one
 * collapsible section per version. The accordion's summary is its `h3` (MUI
 * wraps it in one); each group of notes is an `h4` over an unbulleted list.
 */
export const VersionHistoryUI: React.FC<VersionHistoryUIProps> = ({
  records,
  expandedSlugs,
  onToggleEntry,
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
    <Stack spacing={1}>
      {records.map((record, index) => {
        const slug = releaseVersionSlug(record.version);
        const id = `version-history-entry-${slug}`;
        return (
          <Accordion
            key={record.version}
            id={id}
            data-testid={id}
            expanded={expandedSlugs.has(slug)}
            onChange={() => onToggleEntry(slug)}
            ref={(el: HTMLElement | null) => registerEntryRef?.(slug, el)}
          >
            <AccordionSummary
              id={`${id}-header`}
              aria-controls={`${id}-content`}
              expandIcon={<ExpandMoreIcon />}
            >
              <Stack
                direction="row"
                spacing={1.5}
                alignItems="center"
                flexWrap="wrap"
              >
                <Typography variant="subtitle1" component="span">
                  Version {record.version}
                </Typography>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  component="span"
                >
                  <time dateTime={record.date}>
                    {formatReleaseDate(record.date)}
                  </time>
                </Typography>
                {index === 0 && (
                  <Chip
                    label="Latest"
                    size="small"
                    color="primary"
                    variant="outlined"
                  />
                )}
              </Stack>
            </AccordionSummary>
            <AccordionDetails>
              <Stack spacing={2.5}>
                {GROUPS.filter((group) => record[group.key].length > 0).map(
                  ({ key, label, Icon }) => (
                    <Stack key={key} spacing={0.5}>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <Icon fontSize="small" color="primary" />
                        <Typography variant="subtitle2" component="h4">
                          {label}
                        </Typography>
                      </Stack>
                      <List dense disablePadding>
                        {record[key].map((note, i) => (
                          <ListItem
                            // Index, not text: two PRs can add the same note,
                            // and the list is static.
                            key={i}
                            disableGutters
                            divider={i < record[key].length - 1}
                          >
                            <ListItemText primary={note} />
                          </ListItem>
                        ))}
                      </List>
                    </Stack>
                  )
                )}
              </Stack>
            </AccordionDetails>
          </Accordion>
        );
      })}
    </Stack>
  );
};
