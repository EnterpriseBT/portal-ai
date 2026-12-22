import React from "react";

import { Stack, Typography } from "@portalai/core/ui";

import { contentEntrySlug } from "@portalai/core/content";
import {
  LIBRARY_FAMILIES,
  LIBRARY_FAMILY_LABELS,
  type LibraryFunction,
} from "@portalai/core/registries";
import { FunctionEntryAccordionUI } from "./FunctionEntryAccordion.component";

export interface FunctionReferenceUIProps {
  /** The functions to show, in order: the library, or a search's ranking. */
  entries: readonly LibraryFunction[];
  /** Group under family headings (the library), or keep `entries`' order
   *  (a search result). */
  groupByFamily: boolean;
  /** Slugs whose accordion is open. Controlled: the consumer owns it (#365). */
  expandedSlugs: ReadonlySet<string>;
  onToggleEntry: (slug: string) => void;
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}

/**
 * Help's Functions tab (#1370): the platform's spreadsheet-style SQL
 * functions, one accordion each, under their family's heading.
 */
export const FunctionReferenceUI: React.FC<FunctionReferenceUIProps> = ({
  entries,
  groupByFamily,
  expandedSlugs,
  onToggleEntry,
  registerEntryRef,
}) => {
  const accordion = (entry: LibraryFunction) => {
    // Under a family's h3 an entry is an h4; a search's flat list has none.
    const slug = contentEntrySlug(entry.name);
    return (
      <FunctionEntryAccordionUI
        key={slug}
        entry={entry}
        expanded={expandedSlugs.has(slug)}
        onToggle={() => onToggleEntry(slug)}
        headingLevel={groupByFamily ? 4 : 3}
        registerEntryRef={registerEntryRef}
      />
    );
  };

  if (!groupByFamily) {
    return <Stack spacing={1}>{entries.map(accordion)}</Stack>;
  }
  return (
    <Stack spacing={3}>
      {LIBRARY_FAMILIES.map((family) => {
        const inFamily = entries.filter((e) => e.family === family);
        if (inFamily.length === 0) return null;
        return (
          <Stack
            key={family}
            spacing={1}
            data-testid={`function-family-${family}`}
          >
            <Typography variant="subtitle1" component="h3">
              {LIBRARY_FAMILY_LABELS[family]}
            </Typography>
            {inFamily.map(accordion)}
          </Stack>
        );
      })}
    </Stack>
  );
};
