import React from "react";

import { Box, Markdown, Stack, Typography } from "@portalai/core/ui";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";

import {
  GLOSSARY_CATEGORY_LABELS,
  contentEntrySlug,
} from "@portalai/core/content";

import { RouterLink } from "./RouterLink.component";

import type { RoutedGlossaryEntry } from "../utils/glossary-routes.util";

export interface GlossaryListProps {
  entries: RoutedGlossaryEntry[];
  onSelectTerm?: (term: string) => void;
  /** Slugs whose accordion is open. Controlled — the consumer owns it (#365). */
  expandedSlugs: ReadonlySet<string>;
  onToggleEntry: (slug: string) => void;
  /** Ref registry keyed by slug, so a `#glossary-entry-<slug>` anchor can scroll here. */
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}

export const GlossaryList: React.FC<GlossaryListProps> = ({
  entries,
  onSelectTerm,
  expandedSlugs,
  onToggleEntry,
  registerEntryRef,
}) => {
  if (entries.length === 0) {
    return (
      <Box data-testid="glossary-empty" sx={{ py: 4, textAlign: "center" }}>
        <Typography variant="body2" color="text.secondary">
          No glossary entries match your search.
        </Typography>
      </Box>
    );
  }

  return (
    <Stack spacing={1}>
      {entries.map((entry) => {
        const slug = contentEntrySlug(entry.term);

        return (
          <Accordion
            key={slug}
            data-testid={`glossary-entry-${slug}`}
            ref={(el: HTMLElement | null) => {
              registerEntryRef?.(slug, el);
            }}
            expanded={expandedSlugs.has(slug)}
            onChange={() => onToggleEntry(slug)}
          >
            {/* The id and aria-controls let MUI name the definition's
                region by this term (#799); unnamed, two open entries were
                identical landmarks (axe landmark-unique). */}
            <AccordionSummary
              id={`glossary-entry-${slug}-header`}
              aria-controls={`glossary-entry-${slug}-content`}
              expandIcon={<ExpandMoreIcon />}
            >
              <Stack
                direction="row"
                spacing={1.5}
                alignItems="center"
                sx={{ width: "100%" }}
              >
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                  {entry.term}
                </Typography>
                <Chip
                  size="small"
                  label={GLOSSARY_CATEGORY_LABELS[entry.category]}
                  data-testid={`glossary-category-chip-${slug}`}
                />
              </Stack>
            </AccordionSummary>

            <AccordionDetails>
              <Stack spacing={1.5}>
                {/* #1138: the themed Markdown, compact like the body2
                    text around it; the theme styles it, not an sx. */}
                <Markdown source={entry.definition} density="compact" />

                {entry.example && (
                  <Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", fontWeight: 600 }}
                    >
                      Example
                    </Typography>
                    <Markdown
                      source={entry.example}
                      density="compact"
                      tone="example"
                    />
                  </Box>
                )}

                {entry.relatedTerms && entry.relatedTerms.length > 0 && (
                  <Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", fontWeight: 600 }}
                    >
                      Related
                    </Typography>
                    <Stack direction="row" spacing={1} flexWrap="wrap">
                      {entry.relatedTerms.map((related) => (
                        <Link
                          key={related}
                          component="button"
                          type="button"
                          variant="body2"
                          onClick={() => onSelectTerm?.(related)}
                          sx={{ cursor: "pointer" }}
                        >
                          {related}
                        </Link>
                      ))}
                    </Stack>
                  </Box>
                )}

                {entry.pageRoute && (
                  <Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", fontWeight: 600 }}
                    >
                      Found on
                    </Typography>
                    <Link
                      component={RouterLink}
                      href={entry.pageRoute}
                      variant="body2"
                    >
                      {entry.pageLabel ?? entry.pageRoute}
                    </Link>
                  </Box>
                )}
              </Stack>
            </AccordionDetails>
          </Accordion>
        );
      })}
    </Stack>
  );
};
